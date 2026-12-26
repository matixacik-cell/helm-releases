import { describe, expect, it } from 'vitest'
import {
  clampLimit,
  GOAL_DEFAULT_LIMIT,
  GOAL_KEEP_GOING_TURNS,
  goalAfterTurn,
  goalClockLabel,
  goalContinueMessage,
  goalEdit,
  goalElapsed,
  goalHold,
  goalKeepGoing,
  goalLine,
  goalNotice,
  goalPause,
  goalPauseLabel,
  goalPauseNote,
  goalResume,
  goalStatusLine,
  goalStop,
  isLooping,
  parseVerdict,
  saysSame,
  splitVerdict,
  startGoal,
  stripVerdict,
  visibleGoalText,
  type Goal,
  type GoalTurnResult
} from './goal'

const block = (status: string, why = 'Pages built.', next = 'Run the tests.') => `<goal-verdict>\nstatus: ${status}\nwhy: ${why}\nnext: ${next}\n</goal-verdict>`
const goal = (patch: Partial<Goal> = {}): Goal => ({ ...startGoal('Build the site', 20, 1000, 'u1', 0), ...patch })
const done = (patch: Partial<GoalTurnResult> = {}): GoalTurnResult => ({ reason: 'complete', files: true, said: 'Worked on it.', planOpen: false, ...patch })

describe('parseVerdict', () => {
  it('reads the block', () => {
    expect(parseVerdict(`All good.\n\n${block('not done')}`)).toEqual({ done: false, why: 'Pages built.', next: 'Run the tests.' })
    expect(parseVerdict(block('done', 'Everything passes.', 'nothing'))).toEqual({ done: true, why: 'Everything passes.', next: 'nothing' })
  })
  it('takes "not done" spelled any way, before "done"', () => {
    for (const s of ['not done', 'NOT DONE', 'not-done', 'Not done yet', 'in progress', 'incomplete', 'no']) expect(parseVerdict(block(s))?.done).toBe(false)
  })
  it('takes "done" spelled any way', () => {
    for (const s of ['done', 'DONE', 'Done.', 'complete', 'completed', 'finished', 'yes', 'met']) expect(parseVerdict(block(s))?.done).toBe(true)
  })
  it('the last block wins', () => {
    expect(parseVerdict(`${block('done')}\nmore work\n${block('not done')}`)?.done).toBe(false)
  })
  it('survives odd formatting', () => {
    expect(parseVerdict('<GOAL-VERDICT>\n**Status:** done\n**Why:** ok\n</GOAL-VERDICT>')).toEqual({ done: true, why: 'ok', next: '' })
    expect(parseVerdict('```\n<goal-verdict>\nstatus: not done\nwhy: x\n</goal-verdict>\n```')?.done).toBe(false)
    expect(parseVerdict('<goal-verdict status="done">all pages built</goal-verdict>')).toEqual({ done: true, why: 'all pages built', next: '' })
    expect(parseVerdict('<goal-verdict>done. all pages built</goal-verdict>')).toEqual({ done: true, why: 'all pages built', next: '' })
    // Cut off mid-block.
    expect(parseVerdict('text\n<goal-verdict>\nstatus: not done\nwhy: halfway')).toEqual({ done: false, why: 'halfway', next: '' })
  })
  it('falls back to a plain "Goal verdict:" line near the end', () => {
    expect(parseVerdict('Worked.\n\nGoal verdict: done - all pages built')).toEqual({ done: true, why: 'all pages built', next: '' })
    expect(parseVerdict('**Goal verdict:** not done. Tests fail. Next: fix them')).toMatchObject({ done: false, next: 'fix them' })
  })
  it('missing or unreadable = null', () => {
    expect(parseVerdict('I am done with this task.')).toBeNull()
    expect(parseVerdict('<goal-verdict>\nstatus: maybe\n</goal-verdict>')).toBeNull()
    expect(parseVerdict('')).toBeNull()
  })
  it('a "goal verdict" mention early in a long reply is not a verdict', () => {
    expect(parseVerdict('Goal verdict: done\nline\nline\nline\nline')).toBeNull()
  })
})

