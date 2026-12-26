/**
 * What a brain is told when a step waits on the user or is cut off.
 * One rule: the answer says what really happened and what to do next. An AI that is told something
 * false ("could not check" while Helm was waiting for a click) guesses a cause and tries again.
 */

function waited(ms: number): string {
  if (ms >= 90_000) return `${Math.round(ms / 60_000)} minutes`
  const s = Math.max(1, Math.round(ms / 1000))
  return s === 1 ? '1 second' : `${s} seconds`
}

/** How every "asked, no answer" text starts (the step row's short label is picked by it). */
export const NO_ANSWER_START = 'Not run. Tinihero asked the user to allow this'
/** The step row's words for it. */
export const NO_ANSWER_SUMMARY = 'Not run: the question got no answer'

/** Helm's card got no answer in `waitMs`. `title` is the card's ("Delete ~/x?"). */
export function guardNoAnswer(title: string, waitMs: number): string {
  const what = title.trim().replace(/\?$/, '')
  const about = what ? ` (${what.charAt(0).toLowerCase()}${what.slice(1)})` : ''
  return `${NO_ANSWER_START}${about} and no answer came in ${waited(waitMs)}, so Tinihero stopped waiting and closed the question. Do other work, or tell the user what you need and run it again when they are back.`
}

/** A real failure: Helm's check could not be reached or gave no usable answer. */
export const GUARD_NO_CHECK = 'Blocked: Tinihero could not check this command.'
/** The guard itself could not start: a chat that relies on it does not start either (shown in the chat). */
export const GUARD_DOWN =
  'Tinihero couldn’t start its command safety check, so the chat didn’t run.'
/** An asker's own hour ran out with its request still open (Helm answers sooner, so this is a last resort). */
export const GUARD_ASKER_GAVE_UP =
  'Not run. Tinihero was still waiting, most likely for the user to allow this, and no answer came in an hour. Do other work, or tell the user what you need and run it again when they are back.'

/**
 * Both brains, on the Mac. The first step that touches Downloads, Desktop or Documents makes macOS show
 * its own permission box and hold the step until the user clicks; the brain only saw "did not complete within
 * its 120s timeout" and carried on as if the copy had happened.
 */
export const FOLDER_PERMISSION_NOTE = `## macOS permission boxes
- A step that touches Downloads, Desktop or Documents can wait on a macOS permission box the user must click. If such a step hangs, is cut off or moves to the background: tell the user to click Allow on it, then run the step again. Never carry on as if it had worked.`

/** The most lines of file one write call should carry (well under the smallest reply cap Helm sets). */
export const LONG_FILE_PART_LINES = 400

/** Pi brains: said up front, so a long file is never lost to the reply-size cap. */
export const LONG_FILE_NOTE_PI = `## Long files
- A reply has a size limit (thinking included); a tool call past it is thrown away whole. Never put a long file into one write call: write the first part (at most about ${LONG_FILE_PART_LINES} lines), then add the rest with edit (replace the last line with it plus the next part). Same for a very long edit or command.`

/** How Pi's own answer for a tool call cut by the reply-size cap starts (pi-agent-core, agent-loop.js). */
export const PI_REPLY_CUT = /^Tool call "([^"]+)" was not executed: the response hit the output token limit/
/** The step row's words for it. */
export const REPLY_CUT_SUMMARY = 'Not run: the reply got too long and was cut off'

/** What the brain is told instead of Pi's "Re-issue the tool call with complete arguments", which would hit the same wall. */
export function replyCutAnswer(tool: string, maxTokens?: number): string {
  const cap = maxTokens && maxTokens > 0 ? ` (about ${maxTokens.toLocaleString('en-US')} tokens, thinking included)` : ''
  const start = `Not run: your reply hit the size limit for one reply${cap} before this ${tool} call was complete, so nothing was ${tool === 'write' || tool === 'edit' ? 'written' : 'done'}. Sending the same call again will be cut off the same way.`
  if (tool === 'write' || tool === 'edit')
    return `${start} Do it in parts: write the first part of the file (at most about ${LONG_FILE_PART_LINES} lines) with write, then add the rest in further steps with edit (replace the file's last line with that line plus the next part).`
  return `${start} Split it into smaller steps. For a long file: write the first part (at most about ${LONG_FILE_PART_LINES} lines) with write, then add the rest with edit.`
}

// ---- The silence clock ------------------------------------------------

/** "4 minutes", "1 minute", "45 seconds": how long something was quiet, for the AI and for the screen. */
export function quietFor(ms: number): string {
  if (ms >= 90_000) return `${Math.round(ms / 60_000)} minutes`
  if (ms >= 60_000) return '1 minute'
  const s = Math.max(1, Math.round(ms / 1000))
  return s === 1 ? '1 second' : `${s} seconds`
}

/** The hidden note the AI gets after Helm cut a quiet request (it carries on in the same turn). */
export function stallRestartNote(quietMs: number): string {
  return `(Note from Tinihero: the AI service sent nothing for ${quietFor(quietMs)}, so Tinihero cut that request off and asked again. Carry on from where you were; do not redo steps that already finished.)`
}

/** The error that ends a turn after the restarted request went quiet too. `who` = "Claude" or "The AI service". */
export function stallGiveUp(who: string, quietMs: number): string {
  return `${who} sent nothing for ${quietFor(quietMs)}, even after Tinihero asked again, so Tinihero stopped this task. The service may be down or overloaded: try again in a few minutes, or pick another model.`
}

/**
 * Told to the AI with the user's next message after a quiet turn ended (the user pressed Stop, or Helm gave up),
 * so its answer about the gap is the truth instead of a guess: it is never shown a clock.
 */
export function quietTurnNote(quietMs: number, how: 'stopped' | 'gave-up'): string {
  const ended = how === 'stopped' ? 'the user stopped it' : 'Tinihero stopped it'
  return `(Note from Tinihero: your last request got no answer from the AI service for ${quietFor(quietMs)}, and ${ended}. The wait was the service, not something you did. If the user asks what happened, say that.)`
}

/** The brain did not answer Helm's interrupt of a quiet request either: the turn ends with this. */
export const STALL_NO_INTERRUPT = 'The AI service went quiet and the AI program did not answer when Tinihero asked it to stop waiting, so Tinihero stopped this task. Send your message again to carry on.'
