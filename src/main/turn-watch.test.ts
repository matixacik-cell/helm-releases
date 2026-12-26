import { describe, expect, it } from 'vitest'
import type { EngineEvent, TurnWait } from '@shared/engine'
import { STALL_CUT_MS, TurnWatch, timingsFromEnv, turnLogLine, turnWatchTimings, type TurnSummary } from './turn-watch'

const T = turnWatchTimings(20_000) // show 4 s, cut 20 s, thinking 40 s

function setup() {
  let now = 1_000_000
  const waits: (TurnWait | null)[] = []
  const cuts: { how: string; quietMs: number }[] = []
  const ends: TurnSummary[] = []
  const w = new TurnWatch({
    now: () => now,
    timings: T,
    onWaiting: (_id, wait) => waits.push(wait),
    onCut: (_id, how, quietMs) => cuts.push({ how, quietMs }),
    onTurnEnd: (s) => ends.push(s)
  })
  const ev = (e: Record<string, unknown>) => w.event({ chatId: 'c1', ...e } as EngineEvent)
  /** Move the clock on, looking every second like the real timer does. */
  const pass = (ms: number) => {
    for (let left = ms; left > 0; left -= 1000) {
      now += Math.min(1000, left)
      w.tick()
    }
  }
  w.begin('c1')
  return { w, waits, cuts, ends, ev, pass, at: () => now }
}

