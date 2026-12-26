#!/usr/bin/env node
/**
 * FakeCodex: a stand-in for OpenAI's `codex` program (0.167.2) for Helm's tests.
 * No network, no real account, no money. Point Helm at it with HELM_CODEX_PATH.
 *
 * - `codex --version`          -> "codex-cli 0.167.2"
 * - `codex login`              -> prints a sign-in link like the real one, then "signs in"
 *                                 (writes <CODEX_HOME>/fake-auth.json). HELM_FAKE_CODEX_LOGIN=fail -> exit 1.
 * - `codex logout`             -> removes it.
 * - `codex app-server`         -> JSON-RPC on stdio, the v2 shapes of `codex app-server generate-ts`:
 *     initialize, account/read, model/list, thread/start|resume|fork, turn/start, turn/steer,
 *     turn/interrupt, thread/compact/start. A turn replays a recorded event stream picked by
 *     the prompt's words:
 *       "tool"      -> a command (item/started + item/completed commandExecution), a file change,
 *                      a plan update, then the answer
 *       "ask"       -> an approval request for a command (item/commandExecution/requestApproval);
 *                      the command runs only when Helm answers "accept"
 *       "limit"     -> error + turn/completed failed ("usage limit")
 *       "slow"      -> streams slowly (Stop / steer tests)
 *       "picture"   -> imageGeneration with a saved png (Helm must show it)
 *       "sketch"    -> imageGeneration with inline base64 and no path
 *       "which apps are open" / "write in textedit"
 *                   -> calls the `computer` tool of the thread's helm-computer MCP server
 *                      (`config.mcp_servers`, started like the real Codex 0.173 does: its command,
 *                      args and env) and shows it as an mcpToolCall item; without that server it
 *                      says it has no such tool. Like the real one: approval mode "prompt" under
 *                      approval policy "never" fails the call ("requires approval, which is disabled");
 *                      "prompt" under another policy asks the client (mcpServer/elicitation/request).
 *       otherwise   -> a short streamed answer
 * thread/resume of an id it never made (not `thr_...`, or `gone...`) fails like the real one.
 * Every request is logged to HELM_FAKE_CODEX_LOG (one JSON line each) when set.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { callMcpTool } from './fake-mcp-client.mjs'

const args = process.argv.slice(2)
const home = process.env.CODEX_HOME || join(process.env.HOME || homedir(), '.codex')
const authFile = join(home, 'fake-auth.json')
const log = (obj) => {
  if (process.env.HELM_FAKE_CODEX_LOG) appendFileSync(process.env.HELM_FAKE_CODEX_LOG, JSON.stringify({ at: Date.now(), ...obj }) + '\n')
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.167.2\n')
  process.exit(0)
}

if (args[0] === 'login') {
  log({ cmd: 'login', args: args.slice(1) })
  if (args[1] === 'status') {
    if (existsSync(authFile)) {
      process.stderr.write('Logged in using ChatGPT\n')
      process.exit(0)
    }
    process.stderr.write('Not logged in\n')
    process.exit(1)
  }
  process.stderr.write('Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n')
  process.stderr.write('https://auth.openai.com/oauth/authorize?response_type=code&client_id=fake-helm-test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=fake\n')
  await sleep(Number(process.env.HELM_FAKE_CODEX_LOGIN_MS ?? 600))
  if (process.env.HELM_FAKE_CODEX_LOGIN === 'fail') {
    process.stderr.write('Error logging in: the sign-in was cancelled in the browser\n')
    process.exit(1)
  }
  mkdirSync(home, { recursive: true })
  writeFileSync(authFile, JSON.stringify({ email: process.env.HELM_FAKE_CODEX_EMAIL || 'amy@example.com', plan: 'plus' }))
  process.stderr.write('Successfully logged in\n')
  process.exit(0)
}

if (args[0] === 'logout') {
  log({ cmd: 'logout' })
  rmSync(authFile, { force: true })
  process.stdout.write('Successfully logged out\n')
  process.exit(0)
}

if (args[0] !== 'app-server') {
  process.stderr.write(`fake codex: unsupported ${args.join(' ')}\n`)
  process.exit(2)
}

// ------------------------------------------------------------------ app-server

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')
const notify = (method, params) => send({ method, params })
let nextServerId = 1000
const waiting = new Map()
const askClient = (method, params) =>
  new Promise((resolve) => {
    const id = nextServerId++
    waiting.set(id, resolve)
    send({ id, method, params })
  })

// model/list as Codex 0.173.0 (in the ChatGPT app) gives it, in its order: the default
// first, models it calls "Previous generation" / "Legacy" further down. serviceTiers = the Fast
// switch; gpt-5.5 (no longer in Codex's list) stays as a model with no Fast speed.
const FAST_2X = { id: 'priority', name: 'Fast', description: '2x speed, increased usage' }
const FAST_15X = { id: 'priority', name: 'Fast', description: '1.5x speed' }
const MODELS = [
  { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], serviceTiers: [FAST_2X] },
  { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', description: 'Our most capable model for complex coding and professional work.', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [], serviceTiers: [FAST_2X] },
  { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', description: 'Efficient model that excels at visual understanding and computer use.', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [], serviceTiers: [FAST_15X] },
  { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: 'Previous generation model for coding and everyday work.', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], serviceTiers: [FAST_2X] },
  { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [], serviceTiers: [FAST_15X] },
  { id: 'gpt-5.5', model: 'gpt-5.5', displayName: 'GPT-5.5', description: 'Legacy coding model.', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [] }
]

const threads = new Map()
// initialize asked for the experimental API (thread/resume `path` needs it).
let experimental = false
let active = null // { threadId, turnId, interrupted, steered: [] }
const contextFixture = process.env.HELM_FAKE_CODEX_CONTEXT === '1'
const longContextPrompt = 'give me a long reply'
const longContextReply = 'Here is a detailed answer with room for examples. '.repeat(420).trim()
const contextFile = (id) => join(home, `context-${encodeURIComponent(id)}.json`)

function account() {
  if (!existsSync(authFile)) return { account: null, requiresOpenaiAuth: true }
  const a = JSON.parse(readFileSync(authFile, 'utf8'))
  return { account: { type: 'chatgpt', email: a.email, planType: a.plan ?? 'plus', workspaceName: null }, requiresOpenaiAuth: true }
}

function openThread(id, params) {
  // Helm parks talk-only chats between turns. Real Codex reloads the same thread on resume.
  const turns = contextFixture && existsSync(contextFile(id)) ? JSON.parse(readFileSync(contextFile(id), 'utf8')) : []
  const t = { id, cwd: params.cwd, model: params.model ?? 'gpt-6.2-sol', turns, config: params.config ?? {}, approvalPolicy: params.approvalPolicy ?? 'on-request' }
  threads.set(id, t)
  return { thread: { id, sessionId: id, preview: '', ephemeral: !!params.ephemeral, modelProvider: 'openai', model: t.model, turns: [] }, model: t.model, modelProvider: 'openai', cwd: params.cwd ?? process.cwd(), approvalPolicy: params.approvalPolicy ?? 'on-request', sandbox: { type: 'readOnly', networkAccess: false } }
}

const item = (threadId, turnId, it, phase = 'completed') =>
  notify(phase === 'started' ? 'item/started' : 'item/completed', { item: it, threadId, turnId, ...(phase === 'started' ? { startedAtMs: Date.now() } : { completedAtMs: Date.now() }) })

async function stream(threadId, turnId, text, gap) {
  const id = `msg_${randomUUID().slice(0, 8)}`
  item(threadId, turnId, { type: 'agentMessage', id, text: '', phase: null, memoryCitation: null, delivery: null, questions: null }, 'started')
  const words = text.split(/(?<= )/)
  for (const w of words) {
    if (active?.interrupted) return
    notify('item/agentMessage/delta', { threadId, turnId, itemId: id, delta: w })
    await sleep(gap)
  }
  item(threadId, turnId, { type: 'agentMessage', id, text, phase: null, memoryCitation: null, delivery: null, questions: null })
}

function usage(threadId, turnId, words) {
  const history = threads.get(threadId)?.turns
  if (contextFixture && history) {
    const long = words === longContextPrompt
    // The full prompt contains a fixed Codex/tools prefix, the tiny exchanges, and any long answer.
    // One exchange uses more private reasoning even though its visible reply is still short.
    const inputTokens = history.reduce((size, turn) => size + turn.outputTokens - turn.reasoningOutputTokens + 8, 27_500)
    const reasoningOutputTokens = history.length === 4 ? 10_800 : 50
    const outputTokens = reasoningOutputTokens + (long ? 4_200 : 9)
    const last = {
      inputTokens, cachedInputTokens: history.length ? 26_624 : 0, cacheWriteInputTokens: 0,
      outputTokens, reasoningOutputTokens, totalTokens: inputTokens + outputTokens
    }
    history.push(last)
    writeFileSync(contextFile(threadId), JSON.stringify(history))
    const total = Object.fromEntries(Object.keys(last).map((key) => [key, history.reduce((sum, turn) => sum + turn[key], 0)]))
    const tokenUsage = { total, last, modelContextWindow: 272_000 }
    log({ contextUsage: tokenUsage, threadId, turnId })
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage })
    return
  }
  const last = { totalTokens: 1530, inputTokens: 1200, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 330, reasoningOutputTokens: 40 }
  notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: last, last, modelContextWindow: 400000 } })
}

async function runTurn(threadId, params) {
  const turnId = `turn_${randomUUID().slice(0, 8)}`
  // Helm's own notes in front (the earlier chat after a switch of AI) never pick the script: the user's words do.
  const input = (params.input ?? []).filter((i) => i.type === 'text').map((i) => i.text).join('\n').replace(/^(\(Note from Tinihero:[\s\S]*?\)\n\n)+/, '')
  const words = input.toLowerCase()
  active = { threadId, turnId, interrupted: false }
  const turn = (status, error = null) => ({ id: turnId, rootTurnId: null, items: [], itemsView: 'none', status, error, startedAt: null, completedAt: null, durationMs: null })
  setTimeout(async () => {
    notify('turn/started', { threadId, turn: turn('inProgress') })
    const gap = words.includes('slow') ? 250 : 15
    try {
      const recording = join(process.env.TMPDIR || '', 'fake-recorded-reply')
      if (process.env.TMPDIR && existsSync(recording)) {
        const { recorded, replayCodex } = await import('./recorded-reply.mjs')
        await replayCodex({ item, notify, threadId, turnId, ...recorded(recording), cwd: params.cwd ?? process.cwd() })
      } else if (words.includes('limit')) {
        await sleep(30)
        const error = { message: "You've hit your usage limit. Upgrade to Pro or try again later.", codexErrorInfo: 'usageLimitExceeded', additionalDetails: null, misalignment: null }
        notify('error', { error, willRetry: false, threadId, turnId })
        notify('turn/completed', { threadId, turn: turn('failed', error) })
        active = null
        return
      }
      if (words.includes('late subagent edit')) {
        const child = 'agent-1'
        const spawn = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'Create a note' }
        item(threadId, turnId, { ...spawn, status: 'inProgress', receiverThreadIds: [] }, 'started')
        item(threadId, turnId, { ...spawn, status: 'completed', receiverThreadIds: [child] })
        if (words.includes('follow-up')) {
          notify('turn/started', { threadId: child, turn: { id: 'first', status: 'inProgress' } })
          item(child, 'first', { type: 'agentMessage', id: 'old', text: 'Ready' })
          notify('turn/completed', { threadId: child, turn: { id: 'first', status: 'completed' } })
          const follow = { id: 'next', type: 'collabAgentToolCall', tool: 'sendInput', receiverThreadIds: [child] }
          item(threadId, turnId, { ...follow, status: 'inProgress' }, 'started')
          item(threadId, turnId, { ...follow, status: 'completed', agentsStates: { [child]: { status: 'completed', message: 'Ready' } } })
        }
        notify('turn/completed', { threadId, turn: turn('completed') })
        notify('turn/started', { threadId: child, turn: { id: 'work', status: 'inProgress' } })
        await sleep(30)
        const edit = { id: 'patch', type: 'fileChange', changes: [{ path: 'notes.md', kind: { type: 'add' }, diff: '+Hi' }] }
        item(child, 'work', edit, 'started')
        const answer = await askClient('item/fileChange/requestApproval', { threadId: child, turnId: 'work', itemId: edit.id })
        log({ approvalAnswer: answer })
        const ok = answer?.decision === 'accept'
        item(child, 'work', { ...edit, status: ok ? 'completed' : 'declined' })
        item(child, 'work', { type: 'agentMessage', id: 'answer', text: ok ? 'Created notes.md' : 'Declined' })
        notify('turn/completed', { threadId: child, turn: { id: 'work', status: 'completed' } })
        active = null
        return
      }
      if (words.includes('tool')) {
        await stream(threadId, turnId, 'Now checking what is in the folder. ', gap)
        notify('turn/plan/updated', { threadId, turnId, explanation: null, plan: [ { step: 'List the files', status: 'completed' }, { step: 'Write notes.md', status: 'inProgress' } ] })
        const cmd = { type: 'commandExecution', id: 'call_ls_1', pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'ls -la'", cwd: params.cwd ?? process.cwd(), processId: null, source: 'agent', status: 'inProgress', commandActions: [{ type: 'listFiles', command: 'ls -la', path: null }], aggregatedOutput: null, exitCode: null, durationMs: null }
        item(threadId, turnId, cmd, 'started')
        await sleep(gap * 4)
        item(threadId, turnId, { ...cmd, status: 'completed', aggregatedOutput: 'total 8\nREADME.md\n', exitCode: 0, durationMs: 12 })
        const fc = { type: 'fileChange', id: 'call_patch_1', changes: [{ path: 'notes.md', kind: { type: 'add' }, diff: '+Hello from ChatGPT\n' }], status: 'inProgress' }
        item(threadId, turnId, fc, 'started')
        if (words.includes('file approval')) {
          const answer = await askClient('item/fileChange/requestApproval', { threadId, turnId, itemId: fc.id })
          log({ approvalAnswer: answer })
        }
        await sleep(gap * 2)
        item(threadId, turnId, { ...fc, status: 'completed' })
        notify('turn/plan/updated', { threadId, turnId, explanation: null, plan: [ { step: 'List the files', status: 'completed' }, { step: 'Write notes.md', status: 'completed' } ] })
        await stream(threadId, turnId, 'Done: the folder has a README, and I wrote notes.md.', gap)
      } else if (words.includes('ask')) {
        const cmd = { type: 'commandExecution', id: 'call_rm_1', pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'npm install left-pad'", cwd: params.cwd ?? process.cwd(), processId: null, source: 'agent', status: 'inProgress', commandActions: [{ type: 'unknown', command: 'npm install left-pad' }], aggregatedOutput: null, exitCode: null, durationMs: null }
        item(threadId, turnId, cmd, 'started')
        const answer = await askClient('item/commandExecution/requestApproval', { kind: 'command', threadId, turnId, itemId: 'call_rm_1', startedAtMs: Date.now(), environmentId: null, command: "/bin/zsh -lc 'npm install left-pad'", cwd: params.cwd ?? process.cwd(), reason: null })
        log({ approvalAnswer: answer })
        const ok = answer?.decision === 'accept' || answer?.decision === 'acceptForSession'
        notify('serverRequest/resolved', { threadId })
        item(threadId, turnId, { ...cmd, status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? 'added 1 package\n' : null, exitCode: ok ? 0 : null })
        await stream(threadId, turnId, ok ? 'Installed left-pad.' : 'Okay, I did not install it.', gap)
      } else if (words.includes('zz-test recall')) {
        const server = threads.get(threadId)?.config?.mcp_servers?.['helm-chats']
        const result = await callMcpTool(server, 'search_chats', { query: 'orchard launch' })
        if (result.isError) throw new Error(result.content[0].text)
        const [hit] = JSON.parse(result.content[0].text)
        const around = await callMcpTool(server, 'read_chat_passage', { id: hit.id })
        const answer = JSON.parse(around.content[0].text).messages.find(m => m.speaker === 'assistant')
        await stream(threadId, turnId, answer.text + ' [[chat:' + hit.id + ']]', gap)
      } else if (words.includes('which apps are open') || words.includes('write in textedit')) {
        const server = threads.get(threadId)?.config?.mcp_servers?.['helm-computer']
        if (!server) {
          await stream(threadId, turnId, 'I do not have a computer tool in this chat.', gap)
        } else {
          const args = words.includes('textedit')
            ? { action: 'act', app: 'TextEdit', actions: [{ do: 'open_app', app: 'TextEdit' }, { do: 'type', text: 'Hello from ChatGPT' }] }
            : { action: 'apps' }
          await stream(threadId, turnId, 'Let me use the computer. ', gap)
          const call = { type: 'mcpToolCall', id: `call_mcp_${randomUUID().slice(0, 6)}`, server: 'helm-computer', environmentId: null, tool: 'computer', status: 'inProgress', arguments: args, appContext: null, result: null, error: null, durationMs: null }
          item(threadId, turnId, call, 'started')
          const policy = params.approvalPolicy ?? threads.get(threadId)?.approvalPolicy
          const mode = server.default_tools_approval_mode ?? 'auto'
          let allowed = true
          if (mode === 'prompt' && policy === 'never') allowed = false
          else if (mode === 'prompt') {
            const r = await askClient('mcpServer/elicitation/request', { threadId, turnId, serverName: 'helm-computer', environmentId: null, mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call' }, message: 'Allow the computer tool?', requestedSchema: { type: 'object', properties: {} } })
            log({ elicitationAnswer: r })
            allowed = r?.action === 'accept'
          }
          log({ mcpCall: { server: 'helm-computer', args, allowed, command: server.command, envKeys: Object.keys(server.env ?? {}).sort() } })
          if (!allowed) {
            item(threadId, turnId, { ...call, status: 'failed', error: { message: 'MCP tool call requires approval, which is disabled' } })
            await stream(threadId, turnId, 'The computer call needed an approval that is disabled.', gap)
          } else {
            const result = await callMcpTool(server, 'computer', args)
            log({ mcpResult: result })
            item(threadId, turnId, { ...call, status: result.isError ? 'failed' : 'completed', result: { content: result.content, structuredContent: null, _meta: null }, error: result.isError ? { message: (result.content ?? []).map((c) => c.text ?? '').join(' ') } : null, durationMs: 40 })
            const text = (result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
            await stream(threadId, turnId, result.isError ? `The computer said: ${text.split('\n')[0]}` : `Done. ${text.split('\n').slice(1).join(' ') || text}`, gap)
          }
        }
      } else if (words.includes('picture') || words.includes('sketch')) {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
        const saved = words.includes('picture')
        let savedPath
        if (saved) {
          const folder = join(process.cwd(), 'generated_images')
          mkdirSync(folder, { recursive: true })
          savedPath = join(folder, 'whale.png')
          writeFileSync(savedPath, png)
        }
        const img = { type: 'imageGeneration', id: 'call_img_1', status: 'in_progress', revisedPrompt: 'a blue whale', failure: null, result: '', ...(savedPath ? { savedPath } : {}) }
        item(threadId, turnId, img, 'started')
        await sleep(gap * 2)
        item(threadId, turnId, { ...img, status: 'completed', result: png.toString('base64'), ...(savedPath ? { savedPath } : {}) })
        await stream(threadId, turnId, 'Here is the picture.', gap)
      } else if (contextFixture && words === longContextPrompt) {
        item(threadId, turnId, { type: 'agentMessage', id: 'long-context-reply', text: longContextReply })
      } else {
        notify('item/completed', { threadId, turnId, item: { type: 'reasoning', id: 'rs_1', summary: ['Thinking'], content: [] }, completedAtMs: Date.now() })
        const reply = words.includes('slow') ? 'This is a slow answer that keeps going for a while so you can stop it or steer it while it runs.' : `Hello from ChatGPT. You said: ${input.trim().slice(0, 60)}`
        await stream(threadId, turnId, reply, gap)
      }
      usage(threadId, turnId, words)
      notify('turn/completed', { threadId, turn: turn(active?.interrupted ? 'interrupted' : 'completed') })
    } finally {
      active = null
    }
  }, 5)
  return { turn: turn('inProgress') }
}

async function handle(msg) {
  const { id, method, params = {} } = msg
  log({ method, params })
  const reply = (result) => send({ id, result })
  const fail = (message, code = -32600) => send({ id, error: { code, message } })
  switch (method) {
    case 'initialize':
      experimental = params.capabilities?.experimentalApi === true
      return reply({ userAgent: 'helm/0.167.2 (fake)', codexHome: home, platformFamily: 'unix', platformOs: 'macos' })
    case 'account/read':
      return reply(account())
    case 'model/list':
      return reply({ data: MODELS, nextCursor: null })
    case 'thread/start':
      return reply(openThread(`thr_${randomUUID()}`, params))
    case 'thread/resume':
      // Codex 0.173: `path` is experimental and refused unless initialize opted in.
      if (params.path && !experimental) return fail('thread/resume.path requires experimentalApi capability')
      // Like the real one: an id it never made (another AI's conversation code, a deleted thread) is not found.
      if (!threads.has(params.threadId) && (params.threadId?.startsWith('gone') || !String(params.threadId).startsWith('thr_'))) return fail(`no rollout found for thread id ${params.threadId}`)
      return reply(openThread(params.threadId, params))
    case 'thread/fork':
      return reply(openThread(`thr_${randomUUID()}`, params))
    case 'thread/unsubscribe':
      return reply({ status: threads.delete(params.threadId) ? 'unsubscribed' : 'notLoaded' })
    case 'turn/start':
      if (!existsSync(authFile)) return fail('401 Unauthorized: not logged in')
      return reply(await runTurn(params.threadId, params))
    case 'turn/steer':
      if (!active || active.turnId !== params.expectedTurnId) return fail('no active turn')
      return reply({ turnId: active.turnId })
    case 'turn/interrupt':
      if (active) active.interrupted = true
      return reply({})
    case 'thread/compact/start': {
      reply({})
      const turnId = `turn_${randomUUID().slice(0, 8)}`
      const t = { id: turnId, rootTurnId: null, items: [], itemsView: 'none', error: null, startedAt: null, completedAt: null, durationMs: null }
      setTimeout(() => {
        notify('turn/started', { threadId: params.threadId, turn: { ...t, status: 'inProgress' } })
        notify('item/completed', { threadId: params.threadId, turnId, item: { type: 'contextCompaction', id: 'cc_1' }, completedAtMs: Date.now() })
        notify('thread/compacted', { threadId: params.threadId, turnId })
        notify('thread/tokenUsage/updated', { threadId: params.threadId, turnId, tokenUsage: { last: { inputTokens: 3000 }, modelContextWindow: 200_000 } })
        notify('turn/completed', { threadId: params.threadId, turn: { ...t, status: 'completed' } })
      }, 20)
      return
    }
    default:
      if (id !== undefined) return fail(`fake codex: ${method} not supported`, -32601)
  }
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.method === undefined && msg.id !== undefined && waiting.has(msg.id)) {
      const r = waiting.get(msg.id)
      waiting.delete(msg.id)
      r(msg.result ?? null)
      continue
    }
    if (msg.method === 'initialized') continue
    void handle(msg)
  }
})
process.stdin.on('end', () => process.exit(0))
