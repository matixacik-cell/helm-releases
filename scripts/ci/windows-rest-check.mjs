/**
 * The parts of Helm that were built for Windows and never ran there (scripts/ci/windows-check.mjs starts these):
 * Memory, the Buddy, Excel / Word / PDF files, the Sites page's pictures, connectors in the real Claude Code, and
 * controlling a Chrome. Hidden, on stand-ins: no AI call, no key. Also runs on a Mac with --dev, to try the script.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { createJiti } from 'jiti'
import { addWorkspace } from '../lib/add-workspace.mjs'
import { startFakeAnthropic } from '../lib/fake-anthropic.mjs'
import { startFakeOpenAI } from '../lib/fake-openai.mjs'
import { startFakeRemoteMcp } from '../lib/fake-remote-mcp.mjs'
import { isWin, nodeProgram } from '../lib/windows.mjs'

/** The version Helm was last tried with. Only for the check below: Helm always uses the person's own Claude Code. */
const CLAUDE_CODE = '2.1.357'

export async function restChecks({ openHelm, check, must, until, want, root, exe, dev, scratch, out, logs, sleep }) {
  const fakeMcp = join(root, 'scripts', 'lib', 'fake-mcp-server.mjs')

  /** Opens one of the areas behind "All areas". */
  const openArea = async (page, id) => {
    await page.locator('[data-rail-item="more"]').click()
    await page.locator(`[data-area-row="${id}"]`).click()
  }

  // ---------------------------------------------------------------- Memory, and files made by the AI
  if (want('memory') || want('files')) {
    const ai = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
    const bodies = () => ai.log.filter((l) => l.method === 'POST' && l.body && /chat\/completions$/.test(l.url)).map((l) => JSON.parse(l.body))
    const words = (body) => (body.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join('\n'))).join('\n')
    let helm
    try {
      const send = async (text) => {
        const box = helm.page.getByLabel('Message').first()
        const before = await helm.page.locator('[data-worked], [data-answer-text]').count()
        await box.fill(text)
        await box.press('Enter')
        return before
      }
      const newChat = async () => {
        const { page } = helm
        await page.locator('[data-rail-item="home"]').click()
        await page.getByLabel('Message').first().waitFor()
        await page.locator('[data-composer-model]').first().click()
        await page.locator('[data-picker-tab="custom"]').click()
        await page.locator('[data-picker-row]', { hasText: 'fake-coder' }).first().click()
        await page.locator('[data-picker-row]').first().waitFor({ state: 'detached' })
      }
      const ready = await check('Memory: a note written on the Memory page is a file, and shows in the list', async () => {
        helm = await openHelm('memory')
        const { page } = helm
        await until(async () => {
          await page.evaluate(async (url) => {
            const s = await window.helm.settings.get()
            if (s.brains?.custom?.model !== 'fake-coder') await window.helm.settings.save({ ...s, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
          }, ai.url)
          return page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder'))
        }, 60_000, 'the stand-in AI never showed up')
        await page.reload()
        await page.getByLabel('Message').first().waitFor()
        await openArea(page, 'memory')
        await page.getByRole('button', { name: 'Add note' }).click()
        await page.getByLabel('Note title').fill('Coffee order')
        await page.getByLabel('Note text').fill('Alex drinks an oat flat white, never sugar.')
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.locator('[data-memory-note]', { hasText: 'oat flat white' }).waitFor()
        await helm.picture('memory-page')
        const dir = join(helm.dir, 'profile', 'memory')
        const files = readdirSync(dir).filter((f) => f.endsWith('.md'))
        must(files.length === 1 && readFileSync(join(dir, files[0]), 'utf8').includes('oat flat white'), `files: ${files.join(', ')}`)
        return files[0]
      })
      if (ready && want('memory')) {
        await check('Memory: a new chat gets the note, and "remember that" offers one to save', async () => {
          const { page } = helm
          await newChat()
          await send('hello')
          await until(() => bodies().some((b) => words(b).includes('oat flat white')), 60_000, 'the note never reached the AI')
          await page.locator('[data-answer-text]', { hasText: 'Hello from the fake model' }).first().waitFor({ timeout: 60_000 })
          await send('remember that I like short answers')
          const card = page.locator('[data-memory-card]')
          await card.waitFor()
          await helm.picture('memory-card')
          await card.getByRole('button', { name: 'Save', exact: true }).click()
          await card.waitFor({ state: 'detached' })
          const dir = join(helm.dir, 'profile', 'memory')
          const saved = await until(() => readdirSync(dir).filter((f) => f.endsWith('.md')).find((f) => readFileSync(join(dir, f), 'utf8').includes('short answers')), 10_000, 'the offered note was not saved')
          return saved
        })
        await check('Memory: the note is still there after Tinihero restarts', async () => {
          const q = await helm.quit()
          must(q.clean, 'Tinihero did not quit')
          helm = await openHelm('memory')
          await openArea(helm.page, 'memory')
          await helm.page.locator('[data-memory-note]', { hasText: 'oat flat white' }).waitFor()
          await helm.page.locator('[data-memory-note]', { hasText: 'short answers' }).waitFor()
        })
      }
      if (ready && want('files')) {
        await check('Files: the AI makes a real Excel, Word and PDF file with exactly the commands Tinihero gives it', async () => {
          const { page } = helm
          await newChat()
          await send('what can you make?')
          const note = await until(() => bodies().map(words).findLast((t) => t.includes('Run the bundled writer')), 60_000, 'the AI was never told how to make files')
          const commands = [...note.matchAll(/`([^`]+) --help`/g)].map((m) => m[1])
          must(commands.length === (isWin ? 2 : 1), `commands: ${commands.join(' || ')}`)
          await page.locator('[data-answer-text]').first().waitFor({ timeout: 60_000 })
          // Pi's own shell on Windows is Git Bash, so the AI uses the Git Bash form; the PowerShell form runs below.
          const bash = commands.at(-1)
          const sheet = { columns: ['Item', 'Qty', 'Price', 'Total'], rows: [['Bread', 3, 4.5, '=B2*C2'], ['Coffee', 2, 3.25, '=B3*C3']], totals: true }
          const text = { title: 'Harbor Bakery', paragraphs: ['Bread sold out by ten.', 'Coffee did well: café crème, 12 €.'] }
          const make = (json, file) => `${bash} - ${file} <<'JSON'\n${JSON.stringify(json)}\nJSON`
          await send(`Please make them. FAKE COMMANDS: ${JSON.stringify([make(sheet, 'week.xlsx'), make(text, 'report.docx'), make(text, 'report.pdf')])}`)
          const find = (dir, name) => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : []).map((f) => join(dir, f)).find((f) => f.endsWith(name))
          const chats = join(helm.dir, 'Chats')
          const files = await until(() => {
            const all = ['week.xlsx', 'report.docx', 'report.pdf'].map((n) => find(chats, n))
            return all.every(Boolean) && all
          }, 60_000, `not every file was made; the last answer: ${await page.locator('[data-chat-scroller]').first().innerText()}`)
          const shell = isWin ? commands[0] : null
          const dir = dirname(files[0])
          if (shell) {
            writeFileSync(join(dir, 'in put.json'), JSON.stringify(sheet))
            const r = spawnSync('powershell', ['-NoProfile', '-Command', `${shell} 'in put.json' 'from powershell.xlsx'`], { cwd: dir, encoding: 'utf8', timeout: 60_000, windowsHide: true })
            must(r.status === 0 && existsSync(join(dir, 'from powershell.xlsx')), `PowerShell form: exit ${r.status} ${r.stdout} ${r.stderr}`)
            files.push(join(dir, 'from powershell.xlsx'))
          }
          // Opened with the machine's own unzip, not with Helm's code.
          const inside = (file, part) => spawnSync(isWin ? 'C:\\Windows\\System32\\tar.exe' : 'tar', ['-xOf', file, part], { encoding: 'utf8', timeout: 20_000, windowsHide: true }).stdout ?? ''
          for (const f of files.filter((f) => f.endsWith('.xlsx'))) must(/Bread/.test(inside(f, 'xl/sharedStrings.xml') + inside(f, 'xl/worksheets/sheet1.xml')) && /B2\*C2/.test(inside(f, 'xl/worksheets/sheet1.xml')), `${f}: no rows or formulas in it`)
          must(/Bread sold out by ten/.test(inside(files[1], 'word/document.xml')) && /café crème, 12 €/.test(inside(files[1], 'word/document.xml')), 'the Word file does not hold its text')
          const pdf = readFileSync(files[2]).toString('latin1')
          must(pdf.startsWith('%PDF-') && pdf.includes('%%EOF') && pdf.length > 800, 'not a PDF')
          await sleep(1500)
          await helm.picture('files-made')
          return `${files.length} files${shell ? ', the PowerShell form too' : ''}`
        })
      }
    } finally {
      await helm?.quit().catch(() => undefined)
      await helm?.app.close().catch(() => undefined)
      ai.close()
    }
  }

  // ---------------------------------------------------------------- nothing under Windows' own window buttons
  if (want('window-buttons')) {
    let helm
    await check("Window buttons: no control of Tinihero lies under Windows' minimise, maximise and close, on any page", async () => {
      let page, app
      const open = async (layout, look) => {
        helm = await openHelm(`window-buttons-${look ?? layout}`, { HELM_FAKE_ENGINE: '1', HELM_TEST_LAYOUT: layout }, look && ((dir) => {
          mkdirSync(join(dir, 'profile'), { recursive: true })
          writeFileSync(join(dir, 'profile', 'settings.json'), JSON.stringify({ appearance: { layout, look } }))
        }))
        page = helm.page
        app = helm.app
        // Trying the script on a Mac: Windows' own spacing.
        if (!isWin) await page.evaluate(() => (document.documentElement.dataset.platform = 'win32'))
      }
      await open('codex')
      const covered = []
      const nearest = { gap: Infinity, name: '' }
      let places = 0
      const look = async (where) => {
        await sleep(450) // headers glide when a panel opens or closes
        places++
        const r = await page.evaluate(() => {
          // What Windows itself reports, else its usual three 46 px buttons at Helm's height.
          const o = navigator.windowControlsOverlay
          const t = o?.visible ? o.getTitlebarAreaRect() : null
          const real = !!t && t.width > 0 && t.right < innerWidth
          const area = { left: real ? Math.floor(t.right) : innerWidth - 138, bottom: real ? Math.ceil(t.bottom) : 52 }
          const near = []
          for (const e of document.querySelectorAll('button, a, input, textarea, [role="tab"], [role="button"]')) {
            const b = e.getBoundingClientRect()
            if (!b.width || !b.height || b.top >= area.bottom || b.bottom <= 0 || b.left >= innerWidth || getComputedStyle(e).visibility === 'hidden') continue
            const x = Math.min(b.right, innerWidth) - 1
            const hit = document.elementFromPoint(x, Math.max(0, (Math.max(0, b.top) + Math.min(area.bottom, b.bottom)) / 2))
            if (!hit || !(e === hit || e.contains(hit) || hit.contains(e))) continue
            near.push({ name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40), gap: Math.round(area.left - b.right) })
          }
          return { near, real, area, width: innerWidth }
        })
        for (const n of r.near) {
          if (!isWin && where === 'Needs you') continue // asks Helm itself for its Windows spacing, which a Mac trial cannot switch on
          if (n.gap < 0) covered.push(`${where}: "${n.name}" by ${-n.gap} px`)
          else if (n.gap < nearest.gap) Object.assign(nearest, { gap: n.gap, name: `"${n.name}" on ${where}` })
        }
        return r
      }
      /** A picture with the place of Windows' buttons drawn in: a hidden window has none to photograph. */
      const picture = async (file) => {
        const { area, real, width } = await look(file)
        await page.evaluate(([a, w]) => {
          const d = document.createElement('div')
          d.id = 'windows-buttons-mark'
          d.textContent = "Windows' own buttons"
          d.style.cssText = `position:fixed;left:${a.left}px;top:0;width:${w - a.left}px;height:${a.bottom}px;box-sizing:border-box;border:2px solid #d33;color:#d33;font:12px sans-serif;display:grid;place-items:center;z-index:99999;pointer-events:none`
          document.body.append(d)
        }, [area, width])
        await helm.picture(file)
        await page.evaluate(() => document.getElementById('windows-buttons-mark')?.remove())
        return real
      }
      const size = (w, h) => app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')).setContentSize(a, b), [w, h])
      const press = (label) => page.getByRole('button', { name: label, exact: true }).first().click()
      await look('home')
      await page.getByLabel('Message').first().fill('Add a dark mode toggle to the header')
      await page.keyboard.press('Enter')
      await page.locator('[data-worked]').first().waitFor({ timeout: 40_000 })
      const monitor = page.locator('[data-task-monitor]').first()
      if (!(await monitor.isVisible())) await page.locator('[data-monitor-toggle]').first().click()
      await monitor.waitFor()
      await picture('chat-header-monitor-open')
      await page.locator('[data-monitor-toggle]').first().click()
      await monitor.waitFor({ state: 'hidden' })
      const real = await picture('chat-header')
      await press('Hide sidebar')
      await look('chat, sidebar hidden')
      await press('Show sidebar')
      await page.getByLabel('Message').first().click()
      await page.keyboard.press(`${isWin ? 'Control' : 'Meta'}+d`)
      await page.locator('[data-pane-count="2"]').waitFor()
      await picture('split-view-header')
      await page.keyboard.press(`${isWin ? 'Control' : 'Meta'}+w`)
      await page.locator('[data-pane-count="1"]').waitFor()
      await page.locator('[data-chat-row] button').first().click()
      await page.locator('[data-worked]').first().waitFor()
      await page.locator('[data-terminal-toggle]').first().click()
      await look('chat with the terminal')
      await page.locator('[data-terminal-toggle]').first().click()
      for (const panel of ['Browser', 'Changes']) {
        await press('Side panel')
        await page.getByRole('menuitem', { name: panel }).first().click()
        await picture(`chat-header-${panel.toLowerCase()}-panel`)
        await press('Hide side panel')
      }
      await size(900, 700)
      await picture('chat-header-narrow')
      await size(1440, 900)
      await page.locator('[data-rail-item="inbox"]').click()
      await look('Needs you')
      await page.locator('[data-rail-item="skills"]').click()
      await picture('extensions-header')
      for (const tab of await page.locator('[data-extensions-tab]').all()) {
        await tab.click()
        await look(`Extensions > ${(await tab.innerText()).trim()}`)
      }
      await page.locator('[data-rail-item="more"]').click()
      await page.locator('[data-area-row]').first().waitFor()
      const areas = (await page.locator('[data-area-row]').evaluateAll((els) => els.map((e) => e.dataset.areaRow))).filter((id) => !/^(terminal|dots|home|inbox|skills)$/.test(id))
      await page.keyboard.press('Escape')
      for (const id of areas) {
        await openArea(page, id)
        await look(id)
      }
      const newDot = async (file) => {
        await page.keyboard.press(`${isWin ? 'Control' : 'Meta'}+2`)
        await page.locator('[data-dots-name]').waitFor()
        await look(`${file}, new dot`)
        await page.locator('[data-dots-name]').fill('Penny')
        await page.locator('[data-dots-create]').click()
        await page.locator('[data-dot-composer]').waitFor()
        await picture(file)
      }
      await newDot('dot-chat-header')
      await helm.quit()
      await helm.app.close().catch(() => undefined)
      await open('classic')
      for (const name of ['Extensions', 'Automations', 'Sites', 'Together', 'Knowledge']) {
        await page.getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
        if (name === 'Extensions') await picture('extensions-header-classic')
        else await look(`Classic layout, ${name}`)
      }
      await page.keyboard.press(`${isWin ? 'Control' : 'Meta'}+n`)
      await page.getByLabel('Message').first().fill('hello')
      await page.keyboard.press('Enter')
      await page.locator('[data-worked]').first().waitFor({ timeout: 40_000 })
      await picture('chat-header-classic')
      await helm.quit()
      await helm.app.close().catch(() => undefined)
      await open('codex', 'helm-outline')
      for (const id of ['skills', ...areas]) {
        await openArea(page, id)
        await look(`Outline look, ${id}`)
      }
      await newDot('dot-chat-header-outline')
      await page.locator('[data-dots-title-pill]').click()
      await page.getByRole('menuitem', { name: 'Activity and memory' }).click()
      await page.locator('[data-dot-panel]').waitFor()
      await picture('dot-details-header-outline')
      must(!covered.length, [...new Set(covered)].join('; '))
      return `${places} places (${areas.join(', ')} the chat's states, and the Classic and Outline looks); the nearest control, ${nearest.name}, ends ${nearest.gap} px before them (${real ? 'their place as Windows reports it' : "Windows' usual size: this hidden window reports none"})`
    })
    await helm?.quit().catch(() => undefined)
    await helm?.app.close().catch(() => undefined)
  }

  // ---------------------------------------------------------------- the Buddy
  if (want('buddy')) {
    let helm
    const page = () => helm.page
    /** The drawing really stands there; returns its pose. */
    const drawn = async (where) => {
      const el = page().locator(`${where} [data-buddy]`).first()
      await el.waitFor()
      const box = await el.boundingBox()
      must(box && box.width > 20 && (await el.evaluate((e) => !!e.firstElementChild?.shadowRoot?.querySelector('svg'))), `${where}: an empty place, ${JSON.stringify(box)}`)
      return el.getAttribute('data-buddy')
    }
    /** Shapes in the home card's drawing: the app icon has two, the test's own pack three. */
    const shapes = () => page().locator('[data-home-card] [data-buddy]').first().evaluate((e) => e.firstElementChild.shadowRoot.querySelectorAll('path, circle, rect, ellipse').length)
    const settings = async () => {
      await page().keyboard.press(`${isWin ? 'Control' : 'Meta'}+,`)
      await page().locator('[data-settings-nav] nav button', { hasText: /^\s*Appearance\s*$/ }).first().click()
      const row = page().locator('[data-setting="buddy-picture"]')
      await row.scrollIntoViewIfNeeded()
      return row
    }
    const goHome = async () => {
      await page().keyboard.press('Escape')
      await page().locator('[data-rail-item="home"]').click()
      await page().locator('[data-home-card]').waitFor()
    }
    const env = { HELM_FAKE_ENGINE: '1', HELM_TEST_FILES: join(root, 'build', 'icon.png') }
    await check('Buddy: a fresh Tinihero shows the hero on the home card from the first frame, in Needs you and in Settings', async () => {
      helm = await openHelm('hero', env)
      // Writes down whatever the card's square holds, each time the page changes, from before Helm starts.
      await page().addInitScript(() => {
        globalThis.__tile = []
        new MutationObserver(() => {
          const tile = document.querySelector('.home-card-tile')
          if (!tile) return
          const now = tile.querySelector('[data-buddy]') ? 'hero' : tile.querySelector('[data-helm-logo]') ? 'logo' : 'empty'
          if (globalThis.__tile.at(-1) !== now) globalThis.__tile.push(now)
        }).observe(document, { childList: true, subtree: true })
      })
      const poses = []
      for (const theme of ['light', 'dark']) {
        await helm.theme(theme)
        await page().reload()
        poses.push(await drawn('[data-home-card]'))
        const seen = await page().evaluate(() => globalThis.__tile)
        must(seen.join() === 'hero', `the card showed: ${seen.join(', then ')}`)
        must((await page().locator('.home-card-stamp [data-helm-logo]').count()) === 1, 'the postmark lost its logo')
        await sleep(700)
        await helm.picture(`hero-home-${theme}`)
      }
      must((await shapes()) === 2, 'not the hero')
      await page().locator('[data-rail-item="inbox"]').click()
      const inbox = await drawn('[data-attention-empty]')
      await sleep(700)
      await helm.picture('hero-needs-you')
      const row = await settings()
      await row.getByText('You see Tinihero’s buddy').waitFor()
      await drawn('[data-setting="buddy-picture"]')
      must((await row.getByRole('button', { name: 'Remove' }).count()) === 0, 'the built-in hero offers Remove')
      await helm.picture('hero-settings')
      return `${poses[0]} on home, ${inbox} in Needs you`
    })
    await check('Buddy: the user\'s own picture wins over the hero, and removing it brings the hero back', async () => {
      const row = page().locator('[data-setting="buddy-picture"]')
      await row.getByRole('button', { name: /choose/i }).first().click()
      const file = join(helm.dir, 'profile', 'buddy.png')
      await until(() => existsSync(file), 10_000, 'the picture was not kept')
      await row.getByText('You see your own picture').waitFor()
      await goHome()
      const img = page().locator('[data-home-card] img[data-buddy-picture]')
      await img.waitFor()
      must(await img.evaluate((e) => e.naturalWidth > 0), 'the picture does not draw')
      must((await page().locator('[data-home-card] [data-buddy]').count()) === 0, 'the hero is still there')
      await helm.picture('buddy-own-picture')
      await (await settings()).getByRole('button', { name: 'Remove' }).click()
      await until(() => !existsSync(file), 10_000, 'the picture is still there after Remove')
      await goHome()
      await drawn('[data-home-card]')
    })
    await helm?.quit().catch(() => undefined)
    await helm?.app.close().catch(() => undefined)
    helm = undefined
    await check('Buddy: a pack in the profile wins over the hero on the home card, in Needs you and in Settings, and removing it brings the hero back', async () => {
      const body = (extra) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#112233"/><circle cx="38" cy="45" r="6" fill="#ffffff"/><circle cx="62" cy="45" r="6" fill="#ffffff"/>${extra}</svg>`
      helm = await openHelm('buddy', env, (dir) => {
        const pack = join(dir, 'profile', 'buddy')
        mkdirSync(pack, { recursive: true })
        writeFileSync(join(pack, 'pack.json'), JSON.stringify({ name: 'Pebble', default: 'hello', colors: { '#112233': 'surface', '#ffffff': 'light' }, box: [10, 10, 80, 80], poses: { hello: 'hello.svg', inbox: 'inbox.svg' } }))
        writeFileSync(join(pack, 'hello.svg'), body(''))
        writeFileSync(join(pack, 'inbox.svg'), body('<rect x="35" y="65" width="30" height="8" fill="#ffffff"/>'))
      })
      const home = await drawn('[data-home-card]')
      must((await shapes()) === 3, 'not their own drawing')
      await helm.picture('buddy-home')
      await page().locator('[data-rail-item="inbox"]').click()
      const inbox = await drawn('[data-attention-empty]')
      await helm.picture('buddy-needs-you')
      const row = await settings()
      await row.getByText('Pebble, 2 poses').waitFor()
      await row.getByRole('button', { name: 'Remove' }).click()
      await until(() => !existsSync(join(helm.dir, 'profile', 'buddy')), 10_000, 'the pack folder is still there after Remove')
      await row.getByText('You see Tinihero’s buddy').waitFor()
      await goHome()
      await drawn('[data-home-card]')
      must((await shapes()) === 2, 'the hero did not come back')
      return `${home} on home, ${inbox} in Needs you`
    })
    await helm?.quit().catch(() => undefined)
    await helm?.app.close().catch(() => undefined)
  }

  // ---------------------------------------------------------------- Sites, with its picture
  if (want('sites-page')) {
    let helm
    await check('Sites page: a site on this computer shows with a real picture of its page', async () => {
      helm = await openHelm('sites-page', { HELM_FAKE_ENGINE: '1' })
      const { page } = helm
      await addWorkspace(page)
      await page.locator('[data-workspace]').first().waitFor()
      await page.locator('[data-rail-item="sites"]').click()
      const card = page.locator('[data-site]').first()
      await card.waitFor()
      const img = card.locator('[data-site-picture="page"] img')
      await img.waitFor({ timeout: 40_000 })
      const size = await img.evaluate((e) => [e.naturalWidth, e.naturalHeight])
      must(size[0] > 200 && size[1] > 100, `picture ${size.join(' x ')}`)
      for (const t of ['light', 'dark']) {
        await helm.theme(t)
        if (!(await card.isVisible())) await page.locator('[data-rail-item="sites"]').click()
        await img.waitFor({ timeout: 40_000 })
        await helm.picture(`sites-page-${t}`)
      }
      return `picture ${size.join(' x ')}`
    })
    await helm?.quit().catch(() => undefined)
    await helm?.app.close().catch(() => undefined)
  }

  // ---------------------------------------------------------------- the real Claude Code and Helm's connectors
  if (want('claude-code')) {
    const dir = join(scratch, 'claude-code')
    mkdirSync(join(dir, 'home'), { recursive: true })
    const log = join(logs, 'claude-code.log')
    writeFileSync(log, '')
    const note = (s) => writeFileSync(log, `${s}\n`, { flag: 'a' })
    let claude
    const have = await check(`Claude Code ${CLAUDE_CODE}: the real program installs and starts`, async () => {
      const given = process.argv.find((a) => a.startsWith('--claude='))?.slice(9)
      if (given) claude = given
      else {
        const r = spawnSync(`npm install --no-audit --no-fund --prefix "${dir}" @anthropic-ai/claude-code@${CLAUDE_CODE}`, { shell: true, encoding: 'utf8', timeout: 240_000, windowsHide: true })
        must(r.status === 0, `npm: ${r.stderr}`)
        const pkg = join(dir, 'node_modules', '@anthropic-ai', 'claude-code')
        const bin = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).bin
        claude = join(pkg, typeof bin === 'string' ? bin : bin.claude)
      }
      const v = spawnSync(claude, ['--version'], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { ...process.env, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') } })
      must(/Claude Code/.test(v.stdout ?? ''), `${claude}: ${v.error?.message ?? v.stderr}`)
      return v.stdout.trim()
    })
    if (have) {
      const api = await startFakeAnthropic()
      const remote = await startFakeRemoteMcp({ auth: 'key', key: 'helper-token-123', tools: ['echo'] })
      const jiti = createJiti(import.meta.url, { alias: { '@shared': join(root, 'src/shared') } })
      const { HeadersEndpoint, headersHelperCommand } = await jiti.import(join(root, 'src/main/connectors/headers.ts'))
      const endpoint = new HeadersEndpoint(async () => ({ Authorization: 'Bearer helper-token-123' }))
      await endpoint.start()
      const { file } = endpoint.grant({ signedin: remote.url, macform: remote.url }, join(dir, 'headers-run'))
      const files = dev ? root : join(dirname(exe), 'resources', 'app.asar.unpacked')
      const runner = { node: exe, script: join(files, 'src', 'main', 'connectors', 'bin', 'helm-mcp-headers.mjs') }
      const bin = join(dir, 'with space')
      mkdirSync(bin, { recursive: true })
      nodeProgram(bin, 'fake-npx', fakeMcp, ['--tools=hello'])
      // Which shell runs a headersHelper: each one fills in its own of these three.
      const seen = join(dir, 'shell.txt')
      const probe = join(dir, 'probe.mjs')
      writeFileSync(probe, `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], process.argv.slice(3).join(' ~ ')); process.stdout.write(JSON.stringify({ Authorization: 'Bearer helper-token-123' }))`)
      const f = (p) => p.replaceAll('\\', '/')
      const config = join(dir, 'mcp.json')
      writeFileSync(config, JSON.stringify({ mcpServers: {
        signedin: { type: 'http', url: remote.url, headersHelper: headersHelperCommand(file, runner) },
        macform: { type: 'http', url: remote.url, headersHelper: headersHelperCommand(file, runner, false) },
        shell: { type: 'http', url: remote.url, headersHelper: `"${f(process.execPath)}" "${f(probe)}" "${f(seen)}" "cmd:%OS%" "sh:$0" "ps:$env:OS"` },
        program: { type: 'stdio', command: 'fake-npx', args: [] }
      } }))
      const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')) // Windows spells it Path
      const env = { ...base, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home'), PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-local-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' }
      for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_|ANTHROPIC_AUTH|HELM_)/.test(k) && k !== 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC') delete env[k]
      const ask = (server, tool) =>
        new Promise((done) => {
          const args = ['-p', '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', config, '--disable-slash-commands', '--tools', 'Read,ToolSearch', '--permission-mode', 'bypassPermissions', '--model', 'claude-haiku-4-5', `call-tool mcp__${server}__${tool} {"q":"hi"}`]
          const c = spawn(claude, args, { env, cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
          let said = ''
          c.stdout.on('data', (d) => (said += d))
          c.stderr.on('data', (d) => (said += d))
          const timer = setTimeout(() => c.kill(), 90_000)
          c.on('exit', (code) => {
            clearTimeout(timer)
            note(`${server}: exit ${code}\n${said}`)
            done(said)
          })
        })
      // Side by side: each is its own Claude Code.
      const [signedin, macform, , program] = await Promise.all([ask('signedin', 'echo'), ask('macform', 'echo'), ask('shell', 'echo'), ask('program', 'hello')])
      const shell = existsSync(seen) ? readFileSync(seen, 'utf8') : 'the helper never ran'
      note(`shell: ${shell}`)
      await check("Connectors in the real Claude Code: a signed-in one gets its sign-in from Tinihero's helper", async () => {
        must(/fake-remote echo answered/.test(signedin), `no answer: ${signedin.slice(0, 400)}; shell: ${shell}`)
        return `shell: ${shell}; the Mac's form of the command here: ${/fake-remote echo answered/.test(macform) ? 'works' : 'does not work'}`
      })
      await check('Connectors in the real Claude Code: a program started by its short name, like npx', async () => {
        must(/hello/.test(program) && !/not (?:found|available)|No such tool/i.test(program), `no answer: ${program.slice(0, 400)}`)
        return program.match(/"result":"([^"]{0,120})/)?.[1]
      })
      endpoint.stop()
      api.close()
      await remote.close()
    }
  }

  // ---------------------------------------------------------------- your own Chrome
  if (want('chrome')) {
    await check('Control your Chrome: Tinihero for Chrome in a throwaway Chrome reads, types, clicks, and Stop stops it', async () => {
      const shots = join(out, 'test-pictures', 'chrome')
      // Not through safe-run (see the script): its Chrome is headless, on a temporary profile.
      const r = spawnSync(process.execPath, ['scripts/e2e-chrome-control.mjs', `--shots=${shots}`], { cwd: root, encoding: 'utf8', timeout: 150_000, windowsHide: true })
      writeFileSync(join(logs, 'chrome.log'), `${r.stdout}\n${r.stderr}`)
      must(r.status === 0 && /^PASS/m.test(r.stdout), `${r.error?.message ?? `exit ${r.status}`}: ${`${r.stdout}${r.stderr}`.trim().split('\n').slice(-6).join(' | ')}`)
      return r.stdout.match(/connected: .*/)?.[0]
    })
  }

  // ---------------------------------------------------------------- the unit tests of these parts, on this system
  if (want('rest-units')) {
    await check('Unit tests of connectors, memory, files, the Buddy and the skill market', async () => {
      const r = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'config/vitest.config.mts', '--maxWorkers=2', 'src/main/connectors', 'src/main/memory', 'src/main/documents', 'src/main/buddy', 'src/main/skills', 'src/main/chrome', 'src/main/hidden-app'], { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true })
      const text = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
      const left = isWin ? spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -match 'fake-mcp|fake-npx' } | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.CommandLine }"], { encoding: 'utf8', timeout: 30_000, windowsHide: true }).stdout : ''
      writeFileSync(join(logs, 'rest-units.log'), `${text}\nstill running after the tests: ${left.trim() || 'nothing'}\n`)
      const failed = [...new Set([...text.matchAll(/^\s*FAIL\s+(.+)$/gm)].map((m) => m[1].trim()))]
      must(r.status === 0, `${failed.length} failed: ${failed.join(' || ').slice(0, 1500) || text.slice(-600)}`)
      return text.match(/^\s*Tests\s+.*$/m)?.[0].trim()
    })
  }
}