describe('the silence clock', () => {
  it('scales every limit from the one cut time, and HELM_STALL_MS sets it', () => {
    expect(turnWatchTimings()).toMatchObject({ cutMs: STALL_CUT_MS, showMs: 60_000, thinkCutMs: STALL_CUT_MS * 2 })
    expect(T).toMatchObject({ cutMs: 20_000, showMs: 4000, thinkCutMs: 40_000 })
    expect(timingsFromEnv({ HELM_STALL_MS: '20000' }).cutMs).toBe(20_000)
    expect(timingsFromEnv({}).cutMs).toBe(STALL_CUT_MS)
  })

  it('says nothing while work shows, and tells the screen once a turn has been quiet', () => {
    const s = setup()
    s.pass(3000)
    expect(s.waits).toEqual([])
    s.pass(1000)
    expect(s.waits).toEqual([{ on: 'model', since: s.at() - 4000 }])
    // Real words: the wait is over.
    s.ev({ type: 'text-delta', messageId: 'm', text: 'hi' })
    expect(s.waits.at(-1)).toBeNull()
  })

  it('never counts keep-alives as work: a server that only says "still here" is still quiet', () => {
    const s = setup()
    for (let i = 0; i < 6; i++) {
      s.pass(1000)
      s.ev({ type: 'activity', activity: { kind: 'keepalive' } })
    }
    expect(s.waits).toHaveLength(1)
    expect(s.waits[0]!.on).toBe('model')
  })

  it('shows the brain retrying ("trying again (3 of 11)") without calling it work', () => {
    const s = setup()
    s.pass(5000)
    s.ev({ type: 'activity', activity: { kind: 'retry', attempt: 3, of: 11 } })
    expect(s.waits.at(-1)).toMatchObject({ on: 'model', attempt: 3, of: 11 })
    expect(s.waits.at(-1)!.since).toBe(s.at() - 5000)
  })

  it('cuts a quiet request once, then gives up; the screen keeps counting from the first quiet moment', () => {
    const s = setup()
    const quietFrom = s.at()
    s.pass(20_000)
    expect(s.cuts).toEqual([{ how: 'restart', quietMs: 20_000 }])
    expect(s.waits.at(-1)).toEqual({ on: 'model', since: quietFrom, restarted: true })
    s.pass(19_000)
    expect(s.cuts).toHaveLength(1)
    s.pass(1000)
    expect(s.cuts.at(-1)).toEqual({ how: 'give-up', quietMs: 40_000 })
    s.pass(30_000)
    expect(s.cuts).toHaveLength(2)
    s.w.end('c1', 'error')
    expect(s.ends[0]).toMatchObject({ restarted: true, gaveUp: true, reason: 'error' })
    expect(s.ends[0]!.quiet.map((q) => q.cut)).toEqual(['restart', 'give-up'])
  })

  it('a restarted request that answers ends the stretch: the next quiet stretch gets no second restart', () => {
    const s = setup()
    s.pass(20_000)
    s.ev({ type: 'text-delta', messageId: 'm', text: 'back' })
    s.pass(20_000)
    expect(s.cuts.map((c) => c.how)).toEqual(['restart', 'give-up'])
  })

  it('gives an open thinking block twice as long, and says it is thinking', () => {
    const s = setup()
    s.ev({ type: 'activity', activity: { kind: 'thinking', open: true } })
    s.pass(5000)
    expect(s.waits.at(-1)!.on).toBe('thinking')
    s.pass(30_000)
    expect(s.cuts).toEqual([])
    s.pass(5000)
    expect(s.cuts.map((c) => c.how)).toEqual(['restart'])
  })

  it('a tool call being written is work', () => {
    const s = setup()
    for (let i = 0; i < 30; i++) {
      s.pass(1000)
      s.ev({ type: 'activity', activity: { kind: 'writing', tool: 'Write', lines: i + 2 } })
    }
    expect(s.waits).toEqual([])
    expect(s.cuts).toEqual([])
  })

  it('a long step titled only "Ran a command" is named by the short form of its command', () => {
    const s = setup()
    s.ev({ type: 'tool-start', id: 't1', kind: 'bash', title: 'Ran a command', detail: 'set -a; source ./shop.env' })
    s.pass(60_000)
    expect(s.waits.at(-1)).toMatchObject({ on: 'tool', tool: 'source shop.env' })
  })

  it('never cuts a running step (steps have their own limits), and names it', () => {
    const s = setup()
    s.ev({ type: 'tool-start', id: 't1', kind: 'bash', title: 'Run npm run build' })
    s.pass(60_000)
    expect(s.cuts).toEqual([])
    expect(s.waits.at(-1)).toMatchObject({ on: 'tool', tool: 'Run npm run build' })
    s.ev({ type: 'tool-end', id: 't1', ok: true })
    expect(s.waits.at(-1)).toBeNull()
  })

  it('a card waiting for the user\'s OK is not silence', () => {
    const s = setup()
    s.ev({ type: 'approval-request', requestId: 'r1', kind: 'bash', title: 'Delete x?' })
    s.pass(60_000)
    expect(s.waits).toEqual([])
    expect(s.cuts).toEqual([])
  })

  it('an error is not progress (Tinihero\'s own give-up error keeps the wait for the note to the AI)', () => {
    const s = setup()
    s.pass(5000)
    s.ev({ type: 'error', message: 'x' })
    expect(s.waits).toHaveLength(1)
    expect(s.waits[0]).not.toBeNull()
  })

  it('the turn log line: how long, first word, quiet stretches, no prompt text', () => {
    const s = setup()
    s.pass(2000)
    s.ev({ type: 'text-delta', messageId: 'm', text: 'hello' })
    s.pass(6000)
    s.ev({ type: 'activity', activity: { kind: 'keepalive' } })
    s.ev({ type: 'message-done', messageId: 'm', text: 'hello' })
    s.w.end('c1', 'complete')
    const line = turnLogLine(s.ends[0]!, { brain: 'claude', model: 'opus' })
    expect(line).toMatch(/chat=c1 brain=claude model=opus took=8s first=2s end=complete keepalives=1 quiet=model:6s$/)
    expect(line).not.toMatch(/hello/)
  })
})

describe('the silence clock while a turn is being stopped', () => {
  it('a half sentence flushed as finished is not work; after a Stop nothing the brain flushes clears the wait', () => {
    const s = setup()
    s.ev({ type: 'text-delta', messageId: 'm', text: 'Starting on it' })
    s.pass(5000)
    expect(s.waits.at(-1)).toMatchObject({ on: 'model' })
    s.ev({ type: 'message-done', messageId: 'm', text: 'Starting on it' })
    s.ev({ type: 'usage', usedTokens: 10, limitTokens: 100 })
    expect(s.waits.at(-1)).not.toBeNull()
    s.w.freeze('c1')
    s.ev({ type: 'tool-end', id: 'x', ok: false, summary: 'Stopped' })
    s.ev({ type: 'text-delta', messageId: 'm2', text: 'late' })
    expect(s.waits.at(-1)).not.toBeNull()
    s.pass(60_000)
    expect(s.cuts).toEqual([])
  })
})