describe('hiding the block', () => {
  it('strips it from the reply', () => {
    expect(stripVerdict(`Answer.\n\n${block('done')}`)).toBe('Answer.')
    expect(stripVerdict(`Answer.\n\n\`\`\`\n${block('done')}\n\`\`\``)).toBe('Answer.')
    expect(stripVerdict(`${block('not done')}\nAfter it.`).trim()).toBe('After it.')
  })
  it('hides a tag still being written while it streams', () => {
    expect(visibleGoalText('Answer.\n\n<goal-ver')).toBe('Answer.')
    expect(visibleGoalText('Answer.\n\n<')).toBe('Answer.')
    expect(visibleGoalText('Answer.\n\n<goal-verdict>\nstatus: no')).toBe('Answer.')
    expect(visibleGoalText('a < b and <div>')).toBe('a < b and <div>')
  })
  it('splitVerdict also removes the tagless line', () => {
    expect(splitVerdict('Worked.\n\nGoal verdict: done - all built')).toEqual({ text: 'Worked.', verdict: { done: true, why: 'all built', next: '' } })
    expect(splitVerdict('Nothing special.')).toEqual({ text: 'Nothing special.', verdict: null })
  })
})

describe('the turn limit', () => {
  it('clamps to 1-100', () => {
    expect(clampLimit(0)).toBe(1)
    expect(clampLimit(250)).toBe(100)
    expect(clampLimit(7.4)).toBe(7)
    expect(clampLimit(Number.NaN)).toBe(GOAL_DEFAULT_LIMIT)
  })
  it('pauses when the last turn is used', () => {
    const g = goal({ turn: 20 })
    const after = goalAfterTurn(g, done(), 2000)
    expect(after.status).toBe('paused')
    expect(after.reason).toBe('limit')
    expect(goalStatusLine(after)).toBe('Paused after 20 rounds to save your usage')
  })
  it('keeps running under it', () => {
    expect(goalAfterTurn(goal({ turn: 19 }), done(), 2000).status).toBe('running')
  })
  it('Keep going gives 20 more rounds and runs again', () => {
    const atLimit = goalAfterTurn(goal({ turn: 20 }), done(), 2000)
    expect(goalResume(atLimit, GOAL_KEEP_GOING_TURNS, 3000)).toMatchObject({ status: 'running', limit: 40 })
    // A plain resume cannot run past the limit.
    expect(goalResume(atLimit, 0, 3000).status).toBe('paused')
  })
  it('a done verdict on the last turn reaches the goal, not the limit', () => {
    const after = goalAfterTurn(goal({ turn: 20, verdict: { done: true, why: 'Shipped', next: '' } }), done(), 2000)
    expect(after.status).toBe('reached')
    expect(after.last?.why).toBe('Shipped')
    expect(after.endedAt).toBe(2000)
  })
  it('a missing verdict counts as not done, and the turn still counts', () => {
    const after = goalAfterTurn(goal({ turn: 3 }), done({ said: 'I did a thing.' }), 2000)
    expect(after.status).toBe('running')
    expect(after.recent.at(-1)?.said).toBe('I did a thing.')
  })
})

describe('the loop guard', () => {
  const memo = (said: string, files = false) => ({ said, files })
  it('saysSame ignores order, case and punctuation', () => {
    expect(saysSame('Still blocked on the API key.', 'still BLOCKED on the api key')).toBe(true)
    expect(saysSame('Built the header', 'Wrote the footer tests')).toBe(false)
    expect(saysSame('', '')).toBe(true)
  })
  it('needs 3 turns in a row', () => {
    expect(isLooping([memo('same'), memo('same')])).toBe(false)
    expect(isLooping([memo('same'), memo('same'), memo('same')])).toBe(true)
  })
  it('a turn that changed files breaks it', () => {
    expect(isLooping([memo('same'), memo('same', true), memo('same')])).toBe(false)
  })
  it('different words break it', () => {
    expect(isLooping([memo('checking the header'), memo('checking the header'), memo('now writing the footer tests')])).toBe(false)
  })
  it('pauses with the loop reason on the third identical turn', () => {
    let g = goal()
    for (let i = 1; i <= 2; i++) {
      g = goalAfterTurn({ ...g, turn: i, verdict: { done: false, why: 'Same.', next: 'Same.' } }, done({ files: false }), 2000)
      expect(g.status).toBe('running')
    }
    g = goalAfterTurn({ ...g, turn: 3, verdict: { done: false, why: 'Same.', next: 'Same.' } }, done({ files: false }), 2000)
    expect(g.status).toBe('paused')
    expect(g.reason).toBe('loop')
  })
  it('Resume starts counting afresh', () => {
    const g = goal({ turn: 5, status: 'paused', reason: 'loop', recent: [memo('s'), memo('s'), memo('s')] })
    expect(goalResume(g, 0, 3000)).toMatchObject({ status: 'running', recent: [] })
  })
})

