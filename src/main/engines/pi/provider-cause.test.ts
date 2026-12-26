// A provider's refusal in Helm's own words: the cause is found in the key relay, and nothing else of the answer goes on.
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderId } from '@shared/providers'
import { isContextOverflow } from '@shared/context-recovery'
import { createPiEngine } from './index'
import { friendlyPiError, providerMessages } from './errors'
import { keyRelay } from './key-relay'
import { cleanErrorLine, limitBackAt, readRefusal, refusalOf, refusalText } from './provider-cause'

const KEY = 'sk-ZZ-TEST-never-show-7878'
const ACCOUNT = 'org-ZZTESTaccount42'
const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f() })

const NOW = new Date(2026, 11, 23, 18, 0).getTime()
const say = (status: number, body: unknown, provider: ProviderId = 'openrouter', name = 'OpenRouter') => {
  const text = typeof body === 'string' ? body : JSON.stringify({ error: body })
  return friendlyPiError(`${status} ${refusalText(refusalOf(provider, status, undefined, text))}`, (s) => s, providerMessages(name), false, NOW)
}

describe('each cause in plain words', () => {
  it.each<[string, number, unknown, string]>([
    ['daily free limit', 429, { message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day' }, "You have used today's free requests on OpenRouter. Each step of a task counts as one, so a few tasks can use them up. Try again tomorrow, add credit on OpenRouter, or pick a paid model."],
    ['Google, free day', 429, { status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] }, "You have used today's free requests on"],
    ['a paid daily limit', 429, { message: `Rate limit reached for m in organization ${ACCOUNT} on requests per day (RPD): Limit 200, Used 200` }, "You have used up today's limit for this model on OpenRouter. Try again tomorrow, or pick another model."],
    ['a free amount that never comes back', 403, { code: 'AllocationQuota.FreeTierOnly', message: 'The free tier of the model has been exhausted.' }, 'The free amount for this model on OpenRouter is used up.'],
    ['no tools', 404, { message: 'No endpoints found that support tool use. To learn more, visit: https://x' }, "This model can't use tools on OpenRouter right now"],
    ['no tools (Ollama)', 400, { message: 'registry.ollama.ai/library/x does not support tools' }, "This model can't use tools"],
    ['no such model', 404, { message: `The model does not exist or ${ACCOUNT} has no access` }, "OpenRouter couldn't find this model. Pick another model."],
    ['no such model (400)', 400, { message: 'ZZ/x is not a valid model ID' }, "OpenRouter couldn't find this model. Pick another model."],
    ['privacy settings', 404, { message: 'No endpoints found matching your data policy (Free model publication)' }, 'Your privacy settings on OpenRouter leave no provider for this model.'],
    ['key refused', 401, { message: `Incorrect API key provided: ${KEY}` }, 'OpenRouter turned down your API key. Check it in Settings > Subscriptions.'],
    ['key refused (Google)', 400, { message: 'API key not valid. Please pass a valid API key.' }, 'OpenRouter turned down your API key.'],
    ['no credit', 402, { message: 'This request requires more credits' }, 'Your OpenRouter account is out of credit for this reply.'],
    ['no credit (OpenAI)', 429, { code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' }, 'Your OpenRouter account is out of credit'],
    ['no credit (Anthropic)', 400, { message: 'Your credit balance is too low to access the Anthropic API.' }, 'Your OpenRouter account is out of credit'],
    ['too many requests', 429, { message: `Rate limit reached in organization ${ACCOUNT} on tokens per min (TPM)` }, 'OpenRouter is getting too many requests from your key right now. Wait a moment and try again.'],
    ['too many, with a hint about days', 429, { message: 'Rate limit exceeded: free-models-per-min. Add 10 credits to unlock 1000 free model requests per day' }, 'OpenRouter is getting too many requests'],
    ['Google, per minute', 429, { status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }] }, 'OpenRouter is getting too many requests'],
    ['an account check', 403, { message: `${ACCOUNT} must be verified` }, "OpenRouter won't let your account use this model yet. Check your account"],
    ['too long', 400, { message: "This endpoint's maximum context length is 65536 tokens." }, 'This chat is now too long for this model.'],
    ['a server fault', 502, `<html>${ACCOUNT}</html>`, "OpenRouter's server had a problem (error 502). Try again in a moment."],
    ['unknown: the general line, as before', 400, { message: `Something new about ${ACCOUNT} and ${KEY}` }, 'OpenRouter error: 400 Provider request failed.']
  ])('%s', (_name, status, body, words) => {
    const line = say(status, body)
    expect(line.startsWith(words), line).toBe(true)
    expect(line).not.toMatch(/ZZ|helm-cause/)
  })

  it.each<[string, ProviderId, number, unknown, string, string]>([
    ['Kimi, 5 hours', 'moonshotai-plan', 429, { error: { message: `You've reached your 5-hour usage limit. It resets at 18:00. Upgrade: https://www.kimi.com/code?from=${ACCOUNT}#pricing` } }, 'plan-limit', "You have reached the limit of your Kimi plan. Kimi says: “You've reached your 5-hour usage limit. It resets at 18:00. Upgrade: https://www.kimi.com/code”"],
    ['Kimi, a model above the plan', 'moonshotai-plan', 403, { error: { message: 'Your current subscription does not have access to k3.1-pro. Upgrade to higher-tier Kimi Code plans.' } }, 'plan-refused', "Kimi didn't accept this on your plan. Kimi says: “Your current subscription does not have access to k3.1-pro."],
    ['Kimi, busy', 'moonshotai-plan', 429, { error: { message: "We're receiving too many requests" } }, 'busy', 'Kimi is getting too many requests from your plan right now.'],
    ['Kimi, a wrong key', 'moonshotai-plan', 401, { error: { message: `Invalid Authentication ${KEY}` } }, 'key', 'Kimi turned down your plan key. Connect your plan again in Settings > Subscriptions.'],
    ['MiniMax, 5 hours', 'minimax-plan', 429, { type: 'error', error: { type: 'rate_limit_error', message: 'usage limit exceeded (2056)' } }, 'plan-limit', 'You have reached the limit of your MiniMax plan. MiniMax says: “usage limit exceeded (2056)”'],
    ['MiniMax, too fast', 'minimax-plan', 429, { error: { message: 'M Plan rate limit reached (2062)' } }, 'busy', 'MiniMax is getting too many requests from your plan'],
    ['Qwen, used up', 'qwen-plan', 429, { error: { code: 'insufficient_quota', message: 'Your token-plan quota has been exhausted.' } }, 'plan-limit', 'You have reached the limit of your Qwen plan. Qwen says: “Your token-plan quota has been exhausted.”'],
    ['Qwen, too fast', 'qwen-plan', 429, { error: { message: 'Requests rate limit exceeded, please try again later.' } }, 'busy', 'Qwen is getting too many requests from your plan'],
    ['Qwen, not on this plan', 'qwen-plan', 403, { error: { code: 'AccessDenied.Unpurchased', message: 'Access to model denied.' } }, 'plan-refused', "Qwen didn't accept this on your plan. Qwen says: “Access to model denied.”"]
  ])('a monthly plan, in the maker\'s own words: %s', (_name, provider, status, body, cause, words) => {
    const refusal = refusalOf(provider, status, undefined, JSON.stringify(body), [KEY])
    expect(refusal?.cause).toBe(cause)
    const line = friendlyPiError(`${status} ${refusalText(refusal)}`, (s) => s, providerMessages(words.match(/Kimi|MiniMax|Qwen/)![0], false, true), false, NOW)
    expect(line.startsWith(words), line).toBe(true)
    expect(line).not.toMatch(/ZZ|helm-cause|says=/)
  })

  it('a chat too long for the plan can still be shortened', () => {
    const text = JSON.stringify({ error: { message: 'Your request exceeded model token limit: 262144' } })
    expect(refusalOf('moonshotai-plan', 400, undefined, text)).toEqual({ cause: 'long' })
  })

  it('your own server reads as a sentence', () => {
    expect(say(429, 'slow down', 'custom', 'your server')).toBe('Your server is getting too many requests from your key right now. Wait a moment and try again.')
    expect(say(402, '', 'custom', 'your server')).toBe('The account behind your server is out of credit for this reply. Add credit there, or pick another model.')
  })

  it('a chat too long only says so: no second paid request starts by itself', () => {
    expect(isContextOverflow(refusalText({ cause: 'long' }))).toBe(false)
  })
})

describe('when a limit is back', () => {
  const reset = new Date(2026, 11, 24, 1, 0).getTime()
  it('says the time the provider gave', () => {
    const line = (r: string) => friendlyPiError(`429 ${r}`, (s) => s, providerMessages('OpenRouter'), false, NOW)
    expect(line(refusalText({ cause: 'free-day', until: reset }))).toContain('They are back tomorrow at 1:00. Until then, add credit on OpenRouter, or pick a paid model.')
    expect(line(refusalText({ cause: 'day', until: NOW + 432_500 }))).toContain('It is back today at 18:08. Until then, pick another model.')
    expect(line(refusalText({ cause: 'free-day', until: NOW - 1000 }))).toContain('Try again tomorrow')
  })
  it('reads it from the headers, the answer or the words, and believes nothing odd', () => {
    const at = (h: Record<string, string>, text = '', p: ProviderId = 'openrouter') => limitBackAt(p, new Headers(h), text, NOW)
    expect(at({ 'x-ratelimit-reset': String(reset) })).toBe(reset)
    expect(at({ 'x-ratelimit-reset': String(reset / 1000) })).toBe(reset)
    expect(at({}, JSON.stringify({ metadata: { headers: { 'X-RateLimit-Reset': String(reset) } } }))).toBe(reset)
    expect(at({ 'retry-after': '120' })).toBe(NOW + 120_000)
    expect(at({}, 'Please try again in 7m12.5s.')).toBe(NOW + 432_500)
    expect(at({}, 'Please try again in 450ms.')).toBeUndefined()
    expect(at({ 'x-ratelimit-reset': String(NOW + 9 * 86_400_000) })).toBeUndefined()
    expect(at({ 'retry-after': '30' }, '', 'google')).toBeUndefined()
    expect(at({})).toBeUndefined()
  })
})

describe('the key relay', () => {
  const through = async (answer: Response) => {
    const relay = await keyRelay({ provider: 'openrouter', model: 'ZZ-TEST', credential: () => KEY, fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(answer) })
    cleanup.push(() => relay.close())
    const res = await fetch(relay.baseUrl + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + relay.ticket }, body: JSON.stringify({ model: 'ZZ-TEST' }) })
    return { status: res.status, text: await res.text() }
  }
  it('passes on the cause and the time, never the text', async () => {
    const reset = Date.now() + 3_600_000
    const r = await through(new Response(JSON.stringify({ error: { message: `free-models-per-day for ${ACCOUNT} ${KEY}` } }), { status: 429, headers: { 'x-ratelimit-reset': String(reset) } }))
    expect(r.status).toBe(429)
    expect(JSON.parse(r.text)).toEqual({ error: { message: `helm-cause:free-day@${reset} insufficient_quota` } })
    expect(readRefusal(r.text)).toEqual({ cause: 'free-day', until: reset })
  })
  it('does not wait for a refusal that never ends', async () => {
    const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode('{"error":{"message":"No endpoints found that support tool use')) })
    expect(readRefusal((await through(new Response(body, { status: 404 }))).text)).toEqual({ cause: 'tools' })
  }, 10_000)
  it('cleans an error in the middle of a reply, and leaves every other line alone', async () => {
    const good = 'data: {"choices":[{"delta":{"content":"say \\"error\\""}}],"error":null}\n\n'
    const r = await through(new Response(good + `data: ${JSON.stringify({ id: 'x', error: { code: 502, message: `Upstream of ${ACCOUNT} failed` }, choices: [] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
    expect(r.text.startsWith(good)).toBe(true)
    expect(r.text).toContain('helm-cause:server server_error')
    expect(r.text).not.toContain(ACCOUNT)
  })
  it('knows the other two shapes of an error inside a reply', () => {
    for (const data of [{ type: 'error', code: 'rate_limit_exceeded', message: `Rate limit for ${ACCOUNT}`, error: undefined }, { type: 'response.failed', response: { status: 'failed', error: { code: 'rate_limit_exceeded', message: `Rate limit for ${ACCOUNT}` } } }]) {
      const line = cleanErrorLine('openai', 'data: ' + JSON.stringify(data))
      expect(line).not.toContain(ACCOUNT)
      expect(readRefusal(line)).toEqual({ cause: 'busy' })
    }
  })
})

describe('a chat on the bundled Pi', () => {
  it.each([
    ['openrouter', 'OpenRouter', 'ZZ-TEST/chat'],
    ['openai', 'OpenAI', 'ZZ-TEST-chat'],
    ['anthropic', 'Anthropic', 'claude-ZZ-TEST'],
    ['google', 'Google', 'ZZ-TEST-chat']
  ] as const)('%s: the real reason reaches the person, the account and the key do not', async (provider, name, id) => {
    const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-cause-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    let asked = 0
    const server = createServer((req, res) => {
      req.resume()
      asked++
      res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `free-models-per-day for ${ACCOUNT} ${KEY}` } }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    cleanup.push(() => { server.close(); server.closeAllConnections() })
    const engine = createPiEngine({
      agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '' },
      providers: {
        key: (p) => (p === provider ? KEY : undefined), custom: () => null,
        apiKeys: () => [{ provider, tail: '7878', models: [{ id, label: id, hint: '' }] }],
        ...(provider === 'openrouter' ? { openrouter: () => ({ models: [{ id, name: id, free: true, context: 65536 }] as never }) } : {}),
        launcher: () => ({ launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') }, nodePath: process.execPath }),
        apiKeyFixtureBase: 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      }
    })
    const emit = vi.fn()
    const model = `${provider}/${id}`
    const chat = await engine.startChat({ chatId: 'ZZ-TEST', model, keyModel: model, projectDir: dir, access: 'full' }, emit)
    try { await chat.send({ text: 'ZZ-TEST' }) } finally { await chat.dispose() }
    const errors = emit.mock.calls.flatMap(([e]) => (e.type === 'error' ? [e.message as string] : []))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(new RegExp(`^You have used today's free requests on ${name}`))
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(new RegExp(`${ACCOUNT}|${KEY}|helm-cause`))
    // Asking again cannot help before tomorrow.
    expect(asked).toBe(1)
  }, 60_000)
})
