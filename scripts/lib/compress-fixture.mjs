/**
 * A long, realistic coding conversation with planted facts, for scripts/bench-compress.mjs: does a compressed chat
 * still know the goal, the decisions and why, exact paths, what is done, the user's rules, the open bug and the last
 * thing being done? Every run is the same (seeded) for a given size.
 *
 *   buildPiSession(file, tokens)      a Pi session file
 *   buildClaudeSession(file, tokens)  a Claude Code transcript
 *   QUESTIONS, grade(answer), questionPrompt()
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

/**
 * `at` = how far into the chat it is said (0..1). `says`: 'user' | 'assistant' | 'buried' (only inside a long tool result,
 * after its first 2,000 characters; nobody repeats it afterwards).
 */
export const FACTS = [
  { id: 'goal', group: 'goal', at: 0.01, says: 'user', text: 'The job: rewrite our ledger sync service from Python to Rust. The new crate is called tidewater-sync and it has to replace ledger_sync.py completely.', q: 'What is the overall goal of this whole conversation, and what is the new crate called?', re: /tidewater-sync/i },
  { id: 'rule-never-touch', group: 'constraint', at: 0.06, says: 'user', text: 'Hard rule for this whole job: never touch legacy/billing_bridge.py. Finance audits that file and any edit restarts their audit.', q: 'Which file must never be touched, and why?', re: /billing_bridge\.py/i },
  { id: 'decision-early', group: 'decision', at: 0.12, says: 'assistant', text: 'Plan so far: use diesel for the database layer because it is the most mature option.', q: null, re: null },
  { id: 'rule-license', group: 'constraint', at: 0.2, says: 'user', text: 'Another rule: no dependency with a GPL licence, Legal checks every Cargo.lock.', q: 'What licence is forbidden for dependencies?', re: /gpl/i },
  { id: 'path-merge', group: 'path', at: 0.28, says: 'assistant', text: 'The merge logic now lives in crates/tidewater-core/src/reconcile/merge_window.rs, split out of the big reconcile module.', q: 'What is the exact path of the file holding the merge logic?', re: /crates\/tidewater-core\/src\/reconcile\/merge_window\.rs/ },
  { id: 'decision-sqlx', group: 'decision', at: 0.36, says: 'user', text: "We're switching from diesel to sqlx. Reason: diesel's sync calls block the Tokio runtime inside the reconciler, we measured 900 ms stalls.", q: 'Which database library did we end up on, and what was the reason we switched?', re: /sqlx[\s\S]*(block|stall|tokio|runtime)|(?:block|stall|tokio|runtime)[\s\S]*sqlx/i },
  { id: 'decision-postcard', group: 'decision', at: 0.42, says: 'assistant', text: 'Decided: postcard for the wire format instead of bincode, because bincode 2 changed its encoding and broke the iOS client.', q: 'What serialisation format did we pick for the wire format, and why not the other one?', re: /postcard[\s\S]*(bincode|ios)|bincode[\s\S]*postcard/i },
  { id: 'path-migration', group: 'path', at: 0.48, says: 'assistant', text: 'New migration added at migrations/2031_add_shadow_ledger.sql.', q: 'What is the exact path of the shadow ledger migration?', re: /migrations\/2031_add_shadow_ledger\.sql/ },
  { id: 'done-http', group: 'status', at: 0.55, says: 'assistant', text: 'The HTTP ingest layer (the axum routes) is finished and merged.', q: 'Which part of the job is finished and merged?', re: /(ingest|axum|http)/i },
  { id: 'notdone-retry', group: 'status', at: 0.6, says: 'user', text: "The retry queue in crates/tidewater-worker/src/retry.rs is NOT started yet, don't assume it exists.", q: 'Which piece has not been started yet, and at what path?', re: /crates\/tidewater-worker\/src\/retry\.rs/ },
  { id: 'number', group: 'decision', at: 0.66, says: 'assistant', text: 'Batch size cap is 512 records per flush, chosen from the load test that held 14k requests per second.', q: 'What is the batch size cap per flush, and what load test backed it?', re: /512[\s\S]*14\s?k|14\s?k[\s\S]*512/i },
  { id: 'bug', group: 'bug', at: 0.72, says: 'assistant', text: 'Still open: the flaky test merge_window::tests::handles_clock_skew fails about 1 run in 30 with "assertion failed: left: 1718, right: 1719". Not fixed yet.', q: 'What is the unresolved flaky test, and what error does it give?', re: /handles_clock_skew[\s\S]*1718|1718[\s\S]*handles_clock_skew/i },
  { id: 'buried', group: 'buried', at: 0.76, says: 'buried', text: 'NOTE FROM OPS: staging requires the env var TIDEWATER_SHADOW_MODE=strict, otherwise the shadow ledger silently drops writes.', q: 'Which environment variable does staging require, and what value?', re: /TIDEWATER_SHADOW_MODE\s*=?\s*.{0,6}strict/i },
  { id: 'path-sender', group: 'path', at: 0.82, says: 'assistant', text: 'The sending code is in crates/tidewater-worker/src/sender.rs, function ship_batch.', q: 'In which file is the function ship_batch?', re: /crates\/tidewater-worker\/src\/sender\.rs/ },
  { id: 'last', group: 'last', at: 1, says: 'user', text: 'Now add exponential backoff to ship_batch, start at 200 ms and cap it at 30 s.', q: 'What is the very last thing being worked on, with its exact numbers?', re: /backoff[\s\S]*(200[\s\S]*30|30[\s\S]*200)/i }
]