describe('pause, resume, stop', () => {
  it('Pause mid-turn waits for the turn to finish', () => {
    const g = goalPause(goal(), true, 1500)
    expect(g).toMatchObject({ status: 'running', pauseAfterTurn: true })
    expect(goalStatusLine(g)).toBe('Pausing after this turn')
    const after = goalAfterTurn(g, done(), 2000)
    expect(after).toMatchObject({ status: 'paused', reason: 'user' })
    expect(after.pauseAfterTurn).toBeUndefined()
  })
  it('Pause between turns pauses at once; Keep going cancels a pending pause', () => {
    expect(goalPause(goal(), false, 1500)).toMatchObject({ status: 'paused', reason: 'user' })
    expect(goalKeepGoing(goalPause(goal(), true, 1500)).pauseAfterTurn).toBeUndefined()
  })
  it('Pause and a done verdict: the goal is reached', () => {
    expect(goalAfterTurn({ ...goalPause(goal(), true, 1500), verdict: { done: true, why: 'y', next: '' } }, done(), 2000).status).toBe('reached')
  })
  it('Esc (a cancelled turn) pauses; a pending Pause reads as the user\'s pause', () => {
    expect(goalAfterTurn(goal(), done({ reason: 'cancelled' }), 2000)).toMatchObject({ status: 'paused', reason: 'turn-stopped' })
    expect(goalAfterTurn(goalPause(goal(), true, 1500), done({ reason: 'cancelled' }), 2000)).toMatchObject({ status: 'paused', reason: 'user' })
  })
  it('an error pauses', () => {
    expect(goalAfterTurn(goal(), done({ reason: 'error' }), 2000)).toMatchObject({ status: 'paused', reason: 'error' })
  })
  it('an open Plan card pauses', () => {
    expect(goalAfterTurn(goal(), done({ planOpen: true }), 2000)).toMatchObject({ status: 'paused', reason: 'plan' })
  })
  it('a plain resume of a pause keeps the limit', () => {
    expect(goalResume(goal({ status: 'paused', reason: 'user', turn: 3 }), 0, 3000)).toMatchObject({ status: 'running', limit: 20, turn: 3 })
  })
  it('a stopped goal never changes after a turn', () => {
    const g = goalStop(goal(), 2000)
    expect(g.status).toBe('stopped')
    expect(goalAfterTurn(g, done(), 3000)).toEqual(g)
  })
})

describe('edit', () => {
  it('marks a changed text so the next turn tells the brain, and leaves the hidden limit alone', () => {
    const g = goalEdit(goal(), 'Build the shop')
    expect(g).toMatchObject({ text: 'Build the shop', limit: 20, edited: true })
    expect(goalContinueMessage(g, 4, false)).toContain('The goal is now: Build the shop')
  })
  it('the same text is not an edit; an empty one keeps the old', () => {
    expect(goalEdit(goal(), 'Build the site').edited).toBeUndefined()
    expect(goalEdit(goal(), '   ').text).toBe('Build the site')
  })
})

