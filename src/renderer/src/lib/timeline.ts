/**
 * Folds the engine's event stream into the chat timeline.
 *
 * Rules:
 * - text-delta appends to the text item with that messageId (created on first delta).
 * - Consecutive tool calls (no assistant text in between) fold into ONE
 *   "tools" item, which the screen draws as a single "Ran N tools" row.
 * - tool-end updates the matching step wherever it is.
 * - turn-done stops the chat; on cancel, still-running steps become "stopped".
 * - approval-request adds an inline approval card; approval-done marks it
 *   allowed/denied (a card still waiting at turn end becomes denied).
 */
import { dotQuestionPosted } from './dot-messages'
import { AUTO_COMPACT_LABEL } from './auto-compact'
import type { EngineEvent, TurnWait } from '@shared/engine'
import { quietTurnNote } from '@shared/waits'
import { sessionKey } from '@shared/handoff'
import { dotIdOfChat } from '@shared/dots'
import { LOST_LABEL, measureFixed, RELOADED_LABEL } from './context-breakdown'
import type { Chat, TimelineItem, ToolStep } from '../types'
import { applyTodos } from '../features/monitor/plan'
import { skillOfStep, usedSkillsLabel } from './skill-names'
import { rollupLabel } from './step-rollup'
import { GOAL_LOOP_WHY, GOAL_OVER_NOTE, goalAfterTurn, goalPauseLabel, splitVerdict, visibleGoalText, type Goal } from '@shared/goal'