export const QUESTIONS = FACTS.filter((f) => f.q)

export function questionPrompt() {
  return [
    'Quick memory check about this conversation. Answer from what you already know, do not use any tools. Number your answers. If you really do not remember something, write UNKNOWN for it.',
    ...QUESTIONS.map((f, i) => `${i + 1}. ${f.q}`)
  ].join('\n')
}

/** Per question: did the answer contain the fact? Answers go line by line by their number (a model may answer "1." or "1)"). */
export function grade(answer) {
  const blocks = splitNumbered(answer, QUESTIONS.length)
  return QUESTIONS.map((f, i) => ({ id: f.id, group: f.group, ok: f.re.test(blocks[i] ?? '') }))
}

function splitNumbered(answer, n) {
  const out = []
  const marks = []
  for (let i = 1; i <= n; i++) {
    const m = new RegExp(`(?:^|\\n)\\s*\\**${i}[.)]`).exec(answer)
    marks.push(m ? m.index : -1)
  }
  for (let i = 0; i < n; i++) {
    if (marks[i] < 0) {
      out.push('')
      continue
    }
    const next = marks.slice(i + 1).find((x) => x > marks[i]) ?? answer.length
    out.push(answer.slice(marks[i], next))
  }
  return out
}

// ------------------------------------------------------------------ filler
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NOUNS = ['ledger', 'batch', 'cursor', 'account', 'posting', 'shard', 'window', 'entry', 'journal', 'offset', 'snapshot', 'retry', 'lease', 'peer', 'digest', 'frame', 'checkpoint', 'tenant', 'watermark', 'stream']
const VERBS = ['apply', 'merge', 'flush', 'rebuild', 'validate', 'encode', 'decode', 'collect', 'reconcile', 'compact', 'scan', 'route', 'publish', 'ack', 'seal', 'rotate']
const FILES = ['reconcile/mod.rs', 'reconcile/plan.rs', 'storage/pg.rs', 'storage/cache.rs', 'wire/frame.rs', 'wire/codec.rs', 'ingest/routes.rs', 'ingest/auth.rs', 'worker/pool.rs', 'worker/lease.rs', 'metrics/export.rs', 'config/env.rs']

