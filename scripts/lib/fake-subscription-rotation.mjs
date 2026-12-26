#!/usr/bin/env node
/** Two vendor CLIs for the account-rotation proof. Everything they read and write is a test fixture. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const codex = !!process.env.CODEX_HOME
const provider = codex ? 'chatgpt' : 'claude'
const home = process.env.CODEX_HOME ?? process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME, '.claude')
const authPath = join(home, 'fake-auth.json')
const log = (record) => appendFileSync(join(process.env.TMPDIR, 'rotation.jsonl'), JSON.stringify({ provider, ...record }) + '\n')
const out = (record) => process.stdout.write(JSON.stringify(record) + '\n')

if (args.includes('--version')) {
  console.log(codex ? 'codex-cli 0.173.0' : '2.1.319 (Claude Code)')
  process.exit(0)
}

if (args[0] === 'login' || (args[0] === 'auth' && args[1] === 'login')) {
  mkdirSync(home, { recursive: true })
  const email = `new-${basename(home).slice(0, 6)}@example.test`
  writeFileSync(authPath, JSON.stringify({ email, plan: 'pro' }))
  log({ action: 'login', email, home })
  process.exit(0)
}
if (args[0] === 'logout' || (args[0] === 'auth' && args[1] === 'logout')) {
  rmSync(authPath, { force: true })
  process.exit(0)
}
const auth = existsSync(authPath) ? JSON.parse(readFileSync(authPath, 'utf8')) : null

if (!codex && args[0] === 'auth') {
  out({ loggedIn: !!auth, authMethod: 'claude.ai', email: auth?.email, subscriptionType: auth?.plan, planTier: auth?.planTier })
  process.exit(0)
}

/** `<TMPDIR>/fake-slow-ms`: how late account/read answers (a file: Helm passes these programs little env). */
const slowMs = () => {
  const file = join(process.env.TMPDIR ?? '', 'fake-slow-ms')
  return existsSync(file) ? Number(readFileSync(file, 'utf8')) || 0 : 0
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
const append = (file, record) => {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify(record) + '\n')
}
const transcript = (file) => existsSync(file) ? readFileSync(file, 'utf8') : ''
const continued = (text) => text.startsWith('The previous model request stopped')
const reply = (text, prior) => {
  if (continued(text)) return prior.includes('remember the blue atlas') && prior.includes('rotate now')
    ? `Continued the blue atlas on ${auth.email}`
    : 'ERROR: the earlier conversation did not come over'
  return `Answered on ${auth.email}`
}
const limited = (text) => auth?.limit && text.includes('rotate now') && !continued(text)
const rates = (blocked = false) => {
  const resetsAt = auth?.resetAt ?? Math.floor(Date.now() / 1000) + 3600
  return {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: blocked ? 100 : auth?.fiveHour ?? 18, windowDurationMins: 300, resetsAt },
      secondary: { usedPercent: auth?.weekly ?? 21, windowDurationMins: 10080, resetsAt: resetsAt + 72_000 }
    },
    ordinaryUsageAllowed: !blocked && auth?.weekly !== 100
  }
}

