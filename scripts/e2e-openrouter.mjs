#!/usr/bin/env node
/**
 * OpenRouter on the real app, hidden, free: a FAKE OpenRouter (the fake OpenAI server with an
 * OpenRouter-shaped model list incl. a `:free` model) stands in through HELM_OPENROUTER_URL.
 *   1. "Connect a model" leads to Settings: paste in the shared field; then the model picker with the provider logos;
 *      its models appear and Settings > Subscriptions shows the number of models;
 *   2. the model menu lists the short list, free models marked, under the "OpenRouter" heading (with its logo);
 *      its search row finds a model that is not in the short list, and a turn runs on it;
 *   3. a chat turn on it runs through Pi to the fake, with the key as the Bearer token;
 *   4. the key is in no log, no timeline event, nothing on screen;
 *   5. tool calls a model writes AS TEXT (Anthropic XML, Hermes, broken markup + made-up results) run for
 *      real or end in one plain line, never raw markup on screen; a model OpenRouter says cannot use tools
 *      is marked "Chat only" in the picker and its chat runs with no tools (no 404 from OpenRouter);
 *      also Qwen3-coder `<function=..>`, GLM `<arg_key>` and a ```json fence for a declared tool;
 *   6. pictures: a model OpenRouter lists with image input gets a pasted picture, a text-only one does not;
 *      "Other (OpenAI-compatible)" gets it only after "Can see images" is switched on in Settings > Subscriptions,
 *      also in a chat that is already open, and says so when a picture was not sent;
 *   7. OpenRouter's real errors read as plain lines (daily free cap, out of credits, account check, no tools).
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-openrouter.mjs   (--dev: out/, --exe=<Helm executable>)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { failurePicture, proofPicture } from './lib/failure-picture.mjs'
import { printTrace, traceChats } from './lib/chat-trace.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dev = process.argv.includes('--dev')
const exeArg = process.argv.find((a) => a.startsWith('--exe='))?.slice('--exe='.length)
const exe = dev ? undefined : (exeArg ?? join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-openrouter-'))
const KEY = `sk-or-v1-fakekey${process.pid}xyz`
const fake = await startFakeOpenAI({
  keepBodies: true,
  models: [
    { id: 'fakelab/tiny-coder:free', name: 'FakeLab: Tiny Coder (free)', pricing: { prompt: '0', completion: '0' }, context_length: 65536, created: 10, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
    { id: 'fakelab/vision-coder:free', name: 'FakeLab: Vision Coder (free)', pricing: { prompt: '0', completion: '0' }, context_length: 65536, created: 11, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'fakelab/big-coder', name: 'FakeLab: Big Coder', pricing: { prompt: '0.000003', completion: '0.000015' }, context_length: 200000, created: 20 },
    // Older paid models: none of the big makers is here, so the short list is the first 10, and "Rare Gem" is only found by the search row.
    ...Array.from({ length: 7 }, (_, i) => ({ id: `fakelab/filler-${i}`, name: `FakeLab: Filler ${i}`, pricing: { prompt: '0.000001', completion: '0.000001' }, context_length: 32000, created: 15 - i })),
    { id: 'fakelab/no-tools-chat', name: 'FakeLab: No Tools Chat', pricing: { prompt: '0.000001', completion: '0.000001' }, context_length: 32000, created: 30, supported_parameters: ['max_tokens', 'temperature'] },
    { id: 'farlab/rare-gem', name: 'FarLab: Rare Gem', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32000, created: 1 }
  ]
})
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
const userData = join(scratch, 'userData')
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_OPENROUTER_URL: fake.url,
  HELM_API_KEY_MODELS_FIXTURE: new URL(fake.url).origin
})
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(150)
  }
}
/** Every text file under a folder (logs, sessions, settings), to look for the key. */
function filesUnder(dir, out = []) {
  for (const n of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, n.name)
    if (n.isDirectory()) filesUnder(p, out)
    else if (n.isFile() && lstatSync(p).size < 20_000_000) out.push(p)
  }
  return out
}

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const appPid = app.process().pid
const stdout = []
app.process().stdout?.on('data', (d) => stdout.push(String(d)))
app.process().stderr?.on('data', (d) => stdout.push(String(d)))
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await traceChats(app)
  // Nothing connected: in this look the message box leads to Settings, where the key is pasted.
  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  await page.getByLabel('Message').waitFor()
  await page.locator('[data-connect-model]').click({ force: true })
  const field = page.locator('#paste-key-input')
  check('the shared key field is masked', (await field.getAttribute('type')) === 'password')
  await field.fill(KEY)
  await field.press('Enter')
  const row = page.locator('[data-connected-key="openrouter"]')
  const line = await waitFor(async () => {
    const text = await row.innerText().catch(() => '')
    return /Connected · 12 models/.test(text) ? text : ''
  }, 20_000, 'the OpenRouter row to count the models')
  check('Settings shows the verified OpenRouter catalog and masked tail', line.includes('••••' + KEY.slice(-4)))
  check('the key is not on screen', !(await page.content()).includes(KEY))
  await page.getByRole('button', { name: /^Back to app/ }).click({ force: true })
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  const composer = () => page.getByLabel('Message')
  await composer().waitFor()
  const freeItem = page.locator('[role^="menuitem"]', { hasText: 'FakeLab: Tiny Coder (Free)' }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await page.locator('[data-provider="openrouter"]').click({ force: true }).catch(() => undefined)
    if (await freeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'the free OpenRouter model in the menu')
  const tabs = page.locator('[data-provider-tabs] [role="tab"]')
  await tabs.first().waitFor()
  const names = await tabs.evaluateAll((els) => els.map((e) => e.getAttribute('data-provider')))
  check('the picker shows the provider logos in order, the lead makers first', names.join(',') === 'deepseek,moonshotai,minimax,zai,qwen,anthropic,openai,google,openrouter,custom', names.join(','))
  for (const [id, heading] of [['openai', 'ChatGPT'], ['google', 'Gemini'], ['custom', 'Your own API'], ['openrouter', 'OpenRouter']]) {
    await page.locator(`[data-provider="${id}"]`).click({ force: true })
    const h = await page.locator('[data-provider-heading]').innerText()
    check(`clicking the ${heading} logo shows its models or its connect buttons`, h.startsWith(heading) && (await page.locator('[data-model-list]').count()) === 1, h)
  }
  const listText = await page.locator('[data-model-list]').innerText()
  const heading = await page.locator('[data-provider-heading]').innerText()
  const iHead = heading.startsWith('OpenRouter') ? 0 : -1
  const iFree = listText.indexOf('FakeLab: Tiny Coder (Free)')
  const iPaid = listText.indexOf('FakeLab: Big Coder')
  check('the OpenRouter tab is open, the free model first, the paid one after', iHead >= 0 && iHead <= iFree && iFree < iPaid, listText.replace(/\n/g, ' | ').slice(-400))
  check('the OpenRouter logo button shows its logo', (await page.locator('[data-provider="openrouter"] [data-brand="openrouter"]').count()) === 1)
  check('the Anthropic and ChatGPT logo buttons show their logos', (await page.locator('[data-provider="anthropic"] [data-brand="anthropic"]').count()) === 1 && (await page.locator('[data-provider="openai"] [data-brand="openai"]').count()) === 1)
  check('the short list leaves the old model out', !listText.includes('FarLab: Rare Gem'))
  const search = page.locator('[data-openrouter-search]')
  await search.fill('rare gem')
  const gemItem = page.locator('[role^="menuitem"]', { hasText: 'FarLab: Rare Gem' }).first()
  await gemItem.waitFor({ timeout: 5_000 })
  const found = await page.locator('[data-model-list]').innerText()
  check('the search row finds a model outside the short list, and only matches show', !found.includes('FakeLab: Tiny Coder'), found.replace(/\n/g, ' | ').slice(-300))
  await search.fill('zzz-nothing')
  await page.getByText('No OpenRouter model matches').waitFor({ timeout: 5_000 })
  check('a search with no match says so', true)
  await search.fill('rare')
  await gemItem.click({ force: true })
  await waitFor(async () => /Rare Gem/.test(await page.locator('[aria-label^="Brain:"]').innerText().catch(() => '')), 10_000, 'the chip to name the searched model')
  check('the picked search result shows its own name on the model chip', true)
  await composer().fill('Say hello please')
  await composer().press('Enter')
  await page.getByText('Hello from the fake model.').first().waitFor({ timeout: 90_000 })
  const gemPosts = fake.log.filter((l) => l.method === 'POST').map((l) => l.body ?? '').join('')
  check('a turn on the searched model runs through Pi with its OpenRouter id', /"model":"farlab\/rare-gem"/.test(gemPosts), gemPosts.slice(0, 200))

  // A new task on the free model.
  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  await composer().waitFor()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await page.locator('[data-provider="openrouter"]').click({ force: true }).catch(() => undefined)
    if (await freeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'the free OpenRouter model in the menu again')
  await freeItem.click({ force: true })
  await composer().fill('Say hello please')
  await composer().press('Enter')
  await waitFor(async () => (await page.getByText('Hello from the fake model.').count()) >= 1 && fake.log.filter((l) => l.method === 'POST' && /tiny-coder:free/.test(l.body ?? '')).length > 0, 90_000, 'the free model to answer')
  await page.getByText('Hello from the fake model.').first().waitFor({ timeout: 90_000 })
  check('a chat turn on the free model answers through Pi from the fake OpenRouter', true)
  const posts = fake.log.filter((l) => l.method === 'POST')
  const body = posts.map((l) => l.body ?? '').join('')
  check('Pi asked for the :free model by its OpenRouter id', /"model":"fakelab\/tiny-coder:free"/.test(body), body.slice(0, 200))
  check('the key went to OpenRouter as the Bearer token', posts.length > 0 && posts.every((l) => l.auth === `Bearer ${KEY}`), `${posts.length} requests`)
  // OpenRouter's own list for this account (api-key-catalog.ts); its public list never gets the key.
  const listCalls = fake.log.filter((l) => l.method === 'GET' && /\/models(\/user)?$/.test(l.url ?? ''))
  check('the public model list never gets the key, the account list does', listCalls.length >= 1 && listCalls.every((l) => (/\/user$/.test(l.url) ? l.auth === `Bearer ${KEY}` : !l.auth)), listCalls.map((l) => `${l.url} ${l.auth ? 'key' : 'no key'}`).join(', '))
  const events = JSON.stringify(await page.evaluate(() => window.__ev))
  check('the key is in no timeline event', !events.includes(KEY))
  check('the key is not on screen after the turn', !(await page.content()).includes(KEY))
  const leaks = filesUnder(userData).filter((f) => {
    try {
      return readFileSync(f, 'utf8').includes(KEY)
    } catch {
      return false
    }
  })
  check('the key is in no file of the profile (logs, sessions, settings, Pi config)', leaks.length === 0, leaks.join(', '))
  check('the key is not in Tinihero .env (it is in protected storage)', !readFileSync(envFile, 'utf8').includes(KEY))
  check('the key is not in the app output', !stdout.join('').includes(KEY))

  // 5. Tool calls written as text.
  const MARKUP = /<invoke|&lt;invoke|<\/?tool_call>|&lt;\/?tool_call&gt;|function_results/
  const chatsDir = join(scratch, 'Chats')
  const findFile = (name, dir = chatsDir) => {
    if (!existsSync(dir)) return undefined
    for (const n of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, n.name)
      if (n.isDirectory() && n.name !== '.git') {
        const hit = findFile(name, p)
        if (hit) return hit
      } else if (n.name === name) return p
    }
    return undefined
  }
  async function pick(label) {
    const item = page.locator('[role^="menuitem"]', { hasText: label }).first()
    await waitFor(async () => {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      await page.locator('[data-provider="openrouter"]').click({ force: true }).catch(() => undefined)
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      await sleep(500)
      return false
    }, 30_000, `${label} in the menu`)
    const row = await item.innerText()
    await item.click({ force: true })
    return row
  }
  async function textCase(prompt, until) {
    await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
    await composer().waitFor()
    await pick('FakeLab: Tiny Coder (Free)')
    const before = fake.log.length
    await composer().fill(prompt)
    await composer().press('Enter')
    await page.getByText(until).first().waitFor({ timeout: 90_000 })
    await sleep(800)
    const main = await page.locator('main').innerText().catch(async () => page.locator('body').innerText())
    return { main, html: await page.content(), posts: fake.log.slice(before).filter((l) => l.method === 'POST') }
  }
  for (const kind of ['anthropic', 'hermes', 'qwen', 'glm', 'json']) {
    const file = `from-${kind}.txt`
    const r = await textCase(`text call ${kind} ${file}`, 'TOOL OUTPUT:')
    const written = findFile(file)
    check(`${kind} text call: it really ran (the file exists with its content)`, !!written && readFileSync(written, 'utf8').trim() === 'from a text call', written ?? 'no file')
    check(`${kind} text call: no markup and no made-up result on screen`, !MARKUP.test(r.main) && !r.main.includes('written successfully'), r.main.slice(-400))
    check(`${kind} text call: the model got the real result back`, r.posts.length === 2 && /"role":"tool"/.test(r.posts[1].body ?? ''), `${r.posts.length} requests`)
  }
  {
    const r = await textCase('text call broken fixed.txt', 'TOOL OUTPUT:')
    const written = findFile('fixed.txt')
    check('broken markup: one correction, then a real call ran', !!written && readFileSync(written, 'utf8') === 'after the correction\n' && r.posts.length === 3 && /wrote a tool call as plain text/.test(r.posts[1].body ?? ''), `${r.posts.length} requests`)
    check('broken markup: no markup and no made-up result on screen', !MARKUP.test(r.main) && !r.main.includes('written successfully'), r.main.slice(-400))
  }
  {
    const r = await textCase('text call stubborn', 'wrote its tool calls as text')
    check('a model that keeps writing text calls: one correction, then ONE plain line', r.posts.length === 2 && (r.main.match(/wrote its tool calls as text/g) ?? []).length === 1, `${r.posts.length} requests`)
    check('a model that keeps writing text calls: no markup on screen', !MARKUP.test(r.main), r.main.slice(-400))
  }
  {
    await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
    await composer().waitFor()
    const row = await pick('FakeLab: No Tools Chat')
    check('a model that cannot use tools is marked "Chat only" in the picker', /Chat only, can't use tools/.test(row), row)
    const before = fake.log.length
    await composer().fill('Say hello please')
    await composer().press('Enter')
    await page.getByText('Chat only here.').first().waitFor({ timeout: 90_000 })
    const posts = fake.log.slice(before).filter((l) => l.method === 'POST')
    check('its chat runs with no tools declared (no refusal from OpenRouter)', posts.length >= 1 && posts.every((l) => !l.refused && !/"tools":\[\{/.test(l.body ?? '')), `${posts.length} requests`)
    check("it is told it can't use tools", /can't use tools in Tinihero/.test(posts[0]?.body ?? ''))
  }

  // 6. Pictures reach models that can see them.
  async function pastePicture() {
    await page.evaluate(async () => {
      const c = document.createElement('canvas')
      c.width = 64
      c.height = 40
      const g = c.getContext('2d')
      g.fillStyle = '#1f5fd6'
      g.fillRect(0, 0, 64, 40)
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
      const dt = new DataTransfer()
      dt.items.add(new File([blob], 'image.png', { type: 'image/png' }))
      document.querySelector('[data-pane-focused] textarea[aria-label="Message"], textarea[aria-label="Message"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await page.locator('[data-composer] [data-attachment-image] img').first().waitFor()
  }
  /** No `pickIt`: in the chat that is open. */
  async function pictureCase(pickIt) {
    if (pickIt) {
      await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
      await composer().waitFor()
      await pickIt()
    }
    await pastePicture()
    const before = fake.log.length
    await composer().fill('see picture')
    await composer().press('Enter')
    // The chat's own request, by its tools: a server without a key is also asked for the chat's title, with no picture in it.
    const chatPost = () => fake.log.slice(before).find((l) => l.method === 'POST' && l.reply && /"tools":\[\{/.test(l.body ?? ''))
    const { reply, body: post } = await waitFor(chatPost, 90_000, 'the picture message to reach the server')
    const said = reply.say
    await page.locator('main').getByText(said).last().waitFor({ timeout: 30_000 })
    return { said, sent: /"type":"image_url"/.test(post), omitted: /image omitted/i.test(post) }
  }
  {
    const r = await pictureCase(() => pick('FakeLab: Vision Coder (Free)'))
    check('a model OpenRouter lists with image input gets the pasted picture', r.said === 'PICTURE: yes' && r.sent, JSON.stringify(r))
  }
  {
    const r = await pictureCase(() => pick('FakeLab: Tiny Coder (Free)'))
    check('a text-only model gets the note instead of the picture (as before)', r.said === 'PICTURE: no' && !r.sent && r.omitted, JSON.stringify(r))
  }
  // "Other (OpenAI-compatible)": the fake server as the user's own server.
  async function openServerSettings() {
    await page.getByRole('button', { name: /^Settings and more/ }).click({ force: true })
    await page.getByRole('menuitem', { name: /^Settings/ }).click({ force: true })
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Subscriptions', exact: true }).click({ force: true })
    await page.locator('summary[aria-label="Your own server settings"]').click()
  }
  async function closeSettings() {
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  }
  await openServerSettings()
  const customRow = page.locator('[data-setting="key-custom"]')
  await customRow.getByLabel('Server address').fill(fake.url)
  await customRow.getByLabel('Model name').fill('fake-vision')
  await customRow.getByRole('button', { name: 'Save', exact: true }).click({ force: true })
  const imagesSwitch = customRow.getByRole('switch', { name: 'Can see images' })
  await imagesSwitch.waitFor({ timeout: 10_000 })
  check('Settings > Subscriptions: "Can see images" shows for your own server, off by default', (await imagesSwitch.getAttribute('aria-checked')) === 'false')
  await closeSettings()
  const pickCustom = async () => {
    const item = page.locator('[role^="menuitem"]', { hasText: 'fake-vision' }).first()
    await waitFor(async () => {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      await page.locator('[data-provider="custom"]').click({ force: true }).catch(() => undefined)
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      await sleep(500)
      return false
    }, 30_000, 'your own server in the menu')
    await item.click({ force: true })
  }
  {
    const r = await pictureCase(pickCustom)
    check('your own server, switch off: text only (as before)', r.said === 'PICTURE: no' && !r.sent, JSON.stringify(r))
    check('your own server, switch off: the person is told the picture was not sent', (await page.getByText('Your picture was not sent, because "Can see images" is off').count()) === 1)
    await proofPicture(app, 'picture-not-sent')
  }
  await openServerSettings()
  await imagesSwitch.click({ force: true })
  await waitFor(async () => (await imagesSwitch.getAttribute('aria-checked')) === 'true', 10_000, 'the switch to turn on')
  const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).brains?.custom
  check('the switch is saved with your server', saved?.images === true && saved?.model === 'fake-vision', JSON.stringify(saved))
  await closeSettings()
  {
    const r = await pictureCase()
    check('your own server, switched on: the chat that is already open gets the picture too', r.said === 'PICTURE: yes' && r.sent, JSON.stringify(r))
    await proofPicture(app, 'picture-sent-after-switching-on')
  }
  {
    const r = await pictureCase(pickCustom)
    check('your own server, switch on: the pasted picture reaches it', r.said === 'PICTURE: yes' && r.sent, JSON.stringify(r))
  }

  // 7. OpenRouter's real errors, in plain words (no raw JSON on screen).
  for (const [kind, words] of [
    ['daily', "You have used today's free requests on OpenRouter"],
    ['credits', 'Your OpenRouter account is out of credit for this reply'],
    ['account', "OpenRouter won't let your account use this model yet"],
    ['tools', "This model can't use tools on OpenRouter right now"]
  ]) {
    await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
    await composer().waitFor()
    await pick('FakeLab: Tiny Coder (Free)')
    await composer().fill(`fail ${kind}`)
    await composer().press('Enter')
    const shown = await page.getByText(words).first().waitFor({ timeout: 45_000 }).then(() => true, () => false)
    const main = await page.locator('main').innerText().catch(async () => page.locator('body').innerText())
    check(`error "${kind}" reads as a plain line`, shown && !/"code":|\{"error"|helm-cause/.test(main), main.slice(-300))
    if (kind === 'daily') check('the daily limit says when it is back', /They are back (today|tomorrow) at \d{1,2}:\d\d\./.test(main), main.slice(-300))
    await proofPicture(app, `error-${kind}`)
  }
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.message ?? e)
  await printTrace(app, 'stopped early')
  await failurePicture(app, app.windows()[0], 'openrouter')
  console.log('fake log:', JSON.stringify(fake.log.map((l) => [l.method, l.url])).slice(0, 600))
  console.log('app output:', stdout.join('').replaceAll(KEY, '<KEY>').slice(-1500))
} finally {
  await app.close().catch(() => undefined)
  try {
    process.kill(appPid, 0)
    process.kill(appPid, 'SIGKILL')
  } catch {
    // already gone
  }
  await fake.close?.()
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