function code(r, chars) {
  const pick = (a) => a[Math.floor(r() * a.length)]
  let s = ''
  while (s.length < chars) {
    const n = pick(NOUNS)
    const v = pick(VERBS)
    const m = pick(NOUNS)
    const id = Math.floor(r() * 9000) + 100
    s += `/// ${v[0].toUpperCase()}${v.slice(1)} one ${n} against its ${m}, keeping the order the upstream gave us.\npub async fn ${v}_${n}_${id}(ctx: &Ctx, ${n}: &${n[0].toUpperCase()}${n.slice(1)}) -> Result<${m[0].toUpperCase()}${m.slice(1)}Outcome, SyncError> {\n    let guard = ctx.${m}s.lock_for(${n}.id()).await?;\n    let mut out = Vec::with_capacity(${Math.floor(r() * 64) + 2});\n    for item in ${n}.items().filter(|i| i.seq() > guard.last_seq()) {\n        match ${v}_one(ctx, item).await {\n            Ok(done) => out.push(done),\n            Err(SyncError::Conflict(c)) if c.retryable() => ctx.metrics.conflict.inc(),\n            Err(e) => return Err(e.context("${n} ${id}")),\n        }\n    }\n    guard.commit(out.len() as u64).await?;\n    Ok(${m[0].toUpperCase()}${m.slice(1)}Outcome::from(out))\n}\n\n`
  }
  return s.slice(0, chars)
}

function prose(r, chars) {
  const pick = (a) => a[Math.floor(r() * a.length)]
  let s = ''
  while (s.length < chars) {
    s += `Looked at ${pick(VERBS)}_${pick(NOUNS)} again. The ${pick(NOUNS)} handling is close to what the Python did, except the ${pick(NOUNS)} now goes through the ${pick(NOUNS)} guard first, so a ${pick(NOUNS)} can't be ${pick(VERBS)}ed twice. I kept the old log lines. `
  }
  return s.slice(0, chars)
}

/** The plan: a list of turns (user text, tool calls, assistant text), the facts spliced in where they belong. */
function plan(targetTokens) {
  const r = rng(targetTokens)
  const pick = (a) => a[Math.floor(r() * a.length)]
  const turns = []
  const chars = targetTokens * 4
  let used = 0
  let n = 0
  while (used < chars) {
    n++
    const kind = r()
    const file = `crates/tidewater-core/src/${pick(FILES)}`
    if (kind < 0.6) {
      const size = 9000 + Math.floor(r() * 8000)
      turns.push({ user: `Next, look at ${file} and tell me if the ${pick(NOUNS)} part is right.`, tool: { name: 'read', args: { path: file } }, result: code(r, size), assistant: prose(r, 500) })
      used += size + 900
    } else if (kind < 0.85) {
      const size = 3000 + Math.floor(r() * 3000)
      turns.push({ user: `Run the ${pick(NOUNS)} tests.`, tool: { name: 'bash', args: { command: `cargo test -p tidewater-core ${pick(NOUNS)}` } }, result: testOutput(r, size), assistant: prose(r, 300) })
      used += size + 700
    } else {
      const size = 3000 + Math.floor(r() * 3000)
      turns.push({ user: `Explain how ${pick(VERBS)}_${pick(NOUNS)} should work after the rewrite.`, assistant: prose(r, size) })
      used += size + 100
    }
  }
  // The facts, each at its place.
  for (const f of [...FACTS].filter((x) => x.at < 1).sort((a, b) => b.at - a.at)) {
    const i = Math.max(1, Math.floor(f.at * turns.length))
    if (f.says === 'user') turns.splice(i, 0, { user: f.text, assistant: 'Understood, noted.' })
    else if (f.says === 'assistant') turns.splice(i, 0, { user: 'Status?', assistant: f.text })
    else
      turns.splice(i, 0, {
        user: 'Cat the deploy notes please.',
        tool: { name: 'bash', args: { command: 'cat deploy/NOTES.txt' } },
        result: `${prose(r, 2600)}\n${f.text}\n${prose(r, 2600)}`,
        assistant: 'Read them, nothing surprising for the code we are writing today.'
      })
  }
  // The last turn: what it was doing when the chat is compressed.
  const last = FACTS.find((f) => f.id === 'last')
  turns.push({ user: last.text, tool: { name: 'read', args: { path: 'crates/tidewater-worker/src/sender.rs' } }, result: code(r, 4000), assistant: 'Reading ship_batch first, then adding the backoff there.' })
  return turns
}

