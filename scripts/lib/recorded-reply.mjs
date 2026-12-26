/**
 * One realistic long reply as a recorded stream, for scripts/e2e-steady-text.mjs: thinking, two paragraphs, a tool
 * call, then every kind of text an answer holds. No model runs. The pieces are cut the way the real programs cut them:
 * - Claude Code 2.1.319 (src/main/engines/claude/__fixtures__/02-*.jsonl): uneven pieces of 3 to 31 letters, mid-word.
 * - Codex app-server: one token at a time, 1 to 8 letters, much faster.
 * fake-claude.mjs and fake-codex.mjs play it when `$TMPDIR/fake-recorded-reply` exists; that file
 * holds "<reply> <seed>" (the seed picks other cuts and pauses).
 */
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const NOTE = `ZZ-TEST I looked at the page first. The **opening hours** sit in \`hours.html\`, and the map loads from a **second file** that is not linked anywhere on the site.

I will check the folder now, so the list below is complete.`

const ANSWER = `## What I found on the page

The page is fine on a computer, but on a phone the **opening hours and the address** run into each other, because \`.hours-row\` has a fixed width of \`420px\` and nothing lets it shrink.

Three things need a change:
- The **hours** need their own line on a phone.
- The map is \`1.8 MB\`, so it loads *after* everything else and pushes the text down.
- The phone number is a picture, so nobody can tap it.

- The footer still says 2024.

### Do it in this order

1. Make \`.hours-row\` wrap, so the address moves under the hours.
2. Give the map a fixed height **before it loads**, so the text stays where it is.
3. Write the phone number as text with a [tap to call link](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/a) around it.

Here is the change for the first one:

\`\`\`css
.hours-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
}

.hours-row > address {
  min-width: 220px;
}
\`\`\`

And this is how the page did before and after, on a phone:

| Check | Before | After the change |
| --- | --- | --- |
| Hours | Cut off | One line each |
| Map | Pushes the text down by about 300 px while it loads | Has its place from the start |
| Phone number | A picture | A link that starts the call |
| Loads in | 4.1 s | 1.6 s |

The map is the biggest win. If you only do one of the three today, do that one, because it is the one people see **every single time** they open the page on a slow phone.

~~I also wanted to change the footer.~~ I left the footer alone, since \`footer.html\` is shared with two other pages. Want me to do it as well?`

export const REPLIES = {
  full: [{ thinking: 900 }, { text: NOTE }, { tool: 'ls', ms: 700, output: 'hours.html\nmap.html\nfooter.html' }, { thinking: 350 }, { text: ANSWER }]
}

/** What the file asks for. */
export function recorded(file) {
  const [name, seed] = readFileSync(file, 'utf8').trim().split(' ')
  return { parts: REPLIES[name], seed: Number(seed) || 7 }
}

/** A repeatable stand-in for chance. */
function dice(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** [piece, ms to wait before it] pairs: always the same for the same text and style. */
export function pieces(text, style, seed = 7) {
  const roll = dice(seed)
  const out = []
  for (let i = 0; i < text.length; ) {
    const n = style === 'claude' ? 3 + Math.floor(roll() * 29) : 1 + Math.floor(roll() * 8)
    // The odd pause is real too: the service stops for a moment and then sends a burst.
    const pause = roll() < (style === 'claude' ? 0.05 : 0.012) ? 260 : 0
    const ms = pause + (style === 'claude' ? 18 + Math.floor(roll() * 70) : 4 + Math.floor(roll() * 22))
    out.push([text.slice(i, i + n), ms])
    i += n
  }
  return out
}

/** Claude Code's stream-json lines, in the order the real program sends them. */
export async function replayClaude({ out, session, parts, seed }) {
  const line = (type, fields) => out({ type, session_id: session, parent_tool_use_id: null, ...fields })
  const stream = (type, fields) => line('stream_event', { event: { type, ...fields } })
  let call = 0
  let index = 0
  const id = () => `msg_zz_${call}`
  const open = () => {
    call++
    index = 0
    line('system', { subtype: 'status', status: 'requesting' })
    stream('message_start', { message: { id: id() } })
  }
  open()
  for (const part of parts) {
    if (part.thinking) {
      stream('content_block_start', { index, content_block: { type: 'thinking', thinking: '' } })
      await delay(part.thinking)
      stream('content_block_stop', { index: index++ })
    } else if (part.text) {
      stream('content_block_start', { index, content_block: { type: 'text', text: '' } })
      for (const [text, ms] of pieces(part.text, 'claude', seed)) {
        await delay(ms)
        stream('content_block_delta', { index, delta: { type: 'text_delta', text } })
      }
      line('assistant', { message: { id: id(), role: 'assistant', content: [{ type: 'text', text: part.text }] } })
      stream('content_block_stop', { index: index++ })
    } else {
      const tool = { type: 'tool_use', id: `toolu_zz_${call}`, name: 'Bash', input: { command: part.tool, description: 'List the files' } }
      stream('content_block_start', { index, content_block: { ...tool, input: {} } })
      stream('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } })
      line('assistant', { message: { id: id(), role: 'assistant', content: [tool] } })
      stream('content_block_stop', { index: index++ })
      stream('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 900, output_tokens: 120 } })
      await delay(part.ms)
      line('user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool.id, content: part.output, is_error: false }] } })
      open()
    }
  }
  stream('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 1200, output_tokens: 700 } })
  line('result', { subtype: 'success', is_error: false, result: parts.at(-1).text, usage: { input_tokens: 1200, output_tokens: 700 } })
}

/** Codex app-server's notifications for the same reply (the caller sends turn/started and turn/completed). */
export async function replayCodex({ item, notify, threadId, turnId, parts, seed, cwd }) {
  let n = 0
  for (const part of parts) {
    n++
    if (part.thinking) {
      const reasoning = { type: 'reasoning', id: `rs_zz_${n}`, summary: [], content: [] }
      item(threadId, turnId, reasoning, 'started')
      await delay(part.thinking)
      item(threadId, turnId, reasoning)
    } else if (part.text) {
      const message = { type: 'agentMessage', id: `msg_zz_${n}`, phase: null, memoryCitation: null, delivery: null, questions: null }
      item(threadId, turnId, { ...message, text: '' }, 'started')
      for (const [delta, ms] of pieces(part.text, 'codex', seed)) {
        await delay(ms)
        notify('item/agentMessage/delta', { threadId, turnId, itemId: message.id, delta })
      }
      item(threadId, turnId, { ...message, text: part.text })
    } else {
      const cmd = { type: 'commandExecution', id: `call_zz_${n}`, command: `/bin/zsh -lc '${part.tool}'`, cwd, processId: null, source: 'agent', status: 'inProgress', commandActions: [{ type: 'listFiles', command: part.tool, path: null }], aggregatedOutput: null, exitCode: null, durationMs: null }
      item(threadId, turnId, cmd, 'started')
      await delay(part.ms)
      item(threadId, turnId, { ...cmd, status: 'completed', aggregatedOutput: part.output, exitCode: 0, durationMs: part.ms })
    }
  }
}
