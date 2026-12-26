import { describe, expect, it } from 'vitest'
import type { Chat, TimelineItem } from '../types'
import { codeTurnActivity, compactLiveTurn, foldFinishedTurns, joinAdjacentTools } from './chat-activity'
import { activityIcon } from '../components/ui/ChatActivity'
import { applyEvent } from './timeline'
import { CODE_ACTIVITY_MIN_MS, holdWorkingLine } from './working-line'

const user: TimelineItem = { kind: 'user', id: 'user', text: 'Run the tests', at: 1 }
const pending: Chat = {
  id: 'test',
  projectId: null,
  title: 'Run the tests',
  brain: 'claude',
  access: 'full',
  timeline: [user],
  running: true,
  needsYou: false,
  createdAt: 1,
  updatedAt: 1
}

describe('chat activity', () => {
  it('lets the running step take over, then hands off to the first visible answer', () => {
    const activity = (chat: Chat) => codeTurnActivity(chat, 0)
    expect(activity(pending)).toEqual({ kind: 'thinking', lastToolEnd: 0 })
    const running = applyEvent(pending, { type: 'tool-start', chatId: pending.id, id: 'npm', kind: 'bash', title: 'Ran the tests' })
    expect(activity(running)).toMatchObject({ kind: 'step', step: { id: 'npm' } })
    const finished = applyEvent(running, { type: 'tool-end', chatId: pending.id, id: 'npm', ok: true }, 2000)
    expect(activity(finished)).toEqual({ kind: 'thinking', lastToolEnd: 2000 })
    const empty = applyEvent(finished, { type: 'text-delta', chatId: pending.id, messageId: 'answer', text: '\n' })
    expect(activity(empty)).toEqual({ kind: 'thinking', lastToolEnd: 2000 })
    const answering = applyEvent(empty, { type: 'text-delta', chatId: pending.id, messageId: 'answer', text: 'All tests passed.' })
    expect(activity(answering)).toEqual({ kind: 'answer' })
  })

  it('ignores a single unnamed tool argument and recognizes streamed file progress', () => {
    const fragment = applyEvent(pending, { type: 'activity', chatId: pending.id, activity: { kind: 'writing', tool: 'tool', lines: 1 } })
    expect(codeTurnActivity(fragment, 0)).toEqual({ kind: 'thinking', lastToolEnd: 0 })
    const writing = { kind: 'writing' as const, tool: 'write', file: 'dashboard.css', lines: 10 }
    const draft = applyEvent(fragment, { type: 'activity', chatId: pending.id, activity: writing })
    expect(codeTurnActivity(draft, 0)).toMatchObject({ kind: 'writing', writing: { file: 'dashboard.css', lines: 10 } })
  })

  it('coalesces a short reasoning gap after a long tool and updates the same write in place', () => {
    type Line = { text: string; lines?: number }
    const label = (line: Line) => line.text
    const same = (a: Line, b: Line) => a.lines === b.lines
    const min = CODE_ACTIVITY_MIN_MS
    const search = holdWorkingLine<Line>(null, { text: 'Searching' }, 1000, label, same, { min }).held!
    const gap = holdWorkingLine(search, { text: 'Thinking' }, 2500, label, same, { min, notBefore: 3700 })
    expect(gap).toEqual({ held: search, wakeAt: 3700 })
    const write = holdWorkingLine(search, { text: 'Writing', lines: 10 }, 2780, label, same, { min }).held!
    const progress = holdWorkingLine(write, { text: 'Writing', lines: 20 }, 3000, label, same, { min })
    expect(progress.held).toEqual({ line: { text: 'Writing', lines: 20 }, since: 2780 })
    expect(holdWorkingLine(progress.held, { text: 'Writing the answer' }, 3400, label, same, { min }).wakeAt).toBe(3980)
  })

  it('classifies step icons using the different engines’ tool names', () => {
    expect(activityIcon({ kind: 'other', title: 'Searched the web', tool: 'WebSearch' })).toBe('web')
    expect(activityIcon({ kind: 'search', title: 'Searched the web', tool: 'web_search' })).toBe('web')
    expect(activityIcon({ kind: 'search', title: 'Fetched a page', tool: 'fetch' })).toBe('web')
    expect(activityIcon({ kind: 'bash', title: 'Read public docs', tool: 'bash', detail: 'helm-web fetch https://example.com' })).toBe('web')
    expect(activityIcon({ kind: 'read', title: 'Read SKILL.md', detail: '/fixture/skills/testing/SKILL.md' })).toBe('tool')
    expect(activityIcon({ kind: 'other', title: 'Making an image', tool: 'image_generation' })).toBe('image')
    expect(activityIcon({ kind: 'bash', title: 'Ran npm test' })).toBe('terminal')
    expect(activityIcon({ kind: 'search', title: 'Searched files', tool: 'Grep' })).toBe('search')
    expect(activityIcon({ kind: 'write', title: 'Wrote test.ts' })).toBe('edit')
    expect(activityIcon({ kind: 'read', title: 'Read test.ts' })).toBe('read')
  })

  it('picks the icon that says what the step does', () => {
    expect(activityIcon({ kind: 'other', title: 'Opened example.com in the browser', tool: 'mcp__helm-browser__navigate' })).toBe('web')
    expect(activityIcon({ kind: 'other', title: 'Clicked “Cups” in the browser', tool: 'mcp__helm-browser__click' })).toBe('computer')
    expect(activityIcon({ kind: 'other', title: 'Typed in the browser', tool: 'mcp__helm-browser__type' })).toBe('computer')
    expect(activityIcon({ kind: 'bash', title: 'Clicked a button in the browser', tool: 'bash', detail: 'helm-browser click e12' })).toBe('computer')
    expect(activityIcon({ kind: 'bash', title: 'Opened localhost:3000 in the browser', tool: 'bash', detail: 'helm-browser navigate localhost:3000' })).toBe('web')
    expect(activityIcon({ kind: 'computer', title: 'Clicked Save' })).toBe('computer')
    expect(activityIcon({ kind: 'read', title: 'Read prev_cup.jpg', tool: 'Read', detail: 'public/prev_cup.jpg' })).toBe('image')
    expect(activityIcon({ kind: 'other', title: 'Used ToolSearch', tool: 'ToolSearch' })).toBe('search')
    expect(activityIcon({ kind: 'other', title: 'Used a tool', tool: 'mcp__linear__list' })).toBe('tool')
  })
})