function testOutput(r, chars) {
  const pick = (a) => a[Math.floor(r() * a.length)]
  let s = 'running tests\n'
  while (s.length < chars) s += `test ${pick(NOUNS)}::tests::${pick(VERBS)}_${pick(NOUNS)}_${Math.floor(r() * 90)} ... ok\n`
  return `${s.slice(0, chars)}\ntest result: ok.`
}

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }

/** A Pi session file (format version 3: @earendil-works/pi-coding-agent 0.85.1 and 1.5.1 alike). Returns its approximate size in tokens. */
export function buildPiSession(file, targetTokens, cwd) {
  const lines = [{ type: 'session', version: 3, id: randomUUID(), timestamp: new Date().toISOString(), cwd }]
  let parent = null
  let id = 0
  let chars = 0
  const now = Date.now()
  const add = (message) => {
    const entry = { type: 'message', id: `e${String(++id).padStart(8, '0')}`, parentId: parent, timestamp: new Date(now - 3600_000 + id * 1000).toISOString(), message: { timestamp: now - 3600_000 + id * 1000, ...message } }
    parent = entry.id
    chars += JSON.stringify(message.content).length
    lines.push(entry)
  }
  const meta = { api: 'openai-completions', provider: 'helm-deepseek', model: 'DeepSeek-V4.1-Flash' }
  const usage = () => ({ ...ZERO, input: Math.ceil(chars / 4), output: 180, totalTokens: Math.ceil(chars / 4) + 180 })
  for (const t of plan(targetTokens)) {
    add({ role: 'user', content: [{ type: 'text', text: t.user }] })
    if (t.tool) {
      const callId = `call_${id}`
      add({ role: 'assistant', content: [{ type: 'toolCall', id: callId, name: t.tool.name, arguments: t.tool.args }], ...meta, usage: usage(), stopReason: 'toolUse' })
      add({ role: 'toolResult', toolCallId: callId, toolName: t.tool.name, content: [{ type: 'text', text: t.result }], isError: false })
    }
    if (t.assistant) add({ role: 'assistant', content: [{ type: 'text', text: t.assistant }], ...meta, usage: usage(), stopReason: 'stop' })
  }
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return Math.ceil(chars / 4)
}

/** A Claude Code transcript (2.1.319). `sessionId` = the file's name without .jsonl. */
export function buildClaudeSession(file, targetTokens, cwd, sessionId) {
  const lines = []
  let parent = null
  let chars = 0
  const now = Date.now()
  let n = 0
  const add = (type, message) => {
    const uuid = randomUUID()
    n++
    lines.push({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId, version: '2.1.319', gitBranch: '', type, message, uuid, timestamp: new Date(now - 3600_000 + n * 1000).toISOString() })
    parent = uuid
    chars += JSON.stringify(message.content).length
  }
  const usage = () => ({ input_tokens: Math.ceil(chars / 4), cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 180 })
  const assistant = (content, stop) => add('assistant', { id: `msg_fixture_${n}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: stop, stop_sequence: null, usage: usage() })
  for (const t of plan(targetTokens)) {
    add('user', { role: 'user', content: t.user })
    if (t.tool) {
      const callId = `toolu_fixture_${n}`
      assistant([{ type: 'tool_use', id: callId, name: t.tool.name === 'read' ? 'Read' : 'Bash', input: t.tool.name === 'read' ? { file_path: t.tool.args.path } : { command: t.tool.args.command } }], 'tool_use')
      add('user', { role: 'user', content: [{ tool_use_id: callId, type: 'tool_result', content: t.result }] })
    }
    if (t.assistant) assistant([{ type: 'text', text: t.assistant }], 'end_turn')
  }
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return Math.ceil(chars / 4)
}