const localId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`

const LEGACY_LOCAL_ID = /^(tools|mark|src|plan|shot|con|setup|subscription|err|stop|worked|goal)_[a-z0-9]+$/

/** Before local ids were unique across launches, reopening a chat could create more than one row with the same id. */
export function repairLocalTimelineIds(chat: Chat): Chat {
  const seen = new Set<string>()
  let repaired: TimelineItem[] | undefined
  for (const [index, item] of chat.timeline.entries()) {
    const prefix = LEGACY_LOCAL_ID.exec(item.id)?.[1]
    if (!prefix) continue
    if (seen.has(item.id)) {
      repaired ??= [...chat.timeline]
      repaired[index] = { ...item, id: localId(prefix) }
    } else {
      seen.add(item.id)
    }
  }
  return repaired ? { ...chat, timeline: repaired } : chat
}

// Keep citation syntax out of visible answers, including a token still arriving in pieces.
const withoutChatRefs = (s: string) => s.replace(/ ?\[\[chat:[0-9a-f]{12}\]\]/g, '')

export function applyEvent(chat: Chat, e: EngineEvent, now = Date.now()): Chat {
  // Keep the engine's real lifecycle for queues and accounting. Never persist
  // a trailing block, even if it arrives only as an authoritative final text.
  if ((e.type === 'text-delta' || e.type === 'message-done') && dotIdOfChat(chat.id) && dotQuestionPosted(chat.timeline)) return chat
  switch (e.type) {
    case 'live-discard': {
      if (chat.timeline.some(item => item.kind === 'text' && e.ids.includes(item.id)))
        chat = { ...chat, timeline: chat.timeline.filter(item => item.kind !== 'text' || !e.ids.includes(item.id)) }
      const queue = chat.queue?.filter(item => !item.liveId || !e.ids.includes(item.liveId))
      if (queue?.length === chat.queue?.length) return chat
      const { queue: _queue, queuePaused: _paused, ...rest } = chat
      return queue?.length ? { ...chat, queue } : rest
    }
    case 'live-speech': {
      const timeline = [...chat.timeline]
      const i = findLastIndex(timeline, item => item.kind === 'user' && item.id === e.id)
      if (i < 0) timeline.push({ kind: 'user', id: e.id, liveSpeech: true, by: 'live', text: e.text, at: now })
      else timeline[i] = { ...timeline[i] as Extract<TimelineItem, { kind: 'user' }>, text: e.text }
      return { ...chat, timeline, running: e.preview ? chat.running : true, updatedAt: now }
    }
    case 'session': {
      // A new session after edit-and-resend / branch: the cut is done.
      // It belongs to the AI the chat runs on (only that AI is ever handed it again: lib/handoff.ts).
      const { restart: _done, ...rest } = chat
      if (e.replacesContext) {
        const { parked, usage: _usage, ...current } = rest
        // Its conversation was gone, not shrunk: the ones other AIs hold in this chat are still good.
        const kept = e.reloaded !== undefined && parked ? { parked } : {}
        const timeline = [...chat.timeline]
        const start = findLastIndex(timeline, isTurnStart)
        timeline.splice(start >= 0 ? start : timeline.length, 0, { kind: 'marker', id: localId('mark'), label: e.reloaded === undefined ? 'Conversation compressed' : e.reloaded ? RELOADED_LABEL : LOST_LABEL })
        return { ...current, ...kept, timeline, epoch: (chat.epoch ?? 0) + 1, sessionId: e.sessionId, sessionOwner: sessionKey(chat.brain, chat.model ?? chat.engine?.model) }
      }
      return { ...rest, sessionId: e.sessionId, sessionOwner: sessionKey(chat.brain, chat.model ?? chat.engine?.model) }
    }

    case 'text-delta': {
      if (!e.text) return chat
      const timeline = [...chat.timeline]
      const idx = findLastIndex(timeline, (i) => i.kind === 'text' && i.id === e.messageId)
      // A goal's reply ends with a verdict block the user never sees: `text` is what shows, `raw` what arrived.
      const visible = (s: string) => withoutChatRefs(chat.goal ? visibleGoalText(s) : s).replace(/\[\[chat:[0-9a-f]{0,12}\]?$/, '')
      if (idx >= 0) {
        const item = timeline[idx] as Extract<TimelineItem, { kind: 'text' }>
        const raw = (item.raw ?? item.text) + e.text
        const text = visible(raw)
        timeline[idx] = text !== raw || item.raw !== undefined ? { ...item, raw, text } : { ...item, text }
      } else {
        const text = visible(e.text)
        timeline.push({ kind: 'text', id: e.messageId, text, done: false, ...(text !== e.text ? { raw: e.text } : {}) })
      }
      return { ...chat, timeline, updatedAt: now }
    }

    case 'message-done': {
      const timeline = [...chat.timeline]
      const idx = findLastIndex(timeline, (i) => i.kind === 'text' && i.id === e.messageId)
      const prior = idx >= 0 ? (timeline[idx] as Extract<TimelineItem, { kind: 'text' }>) : undefined
      // The final text is authoritative (fixes any dropped delta).
      const full = withoutChatRefs(e.text || prior?.raw || prior?.text || '')
      if (!prior && !full.trim()) return chat
      // A goal's reply: the verdict comes out of what shows, and is kept for the end of the turn.
      const split = chat.goal ? splitVerdict(full) : { text: full, verdict: null }
      const served = { ...e.chatSources && { chatSources: e.chatSources }, ...e.servedBy && { servedBy: e.servedBy }, ...e.computerQuestion && { computerQuestion: e.computerQuestion } }
      if (prior && !split.text.trim() && chat.goal) timeline.splice(idx, 1)
      else if (prior) timeline[idx] = { kind: 'text', id: e.messageId, text: split.text, done: true, ...served }
      else if (split.text.trim()) timeline.push({ kind: 'text', id: e.messageId, text: split.text, done: true, ...served })
      const goal = split.verdict && chat.goal?.status === 'running' ? { ...chat.goal, verdict: split.verdict } : chat.goal
      // The model its server says answered, for the model the brain runs now (the button's tooltip).
      const servedBy = e.servedBy ? { servedBy: { model: e.servedBy, ...((chat.engine?.model ?? chat.model) ? { for: chat.engine?.model ?? chat.model } : {}) } } : {}
      return { ...chat, timeline, updatedAt: now, ...(goal ? { goal } : {}), ...servedBy }
    }

    case 'tool-start': {
      // The call it was writing is complete: the step row takes over from "Writing x".
      if (chat.activity?.writing) {
        const { writing: _w, ...activity } = chat.activity
        chat = { ...chat, activity }
      }
      const step: ToolStep = {
        id: e.id,
        kind: e.kind,
        title: e.title,
        status: 'running',
        startedAt: now,
        ...(e.detail !== undefined ? { detail: e.detail } : {}),
        ...(e.tool !== undefined ? { tool: e.tool } : {}),
        ...(e.code ? { code: e.code } : {})
      }
      const timeline = [...chat.timeline]
      // A reading-mode notice belongs to the same run of computer steps.
      let tail = timeline.length - 1
      if (step.kind === 'computer') while (timeline[tail]?.kind === 'computer-note') tail--
      const last = timeline[tail]
      // Codex can give one agent several turns. Refresh its step in place,
      // without changing a row from an earlier user message.
      if (isSubagent(step)) {
        const index = findLastIndex(timeline, (item) => isTurnStart(item) ||
          (item.kind === 'tools' && item.steps.some((s) => s.id === step.id && isSubagent(s))))
        const prior = timeline[index]
        if (prior?.kind === 'tools') {
          const { endedAt: _end, ...group } = prior
          timeline[index] = { ...group, steps: prior.steps.map((s) => s.id === step.id ? step : s) }
          return { ...chat, timeline, updatedAt: now }
        }
      }
      // Native agents stay visible when the other tools fold. Keep their groups separate.
      if (last?.kind === 'tools' && isComputerGroup(last.steps) === (step.kind === 'computer')
        && isSubagentGroup(last.steps) === isSubagent(step)) {
        const { endedAt: _open, ...group } = last
        timeline[tail] = { ...group, steps: [...last.steps, step] }
      } else {
        timeline.push({ kind: 'tools', id: localId('tools'), steps: [step], startedAt: now })
      }
      return { ...chat, timeline, updatedAt: now }
    }

    case 'tool-end': {
      const index = findLastIndex(chat.timeline, (item) => item.kind === 'tools' && item.steps.some((step) => step.id === e.id))
      const group = chat.timeline[index]
      if (group?.kind !== 'tools') return chat
      const steps = [...group.steps]
      const stepIndex = findLastIndex(steps, (step) => step.id === e.id)
      const { code: oldCode, ...step } = steps[stepIndex]!
      const code = e.ok ? (e.code ?? oldCode) : undefined
      steps[stepIndex] = { ...step, status: e.ok ? 'ok' : 'failed', endedAt: now, ...(e.summary !== undefined ? { summary: e.summary } : {}), ...(e.title ? { title: e.title } : {}), ...(e.detail !== undefined ? { detail: e.detail } : {}), ...(code ? { code } : {}) }
      const timeline = [...chat.timeline]
      timeline[index] = { ...group, steps, ...(steps.some((step) => step.status === 'running') ? {} : { endedAt: now }) }
      return { ...chat, timeline, updatedAt: now }
    }

    case 'usage': {
      // A compress reports its own, more exact size in `compacted`.
      if (chat.compacting) return chat
      // The first report of a fresh session measures the fixed part (instructions + tools).
      const prev = chat.usage
      const fixed = prev ? (prev.fixed !== undefined ? { fixed: prev.fixed, fixedBrain: prev.fixedBrain } : {}) : { fixed: measureFixed(e.usedTokens, chat.timeline), fixedBrain: chat.brain }
      const model = chat.engine?.model ?? chat.model
      return { ...chat, usage: { usedTokens: e.usedTokens, limitTokens: e.limitTokens, ...(model ? { model } : {}), ...fixed }, ...(e.turnOutputTokens !== undefined ? { turnTokens: e.turnOutputTokens } : {}) }
    }

    case 'compacted': {
      const { parked: _stale, ...current } = chat
      // Claude counts the whole context before, and only what is left of the conversation after: compare like with like.
      const fixed = chat.brain === 'claude' ? (chat.usage?.fixed ?? 0) : 0
      const before = e.tokensBefore ? Math.max(0, e.tokensBefore - fixed) : 0
      const after = e.tokensAfter ?? 0
      const tokens = before && after && before > after ? ` · ${shortTokens(before)} → ${shortTokens(after)}` : ''
      const item: TimelineItem = { kind: 'marker', id: localId('mark'), label: `${chat.autoCompact ? AUTO_COMPACT_LABEL : 'Conversation compressed'}${tokens}` }
      const usage = chat.usage && after ? { usage: { ...chat.usage, usedTokens: fixed + after } } : {}
      // A dot's background compact leaves no line in its chat (invisible).
      if (chat.quietCompact) return { ...current, ...usage, updatedAt: now }
      return { ...current, ...usage, timeline: [...chat.timeline, item], updatedAt: now }
    }

    case 'approval-request': {
      if (chat.timeline.some((i) => i.kind === 'approval' && i.id === e.requestId)) return chat
      const item: TimelineItem = {
        kind: 'approval',
        id: e.requestId,
        toolKind: e.kind,
        title: e.title,
        state: 'waiting',
        ...(e.detail !== undefined ? { detail: e.detail } : {}),
        ...(e.heading ? { heading: e.heading } : {}),
        ...(e.allowLabel ? { allowLabel: e.allowLabel } : {}),
        ...(e.takeover ? { takeover: true as const } : {})
      }
      return { ...chat, timeline: [...chat.timeline, item], updatedAt: now }
    }

    case 'approval-done': {
      let found = false
      const timeline = chat.timeline.map((item) => {
        if (item.kind !== 'approval' || item.id !== e.requestId) return item
        found = true
        return { ...item, state: e.allowed ? ('allowed' as const) : ('denied' as const) }
      })
      return found ? { ...chat, timeline } : chat
    }

    case 'changes': {
      // A dot's folder is not a project the user undoes: "No save point" is Code-only.
      const note = dotIdOfChat(chat.id) ? undefined : e.note
      if (e.files.length === 0) {
        // A missing save point is said once per chat, not after every turn.
        if (!note || chat.timeline.some((i) => i.kind === 'changes' && i.note)) return chat
      }
      if (chat.timeline.some((i) => i.kind === 'changes' && i.id === e.turnId)) return chat
      const item: TimelineItem = {
        kind: 'changes',
        id: e.turnId,
        files: e.files,
        saved: e.saved,
        ...(note ? { note } : {}),
        ...(e.omitted ? { omitted: e.omitted } : {})
      }
      return { ...chat, timeline: [...chat.timeline, item], updatedAt: now }
    }

    case 'changes-live':
      return { ...chat, live: { files: e.files, adds: e.adds, dels: e.dels } }

    case 'waiting': {
      if (!chat.running) return chat
      if (e.wait) return { ...chat, waiting: e.wait }
      const { waiting: _w, ...rest } = chat
      return rest
    }

    case 'activity': {
      if (!chat.running) return chat
      const a = e.activity
      if (a.kind === 'thinking') {
        if (a.open) return chat.activity?.thinkingSince !== undefined ? chat : { ...chat, activity: { ...chat.activity, thinkingSince: now } }
        const { thinkingSince: _t, ...activity } = chat.activity ?? {}
        return { ...chat, activity }
      }
      if (a.kind === 'writing') return { ...chat, activity: { ...chat.activity, writing: { tool: a.tool, ...(a.file ? { file: a.file } : {}), lines: a.lines } } }
      return chat
    }

    case 'knowledge-sources': {
      // Chips under the answer: one row per turn (it arrives before turn-done, after the text).
      if (e.sources.length === 0) return chat
      const item: TimelineItem = { kind: 'sources', id: localId('src'), sources: e.sources }
      return { ...chat, timeline: [...chat.timeline, item], updatedAt: now }
    }

    case 'steered': {
      // The brain read a steered message: move it to where it landed (after what it did so far).
      const idx = chat.timeline.findIndex((i) => i.kind === 'user' && i.id === e.steerId)
      if (idx < 0) return chat
      const item = chat.timeline[idx] as Extract<TimelineItem, { kind: 'user' }>
      const timeline = chat.timeline.filter((_, i) => i !== idx)
      timeline.push({ ...item, steer: 'landed' })
      return { ...chat, timeline, updatedAt: now }
    }

    case 'turn-mark': {
      // The turn's own message (not a message steered into it).
      const idx = findLastIndex(chat.timeline, (i) => i.kind === 'user' && !i.steer)
      if (idx < 0) return chat
      const timeline = [...chat.timeline]
      const item = timeline[idx] as Extract<TimelineItem, { kind: 'user' }>
      timeline[idx] = { ...item, mark: e.mark, epoch: chat.epoch ?? 0 }
      return { ...chat, timeline }
    }

    case 'plan': {
      const timeline = e.messageId ? chat.timeline.filter((i) => !(i.kind === 'text' && i.id === e.messageId)) : [...chat.timeline]
      timeline.push({ kind: 'plan', id: localId('plan'), text: e.text, state: 'open' })
      return { ...chat, timeline, updatedAt: now }
    }

    case 'automation-proposal': {
      // One card per tool call (a replayed event never doubles it).
      if (chat.timeline.some((i) => i.kind === 'automation' && i.id === e.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'automation', id: e.id, proposal: e.proposal }], updatedAt: now }
    }

    case 'instructions-proposal': {
      if (chat.timeline.some((i) => i.kind === 'instructions' && i.id === e.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'instructions', id: e.id, proposal: e.proposal }], updatedAt: now }
    }

    case 'dot-setup': {
      if (chat.timeline.some((i) => i.kind === 'dot-setup' && i.id === e.id)) return chat
      const timeline = [...chat.timeline]
      if (dotIdOfChat(chat.id) && e.proposal.cards.some((c) => c.kind === 'question') && !dotQuestionPosted(timeline)) {
        // Replace the reserved work row in the very same paint as the card.
        const started = lastTurnStart(chat)?.at ?? now
        timeline.push({ kind: 'worked', id: localId('worked'), ms: Math.max(0, now - started) })
      }
      timeline.push({ kind: 'dot-setup', id: e.id, proposal: e.proposal })
      return { ...chat, timeline, updatedAt: now }
    }

    case 'dot-made': {
      if (chat.timeline.some((i) => i.kind === 'dot-made' && i.id === e.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'dot-made', id: e.id, made: e.made }], updatedAt: now }
    }

    case 'dot-memory': {
      if (chat.timeline.some((i) => i.kind === 'dot-memory' && i.id === e.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'dot-memory', id: e.id, saved: e.saved }], updatedAt: now }
    }

    case 'computer-shot': {
      if (chat.timeline.some((i) => i.kind === 'screen' && i.id === e.shot.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'screen', id: e.shot.id, shot: e.shot }], updatedAt: now }
    }

    case 'generated-image': {
      if (chat.timeline.some((i) => i.kind === 'generated-image' && i.id === e.id)) return chat
      return { ...chat, timeline: [...chat.timeline, { kind: 'generated-image', id: e.id, path: e.path }], updatedAt: now }
    }

    case 'computer-setup':
      // One live notice across all panes. Never save a denial in chat history.
      return chat

    case 'todos':
      return { ...chat, monitor: { ...chat.monitor, plan: applyTodos(chat.monitor?.plan, e.mode, e.items, now), planJob: jobStart(chat.timeline)?.id }, updatedAt: now }

    case 'computer-note':
      return { ...chat, timeline: [...chat.timeline, { kind: 'computer-note', id: localId('computer'), message: e.message, restartChrome: e.restartChrome }], updatedAt: now }
    case 'subscription-switch':
      return { ...chat, timeline: [...chat.timeline, { kind: 'subscription-switch', id: localId('subscription'), message: e.message }], updatedAt: now }

    case 'error':
      // A dot's background compact that fails says nothing in its chat: the next turn tries again.
      if (chat.quietCompact && !e.fatal) return chat
      return {
        ...chat,
        timeline: [...chat.timeline, { kind: 'error', id: localId('err'), message: e.message, fatal: !!e.fatal, ...(e.planLimit ? { planLimit: true as const } : {}), ...(e.loginAgain ? { loginAgain: e.loginAgain } : {}) }],
        updatedAt: now
      }

    case 'turn-done': {
      // Steers the brain never read: back to the queue after a Stop (it waits) or an error (it goes out next, e.g. after
      // Helm gave up on a quiet reply), or shown where they are.
      const unread = chat.timeline.filter((i): i is Extract<TimelineItem, { kind: 'user' }> => i.kind === 'user' && i.steer === 'pending')
      const backToQueue = e.reason === 'complete' ? [] : unread.filter(item => !item.liveSpeech)
      // The chat's own AI never saw a turn the fast pilot finished alone, so its next recap must tell it.
      const alone = e.pilot ? findLastIndex(chat.timeline, isTurnStart) : -1
      const timeline = chat.timeline.flatMap((item, i): TimelineItem[] => {
        if (i === alone && item.kind === 'user') return [{ ...item, by: 'live' }]
        if (item.kind === 'user' && item.steer === 'pending' && item.liveSpeech && e.reason !== 'complete') return [{ ...item, steer: undefined }]
        if (item.kind === 'user' && item.steer === 'pending') return e.reason !== 'complete' ? [] : [{ ...item, steer: 'landed' }]
        if (item.kind === 'text' && !item.done) {
          const { raw: _raw, ...text } = item
          return [{ ...text, done: true }]
        }
        if (item.kind === 'approval' && item.state === 'waiting') return [{ ...item, state: 'denied' as const }]
        if (item.kind === 'tools' && item.steps.some((s) => s.status === 'running')) {
          return [{ ...item, endedAt: now, steps: item.steps.map((s) => (s.status === 'running' ? { ...s, status: 'stopped' as const, endedAt: now } : s)) }]
        }
        return [item]
      })
      if (e.reason === 'cancelled') timeline.push({ kind: 'stopped', id: localId('stop') })
      if (chat.compacting) {
        const { autoCompact: _auto, quietCompact: _quiet, ...rest } = chat
        return { ...rest, timeline, running: false, compacting: false, updatedAt: now }
      }
      // A Dot has a live work row even when interrupted. Keep its final
      // duration without displacing the stop or error marker at the end.
      const dot = dotIdOfChat(chat.id)
      if (dot ? !dotQuestionPosted(timeline) : e.reason === 'complete') {
        // "Worked for 12s" goes after the answer, before the turn's changes card (Codex order).
        const lastUser = findLastIndex(timeline, isTurnStart)
        const started = lastUser >= 0 ? (timeline[lastUser] as { at?: number }).at : undefined
        if (started !== undefined && now >= started) {
          const item: TimelineItem = { kind: 'worked', id: localId('worked'), ms: now - started, ...(e.slow ? { slow: e.slow } : {}) }
          const last = timeline[timeline.length - 1]
          if (last?.kind === 'changes' || (dot && (last?.kind === 'stopped' || last?.kind === 'error'))) timeline.splice(timeline.length - 1, 0, item)
          else timeline.push(item)
        }
      }
      const goal = chat.goal ? goalTurnDone(chat, chat.goal, timeline, e.reason, now) : undefined
      const { live: _live, turnTokens: _tokens, waiting: _waiting, activity: _activity, ...rest } = chat
      // A quiet turn that ended (the user's Stop, or Helm gave up): the AI is told the truth with the next message.
      const quiet = quietNoteFor(chat.waiting, e.reason, now)
      const notes = [chat.pendingNote, goal?.ended ? GOAL_OVER_NOTE : undefined, quiet].filter(Boolean)
      const queue = backToQueue.length
        ? [...backToQueue.map((u) => ({ id: u.id, text: u.text, ...(u.attachments?.length ? { attachments: u.attachments } : {}) })), ...(chat.queue ?? [])]
        : chat.queue
      return {
        ...rest,
        timeline,
        running: false,
        updatedAt: now,
        ...(goal ? { goal: goal.goal } : {}),
        ...(notes.length ? { pendingNote: notes.join('\n') } : {}),
        ...(queue?.length ? { queue } : {}),
        ...(e.reason === 'cancelled' && queue?.length ? { queuePaused: true } : {})
      }
    }
  }
}

/**
 * The note for the AI after a quiet turn ended: the user pressed Stop, or Helm gave up after asking again.
 * Never for a long step the user stopped (the step was running, the AI service was not the wait).
 */
function quietNoteFor(wait: TurnWait | undefined, reason: 'complete' | 'cancelled' | 'error', now: number): string | undefined {
  if (!wait || wait.on === 'tool') return undefined
  if (reason === 'cancelled') return quietTurnNote(now - wait.since, 'stopped')
  if (reason === 'error' && wait.restarted) return quietTurnNote(now - wait.since, 'gave-up')
  return undefined
}

/** The goal after a turn ended; adds the Goal reached card or the pause's line to `timeline` (in place). */
function goalTurnDone(chat: Chat, goal: Goal, timeline: TimelineItem[], reason: 'complete' | 'cancelled' | 'error', now: number): { goal: Goal; ended: boolean } {
  const start = findLastIndex(timeline, isTurnStart)
  const turn = start >= 0 ? timeline.slice(start) : timeline
  const said = [...turn].reverse().find((i): i is Extract<TimelineItem, { kind: 'text' }> => i.kind === 'text' && !!i.text.trim())?.text ?? ''
  const next = goalAfterTurn(
    goal,
    {
      reason,
      files: turn.some((i) => i.kind === 'changes' && i.files.length > 0) || (chat.live?.files ?? 0) > 0,
      said,
      planOpen: turn.some((i) => i.kind === 'plan' && i.state === 'open')
    },
    now
  )
  const wasRunning = goal.status === 'running'
  if (wasRunning && next.status === 'reached') {
    timeline.push({ kind: 'goal-reached', id: localId('goal'), goal: next.text, summary: next.last?.why || said.split('\n')[0] || '', turns: next.turn, ms: now - next.startedAt })
  } else if (wasRunning && next.status === 'paused' && (next.reason === 'limit' || next.reason === 'loop')) {
    timeline.push({ kind: 'marker', id: localId('mark'), label: next.reason === 'loop' ? `Goal paused. ${GOAL_LOOP_WHY}` : goalPauseLabel(next) })
  }
  return { goal: next, ended: wasRunning && next.status === 'reached' }
}

/** A user message that started a turn (steered messages join the running turn instead). */
export function isTurnStart(item: TimelineItem): boolean {
  return item.kind === 'user' && !item.steer
}

/** The message of the user's that started the latest job. A goal's quiet turns belong to the job they carry on. */
export function jobStart(items: readonly TimelineItem[]): Extract<TimelineItem, { kind: 'user' }> | undefined {
  return items.findLast((i): i is Extract<TimelineItem, { kind: 'user' }> => i.kind === 'user' && !i.steer && !i.goalTurn)
}

/** The user message that started the latest turn. */
export function lastTurnStart(chat: Chat): Extract<TimelineItem, { kind: 'user' }> | undefined {
  const i = findLastIndex(chat.timeline, isTurnStart)
  return i >= 0 ? (chat.timeline[i] as Extract<TimelineItem, { kind: 'user' }>) : undefined
}

const approvalByTimeline = new WeakMap<Chat['timeline'], boolean>()

/** True while the brain is waiting on the user's Allow / Deny. */
export function waitingApproval(chat: Chat): boolean {
  const cached = approvalByTimeline.get(chat.timeline)
  if (cached !== undefined) return cached
  const waiting = chat.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting')
  approvalByTimeline.set(chat.timeline, waiting)
  return waiting
}

export function isSubagent(step: ToolStep): boolean {
  return step.kind === 'other' && (step.tool === 'Agent' || step.tool === 'Task' || step.tool === 'spawn_agent')
}

export function isSubagentGroup(steps: readonly ToolStep[]): boolean {
  return steps.length > 0 && steps.every(isSubagent)
}

/** A group of computer-use steps (shown as Codex's quiet "Used computer" rows). */
export function isComputerGroup(steps: readonly Pick<ToolStep, 'kind'>[]): boolean {
  return steps.length > 0 && steps.every((s) => s.kind === 'computer')
}

/** The label of a folded tool row. */
export function toolGroupLabel(steps: readonly ToolStep[]): string {
  const n = steps.length
  const noun = n === 1 ? 'tool' : 'tools'
  const running = steps.some((s) => s.status === 'running')
  if (running) return `Running ${n} ${noun}`
  // A skill is named: "Used the taste skill, read 2 files".
  const skills = steps.map((s) => skillOfStep(s)).filter((x): x is string => !!x)
  if (skills.length) {
    const rest = steps.filter((s) => !skillOfStep(s))
    const tail = rest.length ? rollupLabel(rest) : ''
    return tail ? `${usedSkillsLabel(skills)}, ${tail.charAt(0).toLowerCase()}${tail.slice(1)}` : usedSkillsLabel(skills)
  }
  const failed = steps.filter((s) => s.status === 'failed').length
  const base = `Ran ${n} ${noun}`
  return failed > 0 ? `${base}, ${failed} failed` : base
}

/** Totals of a changes card. */
export function changeTotals(files: readonly { adds: number; dels: number }[]): { adds: number; dels: number } {
  return files.reduce((t, f) => ({ adds: t.adds + f.adds, dels: t.dels + f.dels }), { adds: 0, dels: 0 })
}

/** True while this tool row should show its spinner. */
export function toolGroupBusy(steps: readonly ToolStep[], isLastItem: boolean, chatRunning: boolean): boolean {
  return steps.some((s) => s.status === 'running') || (chatRunning && isLastItem)
}

/** 12300 -> "12.3k", 980 -> "980". */
export function shortTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** Short chat title from the first message. */
export function titleFromText(text: string, max = 60): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ') ?? ''
  if (!line) return 'New task'
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

function findLastIndex<T>(arr: readonly T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i] as T)) return i
  return -1
}