describe('Worked for: a finished turn folds what came before its answer', () => {
  const row = (item: TimelineItem, index: number, partIndex = 0) => ({ key: partIndex ? `${item.id}#${partIndex}` : item.id, index, item, partIndex })
  const u1: TimelineItem = { kind: 'user', id: 'u1', text: 'Fix the gallery', at: 1 }
  const note: TimelineItem = { kind: 'text', id: 'note', text: 'Looking at the page first.', done: true }
  const steps: TimelineItem = { kind: 'tools', id: 'steps', steps: [] }
  const card: TimelineItem = { kind: 'approval', id: 'ask', toolKind: 'bash', title: 'Run npm test', state: 'allowed' }
  const answer: TimelineItem = { kind: 'text', id: 'answer', text: 'Done.', done: true }
  const worked: TimelineItem = { kind: 'worked', id: 'worked', ms: 61_000 }
  const u2: TimelineItem = { kind: 'user', id: 'u2', text: 'And the menu?', at: 2 }
  const running: TimelineItem = { kind: 'tools', id: 'running', steps: [] }

  it('keeps native agents visible on both sides of the answer, apart from folded tools', () => {
    let chat = applyEvent(pending, { type: 'tool-start', chatId: 'test', id: 'r', kind: 'read', title: 'Read a file' })
    for (const tool of ['Agent', 'Task', 'spawn_agent']) {
      chat = applyEvent(chat, { type: 'tool-start', chatId: 'test', id: tool, kind: 'other', tool, title: 'Running a subagent' })
      chat = applyEvent(chat, { type: 'tool-end', chatId: 'test', id: tool, title: 'Ran a subagent', detail: '12 files', ok: true })
    }
    chat = applyEvent(chat, { type: 'tool-start', chatId: 'test', id: 'w', kind: 'write', title: 'Made a file' })
    expect(chat.timeline).toHaveLength(4)
    const agents = chat.timeline[2]!
    expect(agents).toMatchObject({ kind: 'tools', steps: ['Agent', 'Task', 'spawn_agent'].map((tool) => ({ tool, title: 'Ran a subagent', detail: '12 files' })) })
    const rows = chat.timeline.map((item, index) => row(item, index))
    expect(compactLiveTurn(rows, null).map((r) => r.item)).toEqual([user, agents])
    expect(foldFinishedTurns([...rows, row(answer, 4), row(worked, 5)], new Set()).map((r) => r.item)).toEqual([user, agents, worked, answer])
  })

  it('puts "Worked for" above the answer with the notes and steps under it; cards and the next turn stay', () => {
    const rows = [row(u1, 0), row(note, 1), row(steps, 2), row(card, 3), row(answer, 4), row(worked, 5), row(u2, 6), row(running, 7)]
    const out = foldFinishedTurns(rows, new Set(['worked']))
    expect(out.map((r) => r.item.id)).toEqual(['u1', 'ask', 'worked', 'answer', 'u2', 'running'])
    const fold = out.find((r) => r.item.id === 'worked')!
    expect(fold.folded?.map((i) => i.id)).toEqual(['note', 'steps'])
    expect(fold.foldedAt).toEqual([1, 2])
    // The reply row (Copy, Branch) moves under the answer, still for the turn that ended at "Worked for".
    expect(out.find((r) => r.item.id === 'answer')?.replyFor).toBe('worked')
  })

  it('a turn the user watched keeps its text where it was: the steps go under "Worked for", which comes after the answer', () => {
    const rows = [row(u1, 0), row(note, 1), row(steps, 2), row(card, 3), row(answer, 4), row(worked, 5), row(u2, 6), row(running, 7)]
    const watched = new Set(['u1'])
    const during = compactLiveTurn(foldFinishedTurns(rows.slice(0, 5), new Set(), watched), null).map((r) => r.item.id)
    expect(during).toEqual(['u1', 'note', 'ask', 'answer'])
    const out = foldFinishedTurns(rows, new Set(['worked']), watched)
    expect(out.map((r) => r.item.id), 'the end only adds').toEqual([...during, 'worked', 'u2', 'running'])
    const fold = out.find((r) => r.item.id === 'worked')!
    expect(fold.folded).toEqual([steps])
    expect(fold.foldedAt).toEqual([2])
    expect(fold.replyFor, 'Copy and Branch come under the last row').toBe('worked')
  })

  it('a watched turn that was stopped shows its steps under its text, not between', () => {
    const stopped: TimelineItem = { kind: 'stopped', id: 'stopped' }
    const rows = [row(u1, 0), row(note, 1), row(steps, 2), row(answer, 3), row(stopped, 4)]
    expect(foldFinishedTurns(rows, new Set(), new Set(['u1'])).map((r) => r.item.id)).toEqual(['u1', 'note', 'answer', 'steps', 'stopped'])
  })

  it('folds a long narration split into parts once, and groups steps in finished turns without an answer', () => {
    const rows = [row(u1, 0), row(note, 1), row(note, 1, 1), row(answer, 2), row(worked, 3)]
    expect(foldFinishedTurns(rows, new Set(['worked']))[1]?.folded?.map((i) => i.id)).toEqual(['note'])
    const live = [row(u1, 0), row(note, 1), row(running, 2)]
    expect(foldFinishedTurns(live, new Set())).toEqual(live)
    const noAnswer = [row(u1, 0), row(steps, 1), row(worked, 2)]
    const finished = foldFinishedTurns(noAnswer, new Set(['worked']))
    expect(finished.map((r) => r.item.id)).toEqual(['u1', 'worked'])
    expect(finished.at(-1)?.folded).toEqual([steps])
  })

  it('keeps narration, cards and earlier turns while the live caption sits outside the history', () => {
    const second: TimelineItem = { kind: 'text', id: 'later', text: 'Found the store list.', done: true }
    const rows = [row(u1, 0), row(answer, 1), row(worked, 2), row(u2, 3), row(note, 4), row(steps, 5), row(second, 6), row(card, 7), row(running, 8)]
    expect(compactLiveTurn(rows, null).map((r) => r.item.id)).toEqual(['u1', 'answer', 'worked', 'u2', 'note', 'later', 'ask'])
    expect(compactLiveTurn(rows, 'running').some((r) => r.item.id === 'running')).toBe(true)
  })

  it('joins consecutive tool groups but keeps a narration between lists', () => {
    const one: TimelineItem = { kind: 'tools', id: 'one', steps: [{ id: 'read', kind: 'read', title: 'Read page', status: 'ok' }] }
    const two: TimelineItem = { kind: 'tools', id: 'two', steps: [{ id: 'search', kind: 'search', title: 'Searched files', status: 'ok' }] }
    expect(joinAdjacentTools([one, two, note, steps])).toEqual([{ ...one, steps: [...one.steps, ...two.steps] }, note, steps])
  })
})