if (codex) {
  let session
  let file
  let experimental = false
  const pathOf = (id) => join(home, 'sessions', '2026', '12', '06', `rollout-fake-${id}.jsonl`)
  const send = (method, params) => out({ method, params })
  for await (const line of input) {
    const { method, params = {}, id } = JSON.parse(line)
    if (id === undefined) continue
    const respond = (result) => out({ id, result })
    if (method === 'initialize') {
      experimental = params.capabilities?.experimentalApi === true
      respond({ userAgent: 'helm-fake-rotation' })
    }
    else if (method === 'account/read' && slowMs()) {
      // A slow first start (a program just updated, scanned by macOS): it answers late (e2e-accounts-instant.mjs).
      setTimeout(() => respond({ account: auth ? { type: 'chatgpt', email: auth.email, planType: auth.plan } : null }), slowMs())
    } else if (method === 'account/read') respond({ account: auth ? { type: 'chatgpt', email: auth.email, planType: auth.plan } : null })
    else if (method === 'model/list') respond({ data: (auth?.models ?? ['gpt-6.2-sol']).map((model) => ({ id: model, displayName: 'GPT-6.2 Sol' })) })
    else if (method === 'account/rateLimits/read') respond(rates())
    else if (method === 'thread/resume' && params.path && !experimental) {
      // Codex 0.173: `path` is experimental and refused unless initialize opted in.
      out({ id, error: { code: -32_600, message: 'thread/resume.path requires experimentalApi capability' } })
    } else if (method === 'thread/start' || method === 'thread/resume') {
      session = params.threadId ?? randomUUID()
      file = params.path ?? pathOf(session)
      if (method === 'thread/resume' && (!existsSync(file) || relative(home, pathOf(session)).startsWith('..'))) {
        out({ id, error: { code: -32_000, message: 'Rollout was not carried over.' } })
        continue
      }
      log({ action: method, email: auth?.email, session })
      respond({ thread: { id: session, path: file, turns: [] } })
    } else if (method === 'thread/unsubscribe') {
      respond({ status: params.threadId === session ? 'unsubscribed' : 'notSubscribed' })
    } else if (method === 'turn/start') {
      const turnId = randomUUID()
      const text = params.input[0].text
      const prior = transcript(file)
      log({ action: 'send', email: auth.email, session, text, apiKey: !!process.env.OPENAI_API_KEY })
      append(file, { type: 'event_msg', payload: { type: 'user_message', message: text } })
      respond({ turn: { id: turnId } })
      send('turn/started', { threadId: session, turn: { id: turnId } })
      if (text === 'Review the release notes') {
        await new Promise((resolve) => setTimeout(resolve, 15_000))
      }
      if (limited(text)) {
        const error = { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' }
        send('account/rateLimits/updated', rates(true))
        send('error', { threadId: session, turnId, error, willRetry: false })
        send('turn/completed', { threadId: session, turn: { id: turnId, status: 'failed', error } })
        continue
      }
      const answer = reply(text, prior)
      append(file, { type: 'response_item', payload: { role: 'assistant', text: answer } })
      send('item/completed', { threadId: session, turnId, item: { id: randomUUID(), type: 'agentMessage', text: answer } })
      send('turn/completed', { threadId: session, turn: { id: turnId, status: 'completed' } })
    } else respond({})
  }
} else {
  const resume = args.indexOf('--resume')
  const session = resume < 0 ? randomUUID() : args[resume + 1]
  const file = join(home, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`)
  for await (const line of input) {
    const req = JSON.parse(line)
    if (req.type === 'control_request' && req.request?.subtype === 'get_usage') {
      const reset = (auth.resetAt ?? Math.floor(Date.now() / 1000) + 3600) * 1000
      out({ type: 'control_response', response: {
        subtype: 'success', request_id: req.request_id, response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: auth.fiveHour === null ? null : { utilization: auth.fiveHour ?? 26, resets_at: new Date(reset).toISOString() },
            seven_day: { utilization: auth.weekly ?? 32, resets_at: new Date(reset + 72_000_000).toISOString() }
          }
        }
      } })
      continue
    }
    if (req.type !== 'user') continue
    const text = typeof req.message.content === 'string' ? req.message.content : req.message.content.map((c) => c.text ?? '').join('')
    const prior = transcript(file)
    log({ action: 'send', email: auth.email, session, text, resumed: resume >= 0, apiKey: !!process.env.ANTHROPIC_API_KEY })
    if (resume >= 0 && !prior) {
      const error = `No conversation found with session ID: ${session}`
      out({ type: 'result', is_error: true, subtype: 'error_during_execution', session_id: session, errors: [error], startup_failure_reason: 'resume_target_not_found' })
      process.exit(1)
    }
    out({ type: 'system', subtype: 'init', session_id: session, model: 'sonnet' })
    append(file, { type: 'user', message: req.message })
    const blocked = limited(text)
    const resetsAt = auth.resetAt ?? Math.floor(Date.now() / 1000) + 3600
    out({ type: 'rate_limit_event', rate_limit_info: {
      status: blocked ? 'rejected' : 'allowed', rateLimitType: 'five_hour', resetsAt,
      unifiedWindows: {
        five_hour: { utilization: blocked ? 1 : (auth.fiveHour ?? 26) / 100, resetsAt },
        seven_day: { utilization: (auth.weekly ?? 32) / 100, resetsAt: resetsAt + 72_000 },
        seven_day_fable: { utilization: 0.25, resetsAt: resetsAt + 72_000 }
      }
    } })
    if (blocked) {
      if (text.includes('lose the file')) rmSync(file)
      out({ type: 'result', is_error: true, subtype: 'success', result: "You've hit your limit", session_id: session })
      continue
    }
    const answer = reply(text, prior)
    const message = { id: randomUUID(), type: 'message', role: 'assistant', model: 'sonnet', content: [{ type: 'text', text: answer }] }
    append(file, { type: 'assistant', message })
    out({ type: 'assistant', uuid: randomUUID(), session_id: session, message })
    out({ type: 'result', is_error: false, subtype: 'success', result: answer, session_id: session })
  }
}