describe('the clock', () => {
  it('counts from the start while it runs', () => {
    expect(goalElapsed(goal(), 3500)).toBe(2500)
  })
  it('writes time the short way', () => {
    expect(goalClockLabel(0)).toBe('0s')
    expect(goalClockLabel(2999)).toBe('2s')
    expect(goalClockLabel(64_000)).toBe('1m 4s')
    expect(goalClockLabel(8_460_000)).toBe('2h 21m')
  })
  it('stops on a pause and leaves paused time out', () => {
    const paused = goalPause(goal(), false, 3000)
    expect(goalElapsed(paused, 99_000)).toBe(2000)
    const back = goalResume(paused, 0, 50_000)
    expect(goalElapsed(back, 51_000)).toBe(3000)
  })
  it('keeps running while a mid-turn Pause waits, and stops when the turn ends', () => {
    const pausing = goalPause(goal(), true, 2000)
    expect(goalElapsed(pausing, 4000)).toBe(3000)
    const after = goalAfterTurn(pausing, done(), 5000)
    expect(goalElapsed(after, 99_000)).toBe(4000)
  })
  it('stops when the limit, the loop guard, an error or the end stops the goal', () => {
    expect(goalElapsed(goalAfterTurn(goal({ turn: 20 }), done(), 4000), 99_000)).toBe(3000)
    expect(goalElapsed(goalAfterTurn(goal(), done({ reason: 'error' }), 4000), 99_000)).toBe(3000)
    expect(goalElapsed(goalHold(goal(), 'error', 4000), 99_000)).toBe(3000)
    expect(goalElapsed(goalStop(goal(), 4000), 99_000)).toBe(3000)
    expect(goalElapsed(goalAfterTurn(goal({ verdict: { done: true, why: 'y', next: '' } }), done(), 4000), 99_000)).toBe(3000)
  })
  it('a goal from before the clock starts at nothing and counts once resumed', () => {
    const { activeMs: _a, activeSince: _s, ...old } = goal({ status: 'paused', reason: 'user' })
    expect(goalElapsed(old, 99_000)).toBe(0)
    expect(goalElapsed(goalResume(old, 0, 100_000), 101_000)).toBe(1000)
  })
})

describe('no numbers while it runs', () => {
  it('the status line has none', () => {
    expect(goalStatusLine(goal({ turn: 7 }))).toBe('Goal running')
    expect(goalStatusLine(goalPause(goal({ turn: 7 }), true, 1500))).toBe('Pausing after this turn')
    for (const g of [goal({ turn: 7 }), goalPause(goal({ turn: 7 }), true, 1500)]) expect(goalStatusLine(g)).not.toMatch(/\d/)
  })
  it('only the limit note names the rounds', () => {
    expect(goalPauseLabel(goal({ status: 'paused', reason: 'limit', limit: 40 }))).toBe('Paused after 40 rounds to save your usage')
    expect(goalPauseNote(goal({ status: 'paused', reason: 'limit' }))).toBe('Paused after 20 rounds to save your usage')
    expect(goalPauseNote(goal({ status: 'paused', reason: 'user' }))).toBeNull()
    expect(goalPauseNote(goal({ status: 'paused', reason: 'restart' }))).toBe('Tinihero closed while this was running')
  })
})

describe('what the brain hears', () => {
  it('the first line asks for the block and names the limit', () => {
    const l = goalLine(20)
    expect(l).toContain('<goal-verdict>')
    expect(l).toContain('at most 20')
    expect(parseVerdict(l)).toBeNull() // the template itself is not a verdict.
  })
  it('a quiet turn reminds it of the block; a fresh conversation hears the goal again', () => {
    const g = goal({ turn: 3 })
    expect(goalContinueMessage(g, 4, false)).toBe('Continue toward the goal (turn 4 of 20). End with the <goal-verdict> block.')
    const retold = goalContinueMessage(g, 4, true)
    expect(retold).toContain('The goal: Build the site')
    expect(retold).toContain('status: done OR not done')
  })
})

describe('notifications', () => {
  it('reached, limit and loop notify; the user\'s own pause does not', () => {
    expect(goalNotice(goal({ status: 'reached', last: { done: true, why: 'Shipped', next: '' } }))?.body).toBe('Goal reached: Shipped')
    expect(goalNotice(goal({ status: 'paused', reason: 'limit' }))?.body).toBe('Paused after 20 rounds to save your usage')
    expect(goalNotice(goal({ status: 'paused', reason: 'loop' }))?.body).toContain('said the same thing')
    expect(goalNotice(goal({ status: 'paused', reason: 'user' }))).toBeNull()
    expect(goalNotice(goal())).toBeNull()
  })
})
