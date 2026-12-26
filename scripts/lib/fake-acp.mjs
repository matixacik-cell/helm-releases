/**
 * FakeACP: a stand-in for an ACP coding program (Google's Antigravity CLI `agy`, GitHub's
 * Copilot CLI or Moonshot's Kimi Code CLI) for Helm's tests. No network, no real account, no money. Used through the two
 * tiny entry files fake-agy.mjs / fake-copilot.mjs / fake-kimi.mjs (HELM_GEMINI_PATH / HELM_COPILOT_PATH / HELM_KIMI_PATH).
 *
 * Messages are the Agent Client Protocol shapes (initialize, authenticate,
 * session/new|load|prompt|set_model|set_config_option|set_mode|cancel|close, logout;
 * session/update with agent_message_chunk, tool_call, tool_call_update, plan, usage_update;
 * session/request_permission). The Antigravity side copies what agy 1.5.23 really answered
 * (`agy acp`, its initialize result word for word, -32000 "Authentication required" before a
 * sign-in, modes default/accept-edits/plan/auto). Its signed-in session/new could not be
 * recorded without a real Google login, so its shape follows agy's docs: the model is a
 * session config option ("Model" + "Thinking level" pickers). A prompt replays a recorded
 * stream picked by its words:
 *   "tool" -> a command + an edited file + a plan, then the answer
 *   "ask"  -> a permission request for a command (runs only on an allow option)
 *   "limit"-> a JSON-RPC error with the program's quota words
 *   "slow" -> a slow answer (Stop tests)
 *   "which apps are open" / "write in textedit" -> calls `computer` on the session's helm-computer
 *            MCP server (from session/new|load `mcpServers`, started with its command, args, env).
 *            Both ask permission first, title = the tool (agy: "helm-computer / computer"),
 *            rawInput = the arguments. The agy side drops ELECTRON_RUN_AS_NODE from the server's
 *            env (the strictest case, as Gemini CLI did; Helm's wrappers set it themselves).
 *   Antigravity knobs: HELM_FAKE_ACP_LOGIN=fail|quota|legacy (the sign-in's error),
 *   HELM_FAKE_ACP_SESSION=suspended (a signed-in account Google blocked).
 *   else   -> a short answer
 * The Kimi side follows its public source (2.11.0): `kimi login` prints its lines to stderr, the session lists the
 * membership's models (`kimi-code/...`) beside one on another maker's API key, which is the default (the trap), and
 *   "review" -> its finished plan as a permission request, "choose" -> a question with choices as one.
 * HELM_FAKE_ACP_SESSION=key-only: signed in with that other key alone.
 * `<program> login` (Copilot, Kimi) signs in after printing a GitHub link. Every message is logged to
 * HELM_FAKE_ACP_LOG when set.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { callMcpTool, mcpText } from './fake-mcp-client.mjs'

export async function runFakeAcp(vendor) {
  const args = process.argv.slice(2)
  const home = process.env.HOME || homedir()
  // agy has no config-folder env of its own (it lives in HOME); HELM_FAKE_ACP_HOME stands in for HOME in tests.
  const who = { gemini: 'Gemini', copilot: 'Copilot', kimi: 'Kimi' }[vendor]
  const stateDir = vendor === 'kimi' ? process.env.KIMI_CODE_HOME || join(home, '.kimi-code') : vendor === 'gemini' ? join(process.env.HELM_FAKE_ACP_HOME || home, '.gemini', 'antigravity-cli') : process.env.COPILOT_HOME || join(home, '.copilot')
  const authFile = join(stateDir, 'fake-auth.json')
  const log = (obj) => {
    if (process.env.HELM_FAKE_ACP_LOG) appendFileSync(process.env.HELM_FAKE_ACP_LOG, JSON.stringify({ at: Date.now(), vendor, ...obj }) + '\n')
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const signIn = () => {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(authFile, '{}')
    if (vendor === 'gemini') {
      const email = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ? `google-${basename(home).slice(0, 6)}@example.test` : undefined
      writeFileSync(authFile, JSON.stringify({ tier: 'Google AI Pro · Trial', email }))
      if (email) writeFileSync(join(stateDir, 'antigravity-oauth-token'), 'fake-profile-marker', { mode: 0o600 })
    } else if (vendor === 'copilot') writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ last_logged_in_user: { host: 'https://github.com', login: 'amy-codes' } }))
  }

  if (vendor === 'gemini' && args[0] === 'usage' && args[1] === '--json') {
    if (!existsSync(authFile)) process.exit(1)
    const reset_time = new Date(Date.now() + 3_600_000).toISOString()
    console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
      { name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.75, reset_time }, { window: 'weekly', remaining_fraction: 0.62, reset_time }] }
    ] } } }))
    process.exit(0)
  }

  if (args[0] === 'login') {
    log({ cmd: 'login', args })
    if (vendor === 'kimi') {
      process.stderr.write('Opening browser for Kimi device login: https://www.kimi.com/code/authorize_device?user_code=FAKE-7788\n')
      await sleep(20)
      process.stderr.write('If the browser did not open, paste the URL above and enter code: FAKE-7788\nCode expires in 900s.\nWaiting for authorization to complete…\n')
      await sleep(Number(process.env.HELM_FAKE_ACP_LOGIN_MS ?? 400))
      if (process.env.HELM_FAKE_ACP_LOGIN === 'fail') {
        process.stderr.write('Login failed: the code expired\n')
        process.exit(1)
      }
      signIn()
      process.exit(0)
    }
    process.stdout.write('Opening https://github.com/login/oauth/authorize?client_id=fake-helm-test in your browser…\n')
    await sleep(Number(process.env.HELM_FAKE_ACP_LOGIN_MS ?? 400))
    signIn()
    process.stdout.write('Signed in successfully as amy-codes.\n')
    process.exit(0)
  }
  if (vendor !== 'copilot' ? args[0] !== 'acp' : !args.includes('--acp')) {
    process.stderr.write(`fake ${vendor}: unsupported ${args.join(' ')}\n`)
    process.exit(2)
  }

  const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
  const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
  let nextId = 5000
  const waiting = new Map()
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++
      waiting.set(id, resolve)
      send({ id, method, params })
    })
  const MODELS =
    vendor === 'kimi'
      ? [
          { modelId: 'openai/gpt-6', name: 'GPT-6 on an API key' },
          ...(process.env.HELM_FAKE_ACP_SESSION === 'key-only' ? [] : [{ modelId: 'kimi-code/k3.1-pro', name: 'K3.1 Pro' }, { modelId: 'kimi-code/k3.2-flash', name: 'K3.2 Flash' }])
        ]
      : vendor === 'gemini'
      ? [
          // The Model picker agy offers (its changelog's Gemini 4 models); "Auto" never reaches Helm's menu.
          { modelId: 'auto', name: 'Auto', description: 'Let Antigravity decide' },
          { modelId: 'gemini-4-carbon', name: 'Gemini 4 Carbon', description: 'Smartest' },
          { modelId: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Strong everyday model' },
          { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Fast' }
        ]
      : [
          { modelId: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: 'OpenAI, smartest' },
          { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', description: 'Anthropic, fast' }
        ]
  const MODES =
    vendor === 'kimi'
      ? ['default', 'plan', 'auto', 'yolo'].map((id) => ({ id, name: id }))
      : vendor === 'gemini'
      ? [{ id: 'default', name: 'Default' }, { id: 'accept-edits', name: 'Accept edits' }, { id: 'plan', name: 'Plan' }, { id: 'auto', name: 'Auto' }]
      : (process.env.HELM_FAKE_ACP_MODES ?? '').split(',').filter(Boolean).map(id => ({ id, name: id }))
  /**
   * What a session answers about its model. agy = its real signed-in answer (recorded
   * 2026-12-03, a Google AI Pro trial): `models` repeats each model per thinking level, the
   * "Model" config option lists base models, plus "Thinking Level" and "Mode" options.
   * Copilot = the classic `models`.
   */
  const LEVELS = vendor === 'kimi' ? ['low', 'high', 'max'] : ['low', 'medium', 'high', 'xhigh']
  const FIRST = MODELS[{ gemini: 2, copilot: 1, kimi: 0 }[vendor]].modelId
  const modelState = (current, level = 'high', mode = 'default') =>
    vendor === 'kimi'
      ? {
          configOptions: [
            { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current, options: MODELS.map((m) => ({ value: m.modelId, name: m.name })) },
            ...(current.startsWith('kimi-code/') ? [{ id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: level, options: LEVELS.map((v) => ({ value: v, name: `Thinking ${v}` })) }] : []),
            { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: MODES.map((m) => ({ value: m.id, name: m.name })) }
          ]
        }
      : vendor === 'gemini'
      ? {
          models: {
            availableModels: MODELS.filter((m) => m.modelId !== 'auto').flatMap((m) => LEVELS.map((l) => ({ modelId: `${m.modelId}-${l}`, name: `${m.name} (${l === 'xhigh' ? 'XHigh' : l[0].toUpperCase() + l.slice(1)})` }))),
            currentModelId: `${current}-${level}`
          },
          configOptions: [
            { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current, options: MODELS.map((m) => ({ value: m.modelId, name: m.name, ...(m.modelId === 'auto' ? { description: m.description } : {}) })) },
            { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: level, options: LEVELS.map((v) => ({ value: v, name: v === 'xhigh' ? 'Extra' : v[0].toUpperCase() + v.slice(1) })) },
            { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: MODES.map((m) => ({ value: m.id, name: m.name })) }
          ]
        }
      : { models: { availableModels: MODELS, currentModelId: current } }
  const account = () => {
    try {
      return JSON.parse(readFileSync(authFile, 'utf8'))
    } catch {
      return {}
    }
  }
  const sessions = new Map()
  const authed = () => existsSync(authFile)

  async function prompt(id, p) {
    const sid = p.sessionId
    const s = sessions.get(sid)
    if (!s) return send({ id, error: { code: -32602, message: `Session not found: ${sid}` } })
    // Helm's own notes in front (the earlier chat after a switch of AI) never pick the script: the user's words do.
    const text = (p.prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').replace(/^(<helm-instructions>[\s\S]*<\/helm-instructions>\s*)?(\(Note from Tinihero:[\s\S]*?\)\n\n)+/, '$1')
    const words = text.toLowerCase().replace(/<helm-instructions>[\s\S]*<\/helm-instructions>/, '')
    s.cancelled = false
    const say = async (t, gap = 10) => {
      for (const w of t.split(/(?<= )/)) {
        if (s.cancelled) return
        update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: w } })
        await sleep(gap)
      }
    }
    if (words.includes('which apps are open') || words.includes('write in textedit')) {
      const server = s.mcpServers?.find((x) => x.name === 'helm-computer')
      if (!server) {
        await say('I do not have a computer tool in this chat.')
      } else {
        const args = words.includes('textedit')
          ? { action: 'act', app: 'TextEdit', actions: [{ do: 'open_app', app: 'TextEdit' }, { do: 'type', text: `Hello from ${who}` }] }
          : { action: 'apps' }
        const env = {}
        for (const { name, value } of server.env ?? []) if (!(vendor === 'gemini' && name === 'ELECTRON_RUN_AS_NODE')) env[name] = value
        const tcId = `tc-c${Math.floor(Math.random() * 1e6)}`
        // agy names an MCP step after its server and tool; Copilot gives the bare tool name.
        const call =
          vendor === 'gemini'
            ? { toolCallId: tcId, title: 'helm-computer / computer', kind: 'other', rawInput: args }
            : { toolCallId: tcId, title: 'computer', kind: 'other', rawInput: args }
        await say('Let me use the computer. ')
        update(sid, { sessionUpdate: 'tool_call', ...call, status: 'pending', content: [] })
        let allowed = true
        {
          const r = await ask('session/request_permission', {
            sessionId: sid,
            toolCall: { ...call, status: 'pending' },
            options: [
              { optionId: 'proceed_always_server', name: 'Always allow this server', kind: 'allow_always' },
              { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
              { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }
            ]
          })
          log({ permissionAnswer: r, computer: true })
          allowed = r?.outcome?.outcome === 'selected' && String(r.outcome.optionId).startsWith('proceed')
        }
        log({ mcpCall: { server: 'helm-computer', args, allowed, command: server.command, envKeys: Object.keys(env).sort() } })
        if (!allowed) {
          update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tcId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Tool "computer" was canceled by the user.' } }] })
          await say('Okay, I did not use the computer.')
        } else {
          update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tcId, status: 'in_progress' })
          const result = await callMcpTool({ command: server.command, args: server.args ?? [], env }, 'computer', args)
          log({ mcpResult: result })
          const text = mcpText(result)
          update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tcId, status: result.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })
          await say(result.isError ? `The computer said: ${text.split('\n')[0]}` : `Done. ${text.split('\n').slice(1).join(' ') || text}`)
        }
      }
    } else if (vendor === 'kimi' && (words.includes('review') || words.includes('choose'))) {
      const plan = words.includes('review')
      const option = (optionId, kind) => ({ optionId, name: optionId, kind })
      const r = await ask('session/request_permission', {
        sessionId: sid,
        toolCall: plan
          ? { toolCallId: 'tc-p', title: 'ExitPlanMode', content: [{ type: 'content', content: { type: 'text', text: `Plan saved to: ${stateDir}/plans/a.md\n\n1. Read the page\n2. Fix the title` } }] }
          : { toolCallId: 'tc-q', title: 'AskUserQuestion', content: [{ type: 'content', content: { type: 'text', text: 'Which color?' } }] },
        options: plan ? [option('plan_approve', 'allow_once'), option('plan_revise', 'reject_once'), option('plan_reject_and_exit', 'reject_once')] : [option('q0_opt_0', 'allow_once'), option('q0_opt_1', 'allow_once'), option('q0_skip', 'reject_once')]
      })
      log({ permissionAnswer: r })
      if (!plan) await say(`Answered: ${r?.outcome?.optionId}`)
    } else if (words.includes('limit')) {
      await sleep(20)
      return send({ id, error: { code: -32000, message: vendor === 'kimi' ? 'You have reached your usage limit for this period' : vendor === 'gemini' ? 'You have exhausted your quota on this model.' : "You've used all your premium requests for this month." } })
    } else if (words.includes('tool')) {
      await say('Now looking around the folder. ')
      update(sid, { sessionUpdate: 'plan', entries: [{ content: 'List the files', priority: 'medium', status: 'completed' }, { content: 'Write notes.md', priority: 'medium', status: 'in_progress' }] })
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'ls -la', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls -la' }, content: [] })
      await sleep(20)
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'README.md' } }] })
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc-2', title: 'WriteFile', kind: 'edit', status: 'in_progress', locations: [{ path: join(s.cwd, 'notes.md') }], content: [] })
      await sleep(20)
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'completed' })
      update(sid, { sessionUpdate: 'plan', entries: [{ content: 'List the files', priority: 'medium', status: 'completed' }, { content: 'Write notes.md', priority: 'medium', status: 'completed' }] })
      await say(`Done: the folder has a README, and I wrote notes.md with ${who}.`)
    } else if (words.includes('ask')) {
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc-3', title: 'npm install left-pad', kind: 'execute', status: 'pending', rawInput: { command: 'npm install left-pad' }, content: [] })
      const r = await ask('session/request_permission', {
        sessionId: sid,
        toolCall: { toolCallId: 'tc-3', title: 'npm install left-pad', kind: 'execute', status: 'pending', rawInput: { command: 'npm install left-pad' } },
        options: [
          { optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' },
          { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }
        ]
      })
      log({ permissionAnswer: r })
      const ok = r?.outcome?.outcome === 'selected' && String(r.outcome.optionId).startsWith('proceed')
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-3', status: ok ? 'completed' : 'failed', content: ok ? [] : [{ type: 'content', content: { type: 'text', text: 'Tool "run_shell_command" was canceled by the user.' } }] })
      await say(ok ? 'Installed left-pad.' : 'Okay, I did not install it.')
    } else {
      await say(words.includes('slow') ? 'This is a slow answer that keeps going for a while so you can stop it while it runs. ' : `Hello from ${who}. You said: ${text.replace(/<helm-instructions>[\s\S]*<\/helm-instructions>\s*/, '').trim().slice(0, 60)}`, words.includes('slow') ? 250 : 10)
    }
    update(sid, { sessionUpdate: 'usage_update', used: 2100, size: 1048576 })
    send({ id, result: { stopReason: s.cancelled ? 'cancelled' : 'end_turn', usage: { inputTokens: 1800, outputTokens: 300, totalTokens: 2100 } } })
  }

  async function handle(msg) {
    const { id, method, params = {} } = msg
    log({ method, params: method === 'session/prompt' ? { ...params, prompt: params.prompt?.map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: b.type })) } : params })
    const ok = (result) => send({ id, result })
    const fail = (message, code = -32000) => send({ id, error: { code, message } })
    switch (method) {
      case 'initialize':
        return ok(
          vendor === 'gemini'
            ? // agy 1.5.23's own answer (recorded 2026-12-03, `agy acp`, not signed in).
              {
                protocolVersion: 1,
                agentCapabilities: {
                  loadSession: true,
                  promptCapabilities: { image: true, audio: false, embeddedContext: true },
                  sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
                  auth: { logout: {} },
                  _meta: { antigravity: { tier: true, systemPrompt: { append: true } } }
                },
                agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' },
                authMethods: [
                  { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
                  { id: 'oauth-business', name: 'Log in with Gemini Enterprise', description: 'Log in with your Gemini Enterprise account' },
                  { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API' },
                  { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform', description: 'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials' }
                ]
              }
            : vendor === 'kimi' ? { protocolVersion: 1, authMethods: [{ id: 'login', name: 'Login with Kimi account' }], agentInfo: { name: 'kimi-code', version: '2.11.0' }, agentCapabilities: { auth: { logout: {} }, loadSession: true, promptCapabilities: { image: true } } }
            : { protocolVersion: 1, authMethods: [{ id: 'copilot-login', name: 'Log in with Copilot CLI' }], agentInfo: { name: 'Copilot', title: 'Copilot', version: '1.0.109' }, agentCapabilities: { auth: { logout: {} }, loadSession: true } }
        )
      case 'authenticate':
        if (vendor !== 'gemini') return fail('Run `copilot login` in the terminal')
        if (params.methodId !== 'oauth-personal') return fail(`fake agy: sign-in ${params.methodId} not supported here`)
        // agy opens Google's page itself; the link also goes to its stderr (Helm's card offers it).
        // (Its real authenticate answers `{ _meta: { antigravity: { tier } } }`.)
        process.stderr.write('Opening https://accounts.google.com/o/oauth2/v2/auth?client_id=fake-helm-test in your browser\n')
        await sleep(Number(process.env.HELM_FAKE_ACP_LOGIN_MS ?? 400))
        if (process.env.HELM_FAKE_ACP_LOGIN === 'fail') return fail('access_denied: the sign-in was cancelled in the browser')
        if (process.env.HELM_FAKE_ACP_LOGIN === 'quota') return fail('Resource has been exhausted (e.g. check quota).')
        // What the user's Google AI sign-in got from Gemini CLI after Google shut it off.
        if (process.env.HELM_FAKE_ACP_LOGIN === 'legacy') return fail('This client is no longer supported for Gemini Code Assist for individuals. Please migrate to the Antigravity suite of products.')
        signIn()
        return ok({})
      case 'logout':
        rmSync(authFile, { force: true })
        if (vendor === 'gemini') rmSync(join(stateDir, 'antigravity-oauth-token'), { force: true })
        return ok({})
      case 'session/new': {
        if (!authed()) return fail('Authentication required')
        if (vendor === 'gemini' && process.env.HELM_FAKE_ACP_SESSION === 'suspended') return fail('HTTP 403: This account has been suspended. Visit the appeal page to learn more.')
        const sessionId = randomUUID()
        sessions.set(sessionId, { cwd: params.cwd, mcpServers: params.mcpServers ?? [] })
        const a = account()
        // agy's real `_meta` names the plan only (no email): tier { name, id, upgradeUri }.
        const meta = vendor === 'gemini' ? { _meta: { antigravity: { ...(a.email ? { email: a.email } : {}), tier: { name: a.tier ?? 'Google AI Pro', id: 'g1-pro-tier', upgradeUri: 'https://antigravity.google/g1-upgrade' } } } } : {}
        return ok({ sessionId, ...modelState(FIRST), ...(MODES.length ? { modes: { availableModes: MODES, currentModeId: 'default' } } : {}), ...meta })
      }
      case 'session/load':
        if (!authed()) return fail('Authentication required')
        if (String(params.sessionId).startsWith('gone')) return fail('Session not found')
        sessions.set(params.sessionId, { cwd: params.cwd, mcpServers: params.mcpServers ?? [] })
        update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } })
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer (history)' } })
        return ok({ ...modelState(FIRST), ...(MODES.length ? { modes: { availableModes: MODES, currentModeId: 'default' } } : {}) })
      case 'session/set_mode': {
        const s = sessions.get(params.sessionId)
        if (s) s.mode = params.modeId
        return ok({})
      }
      case 'session/set_config_option': {
        if (vendor === 'copilot') return fail(`fake ${vendor}: ${method} not supported`, -32601)
        const s = sessions.get(params.sessionId)
        if (s && params.configId === 'mode') s.mode = params.value
        if (vendor === 'kimi') {
          if (s && params.configId === 'model') s.model = params.value
          return ok(modelState(s?.model ?? FIRST, 'high', s?.mode))
        }
        return ok(modelState(params.configId === 'model' ? params.value : 'gemini-4-hydrogen', 'high', s?.mode))
      }
      case 'session/set_model':
      case 'session/close':
        return ok({})
      case 'session/prompt':
        return prompt(id, params)
      case 'session/cancel': {
        const s = sessions.get(params.sessionId)
        if (s) s.cancelled = true
        return
      }
      default:
        if (id !== undefined) return fail(`fake ${vendor}: ${method} not supported`, -32601)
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
      void handle(msg)
    }
  })
  process.stdin.on('end', () => process.exit(0))
}
