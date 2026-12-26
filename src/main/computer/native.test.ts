/**
 * The real native helper (Tinihero Computer.app, committed in build/computer), Mac only.
 * Nothing here touches an app: the tree walker and the diff run on JSON fixtures
 * (`--compact-fixture` / `--diff-fixture`), and `perms` only reads.
 */
import { readable } from './looks'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { HELPERS, sourceHash } from '../../../scripts/computer/source-hash.mjs'

const ROOT = resolve(__dirname, '..', '..', '..')
const { app: APP_NAME, exe: EXE_NAME, id: BUNDLE_ID } = HELPERS.helm
const APP = join(ROOT, 'build', 'computer', APP_NAME)
const EXE = join(APP, 'Contents', 'MacOS', EXE_NAME)
const mac = process.platform === 'darwin' && existsSync(EXE)

const TOOLS = join(ROOT, 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')
/** The walker's two ports: both must print the same list for the same tree. */
const WALKERS: [string, string, string[]][] = [...(mac ? [['the Swift helper', EXE, []] as [string, string, string[]]] : []), ...(existsSync(TOOLS) ? [['helm-tools', TOOLS, ['computer']] as [string, string, string[]]] : [])]
let walker: [string, string[]] = [EXE, []]

function fixture(mode: '--compact-fixture' | '--diff-fixture', input: object): string {
  const r = spawnSync(walker[0], [...walker[1], mode], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, HELM_COMPUTER_NO_DISCLAIM: '1' }, windowsHide: true })
  return (JSON.parse(r.stdout) as { text: string }).text
}

const f = (x: number, y: number, w: number, h: number) => [x, y, w, h]

describe('the helper never moves the user\'s pointer (source check; npm run e2e:pointer proves it on real events)', () => {
  const source = readFileSync(join(ROOT, 'src/main/computer/native/act.swift'), 'utf8').replace(/\/\/.*$/gm, '')
  const fns = source.split(/\n(?=func )/)
  const named = (n: string) => fns.find((f) => f.startsWith(`func ${n}(`)) ?? ''
  it('a mouse event only reaches the system stream in the last resort', () => {
    const offenders = fns.filter((f) => /\.post\(tap:/.test(f) && /mouseEventSource/.test(f)).map((f) => /^func (\w+)/.exec(f)?.[1])
    expect(offenders).toEqual(['realClick'])
    expect(named('realClick')).toContain('withPointerAt')
  })
  it('the pointer is only ever warped in one place, which puts it back and can be switched off for tests', () => {
    expect(fns.filter((f) => f.includes('CGWarpMouseCursorPosition')).map((f) => /^func (\w+)/.exec(f)?.[1])).toEqual(['withPointerAt'])
    const f = named('withPointerAt')
    expect(f).toContain('HELM_COMPUTER_NO_WARP')
    expect(f.lastIndexOf('CGAssociateMouseAndMouseCursorPosition(1)')).toBeGreaterThan(f.lastIndexOf('CGWarpMouseCursorPosition(home)'))
  })
  it('a text field is never "confirmed" by a click (that is Return)', () => {
    const f = named('clickByAX')
    expect(f.indexOf('kAXFocusedAttribute')).toBeLessThan(f.indexOf('kAXConfirmAction'))
  })
  it('the pointer goes home only after the click had time to arrive (else it could be left at the click)', () => {
    const f = named('withPointerAt')
    expect(f.indexOf('usleep(')).toBeGreaterThan(f.indexOf('post()'))
    expect(f.indexOf('usleep(')).toBeLessThan(f.indexOf('CGWarpMouseCursorPosition(home)'))
  })
})

describe('why a click sent to an app can turn into a hover', () => {
  const act = readFileSync(join(ROOT, 'src/main/computer/native/act.swift'), 'utf8').replace(/\/\/.*$/gm, '')
  const main = readFileSync(join(ROOT, 'src/main/computer/native/main.swift'), 'utf8').replace(/\/\/.*$/gm, '')
  const fn = (src: string, n: string) => src.split(/\n(?=func )/).find((f) => f.startsWith(`func ${n}(`)) ?? ''
  it('only opening may tolerate unconfirmed activation, never typing or sending keys', () => {
    const input = fn(act, 'runAction').split('case "type":')[1]!.split('case "scroll":')[0]!
    expect(input).not.toContain('launching: true')
    expect(input).toContain('try activate(k.pid, job: job)')
    expect(input.match(/try activate\(t.pid, job: job\)/g)).toHaveLength(2)
    expect(input).toMatch(/try checkKeyboard\(target\?\.pid\)\s+try pressKey/)
    expect(fn(act, 'typeText')).toContain('try checkKeyboard(expected)')
    expect(fn(act, 'checkKeyboard')).toContain('CGSSessionScreenIsLocked')
    expect(fn(act, 'checkKeyboard')).toContain('frontPid() != expected')
  })
  it('every click gives its window the keyboard first, and says whether it had it', () => {
    const f = fn(act, 'deliverClick')
    expect(f.indexOf('makeKey(')).toBeGreaterThan(-1)
    expect(f.indexOf('makeKey(')).toBeLessThan(f.indexOf('clickInApp('))
    expect(f.indexOf('makeKey(')).toBeLessThan(f.indexOf('realClick('))
    expect(f.match(/noteClick\([^)]*key: key\)/g)).toHaveLength(2)
  })
  it('a real click never lands in another app: the spot must belong to the app first', () => {
    const f = fn(act, 'deliverClick')
    expect(f.indexOf('processAt(p)')).toBeGreaterThan(-1)
    expect(f.indexOf('processAt(p)')).toBeLessThan(f.indexOf('realClick('))
    expect(f).toContain('Nothing was clicked.')
  })
  it('"has the keyboard" needs both: the app is the active one AND the window is its focused one', () => {
    const f = fn(act, 'hasKeyboard')
    expect(f).toContain('kAXFocusedAttribute')
    expect(f).toContain('kAXFrontmostAttribute')
    expect(f).toContain('focused && active')
  })
  it('the tests can never take the user\'s keyboard: no window is brought forward under HELM_COMPUTER_NO_ACTIVATE', () => {
    const f = fn(act, 'makeKey')
    expect(f.indexOf('HELM_COMPUTER_NO_ACTIVATE')).toBeGreaterThan(-1)
    expect(f.indexOf('HELM_COMPUTER_NO_ACTIVATE')).toBeLessThan(f.indexOf('kAXRaiseAction'))
    expect(f.indexOf('HELM_COMPUTER_NO_ACTIVATE')).toBeLessThan(f.indexOf('kAXFrontmostAttribute'))
  })
  it('the helper keeps its list of apps current: a run loop, turned before every command (never dispatchMain)', () => {
    expect(main).not.toContain('dispatchMain()')
    expect(fn(main, 'serve')).toContain('RunLoop.main.run(')
    expect(fn(main, 'serve').indexOf('refreshApps()')).toBeLessThan(fn(main, 'serve').indexOf('try handle(req'))
    expect(fn(act, 'activate')).toContain('refreshApps()')
  })
  it('the window an event is aimed at comes from the windows on screen first (front to back)', () => {
    const f = fn(act, 'windowOf')
    expect(f.indexOf('.optionOnScreenOnly')).toBeGreaterThan(-1)
    expect(f.indexOf('.optionOnScreenOnly')).toBeLessThan(f.indexOf('.optionAll'))
  })
})

it.runIf(mac)('filters static frames and small pixel noise, including padded odd-width buffers', () => {
  const output = execFileSync(EXE, ['--frame-fixture'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  expect(JSON.parse(output).emitted).toEqual([true, false, false, false, true, false])
})

describe('the committed helper app', () => {
  it('shows people the new name everywhere', () => {
    const plist = readFileSync(join(APP, 'Contents', 'Info.plist'), 'utf8')
    expect(plist.match(/<string>Tinihero Computer<\/string>/g)).toHaveLength(2)
    expect(plist).not.toMatch(/\bHelm\b/)
  })
  it('was built from the Swift sources in the repo (else: npm run computer:build)', () => {
    expect(readFileSync(join(ROOT, 'build', 'computer', 'source.sha256'), 'utf8').trim()).toBe(sourceHash(ROOT))
  })
  it('is its own app: bundle id, no Dock icon, cdhash recorded', () => {
    const plist = readFileSync(join(APP, 'Contents', 'Info.plist'), 'utf8')
    expect(plist).toContain(`<string>${BUNDLE_ID}</string>`)
    expect(plist).toMatch(/<key>LSUIElement<\/key>\s*<true\/>/)
    expect(readFileSync(join(ROOT, 'build', 'computer', 'cdhash.txt'), 'utf8').trim()).toMatch(/^[0-9a-f]{40}$/)
  })
  it.runIf(mac)('is signed with the recorded cdhash, for both Mac chips', () => {
    const info = execFileSync('/bin/sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', APP], { encoding: 'utf8' })
    expect(/CDHash=([0-9a-f]+)/.exec(info)?.[1]).toBe(readFileSync(join(ROOT, 'build', 'computer', 'cdhash.txt'), 'utf8').trim())
    expect(info).toContain(`Identifier=${BUNDLE_ID}`)
    expect(execFileSync('lipo', ['-archs', EXE], { encoding: 'utf8' }).trim().split(' ').sort()).toEqual(['arm64', 'x86_64'])
  })
})

describe.each(WALKERS)('tree compaction on fixtures: %s', (_name, exe, args) => {
  beforeAll(() => {
    walker = [exe, args]
  })
  it('sends the words of cut texts beside the list when asked, and leaves the list as it is', () => {
    const words = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ')
    const secret = 'correct horse '.repeat(20)
    const root = { id: 'w', role: 'AXWindow', title: 'Page', frame: f(0, 0, 800, 600), children: [
      { id: 't1', role: 'AXStaticText', value: words, frame: f(0, 0, 800, 100) },
      { id: 't2', role: 'AXStaticText', value: 'Short', frame: f(0, 100, 800, 20) },
      { id: 'h1', role: 'AXHeading', title: words.slice(0, 200), frame: f(0, 120, 800, 20) },
      { id: 'b1', role: 'AXButton', title: words.slice(0, 200), frame: f(0, 140, 100, 20) },
      { id: 'l1', role: 'AXLink', title: words.slice(0, 200), frame: f(0, 160, 100, 20) },
      { id: 'r1', role: 'AXRow', frame: f(0, 180, 800, 20), children: [{ id: 'rt', role: 'AXStaticText', value: words.slice(0, 200), frame: f(0, 180, 800, 20) }] },
      { id: 'f1', role: 'AXTextField', value: words.slice(0, 200), frame: f(0, 200, 800, 20) },
      { id: 'p1', role: 'AXTextArea', subrole: 'AXSecureTextField', value: secret, title: secret, frame: f(0, 220, 800, 20) },
      { id: 'a1', role: 'AXTextArea', value: words, visibleFrom: 2000, frame: f(0, 240, 800, 200) }
    ] }
    const run = (input: object) => JSON.parse(spawnSync(walker[0], [...walker[1], '--compact-fixture'], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, HELM_COMPUTER_NO_DISCLAIM: '1' } }).stdout) as { text: string; whole?: { id: string; text: string; before?: true; after?: true }[] }
    const plain = run({ root }), asked = run({ root, whole: true })
    expect(plain).not.toHaveProperty('whole')
    expect(asked.text).toBe(plain.text)
    expect(asked.whole?.map(t => [t.id, t.text.length, t.before, t.after])).toEqual([['t1', 4000, undefined, true], ['h1', 200, undefined, undefined], ['a1', 4000, true, true]])
    expect(asked.whole![0]!.text).toBe(words.slice(0, 4000))
    expect(asked.whole![2]!.text).toBe(words.slice(1800, 5800))
    expect(JSON.stringify(asked)).not.toContain('correct horse correct horse correct horse correct horse correct horse correct horse correct')
    // All together at most 16,000.
    const many = run({ root: { ...root, children: Array.from({ length: 9 }, (_, i) => ({ id: 't' + i, role: 'AXStaticText', value: words, frame: f(0, i * 20, 800, 20) })) }, whole: true })
    expect(many.whole!.reduce((sum, t) => sum + t.text.length, 0)).toBe(16_000)
    const emoji = run({ root: { ...root, children: [{ id: 'e', role: 'AXStaticText', value: 'a' + '👩‍👩‍👧'.repeat(900), frame: f(0, 0, 800, 20) }] }, whole: true })
    expect(encodeURIComponent(emoji.whole![0]!.text)).toContain('%F0') // throws on half a character
  })
  it('flattens groups, drops scroll bars, offscreen and zero-size things, labels rows from their cells, hides password values', () => {
    const text = fixture('--compact-fixture', {
      root: {
        id: 'w', role: 'AXWindow', title: 'Downloads', frame: f(0, 0, 800, 600), children: [
          { id: 'tb', role: 'AXToolbar', frame: f(0, 0, 800, 40), children: [{ id: 'b1', role: 'AXButton', desc: 'Back', frame: f(10, 5, 30, 30) }, { id: 'g1', role: 'AXGroup', frame: f(50, 5, 100, 30), children: [{ id: 'b2', role: 'AXButton', title: 'Share', frame: f(50, 5, 30, 30) }] }] },
          { id: 'sa', role: 'AXScrollArea', frame: f(0, 40, 800, 500), children: [
            { id: 'ol', role: 'AXOutline', desc: 'Files', frame: f(0, 40, 800, 2000), children: [], visible: [
              { id: 'r1', role: 'AXRow', frame: f(0, 40, 800, 20), selected: true, children: [{ id: 'c1', role: 'AXCell', frame: f(0, 40, 400, 20), children: [{ id: 't1', role: 'AXTextField', value: 'report.pdf', frame: f(0, 40, 200, 20) }] }, { id: 'c2', role: 'AXCell', frame: f(400, 40, 400, 20), children: [{ id: 't2', role: 'AXStaticText', value: 'Today', frame: f(400, 40, 100, 20) }] }] },
              { id: 'r2', role: 'AXRow', frame: f(0, 60, 800, 20), children: [{ id: 't3', role: 'AXStaticText', value: 'notes.txt', frame: f(0, 60, 200, 20) }] }
            ] },
            { id: 'off', role: 'AXButton', title: 'Offscreen', frame: f(0, 900, 50, 20) },
            { id: 'sb', role: 'AXScrollBar', frame: f(790, 40, 10, 500) }
          ] },
          { id: 'pw', role: 'AXTextField', subrole: 'AXSecureTextField', desc: 'Password', value: 'secret', frame: f(10, 560, 200, 20) },
          { id: 'cb', role: 'AXCheckBox', title: 'Show hidden', num: 1, frame: f(300, 560, 100, 20) },
          { id: 'q', role: 'AXTextField', desc: 'Search', frame: f(420, 560, 100, 20), focused: true },
          { id: 'tx', role: 'AXStaticText', value: '2 items', frame: f(600, 560, 100, 20) },
          { id: 'zz', role: 'AXGroup', frame: f(0, 0, 0, 0) }
        ]
      }
    })
    expect(text).toBe(
      [
        'Fixture · window "Downloads" · focused q',
        'tb toolbar',
        '  b1 button "Back"',
        '  b2 button "Share"',
        'ol outline "Files"',
        '  r1 row "report.pdf · Today" selected',
        '  r2 row "notes.txt"',
        'pw password "Password" (password field)',
        'cb checkbox "Show hidden" on',
        'q textfield "Search" = "" focused',
        'tx text "2 items"'
      ].join('\n')
    )
    expect(text).not.toContain('secret')
  })

  it('menus: no separators, items under their menu; a long list is cut with a note', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'AXMenuItem', title: `Item ${i}`, frame: f(0, 0, 0, 0) }))
    const text = fixture('--compact-fixture', {
      max_nodes: 20,
      root: { id: 'mb', role: 'AXMenuBar', frame: f(0, 0, 800, 24), children: [{ id: 'file', role: 'AXMenuBarItem', title: 'File', frame: f(0, 0, 40, 24), children: [{ id: 'menu', role: 'AXMenu', frame: f(0, 0, 0, 0), children: [{ id: 'sep', role: 'AXMenuItem', frame: f(0, 0, 0, 0) }, ...items] }] }] }
    })
    expect(text.split('\n').slice(1, 4)).toEqual(['mb menubar', '  file menu "File"', '    m0 menuitem "Item 0"'])
    expect(text).not.toContain('sep')
    expect(text).toMatch(/… more not shown \(list cut at 20 items/)
  })

  it('every way it leaves text out is recognised, so a picture is taken instead (looks.ts)', () => {
    const tree = (children: object[], more: object = {}) => fixture('--compact-fixture', { ...more, root: { id: 'w', role: 'AXWindow', title: 'x', frame: f(0, 0, 400, 400), children } })
    const area = (value: string) => [{ id: 'e1', role: 'AXTextArea', desc: 'shell', value, frame: f(0, 0, 300, 300) }]
    const text = (value: string) => [{ id: 'e1', role: 'AXStaticText', value, frame: f(0, 0, 300, 20) }]
    const row = (...cells: string[]) => [{ id: 'e1', role: 'AXRow', frame: f(0, 0, 300, 20), children: cells.map((c, i) => ({ id: 'e' + (i + 2), role: 'AXCell', frame: f(i * 50, 0, 50, 20), children: [{ id: 'e' + (i + 20), role: 'AXStaticText', value: c, frame: f(i * 50, 0, 50, 20) }] })) }]
    expect(readable(tree(area('a'.repeat(120))))).toBe(true)
    expect(readable(tree(area('a'.repeat(121))))).toBe(false)
    expect(readable(tree(area('line "one"\n\\'.repeat(30))))).toBe(false)
    expect(readable(tree(area('👩‍💻'.repeat(121))))).toBe(false)
    expect(readable(tree(area('')))).toBe(false)
    expect(readable(tree(text('a'.repeat(80))))).toBe(true)
    expect(readable(tree(text('a'.repeat(81))))).toBe(false)
    expect(readable(tree(row('report.pdf', '120 KB')))).toBe(true)
    const wide = tree(row('Invoice 12', 'Paid', '3 Dec', '1,200'))
    expect(wide).not.toContain('1,200')
    expect(readable(wide)).toBe(false)
    expect(readable(tree(Array.from({ length: 40 }, (_, i) => ({ ...text('Order ' + i)[0], id: 'e' + i })), { max_nodes: 20 }))).toBe(false)
  })

  it('what changed: new sheet with its buttons, a changed value, what is gone, the focus', () => {
    const win = (children: object[]) => ({ id: 'w', role: 'AXWindow', title: 'Untitled', frame: f(0, 0, 400, 400), children })
    const text = fixture('--diff-fixture', {
      before: win([{ id: 'b', role: 'AXButton', title: 'Bold', frame: f(0, 0, 10, 10) }, { id: 'doc', role: 'AXTextArea', desc: 'Document', value: '', frame: f(0, 20, 300, 300) }]),
      after: win([
        { id: 'doc', role: 'AXTextArea', desc: 'Document', value: 'Hello', frame: f(0, 20, 300, 300) },
        { id: 's', role: 'AXSheet', desc: 'Save', frame: f(50, 50, 200, 100), children: [{ id: 'name', role: 'AXTextField', desc: 'Save As', value: 'Untitled', focused: true, frame: f(60, 60, 100, 20) }, { id: 'ok', role: 'AXButton', title: 'Save', frame: f(60, 90, 50, 20) }] }
      ])
    })
    expect(text).toBe(
      [
        'New (3):',
        '  s sheet "Save"',
        '    name textfield "Save As" = "Untitled" focused',
        '    ok button "Save"',
        'Changed:',
        '  doc textarea "Document" = "Hello"   (was: textarea "Document" = "")',
        'Gone (1): b button "Bold"',
        'Focus: name textfield "Save As" = "Untitled" focused'
      ].join('\n')
    )
    expect(fixture('--diff-fixture', { before: win([]), after: win([]) })).toBe('Nothing changed on screen.')
  })
})

describe.runIf(mac)('permissions belong to Tinihero Computer, not to whoever started it', () => {
  it('perms reads only; started normally it is its own responsible process', () => {
    const r = spawnSync(EXE, [], { input: '{"id":1,"cmd":"perms"}\n', encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, timeout: 10_000 })
    const answer = r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id?: number; ok?: boolean; result?: { responsible: string; bundleId: string } })
      .find((m) => m.id === 1)
    expect(answer?.ok).toBe(true)
    expect(answer?.result?.bundleId).toBe(BUNDLE_ID)
    expect(answer?.result?.responsible).toBe('self')
  })
})

it.runIf(mac)('a short action snapshot never reports the hidden tail as removed', () => {
  const root = { role: 'AXWindow', children: Array.from({ length: 95 }, (_, i) =>
    ({ role: 'AXButton', id: 'e' + i, title: 'Control ' + i })) }
  const input = JSON.stringify({ before: root, after: root, max_nodes: 80 })
  const raw = execFileSync(EXE, ['--diff-fixture'], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  expect(JSON.parse(raw).text).toBe('Partial view. Read the tree again.')
})

describe.runIf(mac)('v5 input and watch limits on synthetic fields (no event posted)', () => {
  it('classifies every input kind and rejects movement, releases, Escape and events made or marked by Tinihero', () => {
    const input = [
      { type: 1 }, { type: 3 }, { type: 25 }, { type: 22 }, { type: 10 },
      { type: 6 }, { type: 7 }, { type: 27 },
      { type: 5 }, { type: 2 }, { type: 11 }, { type: 10, escape: true },
      ...[1, 3, 10, 22].flatMap(type => [{ type, mark: 0x48454c4d }, { type, self: true }])
    ]
    const result = spawnSync(EXE, ['--input-fixture'], { input: JSON.stringify(input), encoding: 'utf8', timeout: 5000 })
    expect(JSON.parse(result.stdout).kinds).toEqual(['click', 'click', 'click', 'scroll', 'key', 'drag', 'drag', 'drag', ...Array(12).fill(null)])
  })

  it('bounds large multibyte summaries and hides a secure field even in a row label', () => {
    const fields = Array.from({ length: 15 }, (_, i) => ({ id: 'f' + i, role: 'AXStaticText', value: 'あ'.repeat(75) }))
    const row = { id: 'r', role: 'AXRow', children: [{ id: 'secret', role: 'AXTextField', subrole: 'AXSecureTextField', value: 'hidden value' }] }
    const input = { watch: true, before: { role: 'AXWindow' }, after: { role: 'AXWindow', children: [row, ...fields] } }
    const result = spawnSync(EXE, ['--diff-fixture'], { input: JSON.stringify(input), encoding: 'utf8', timeout: 5000 })
    const { text } = JSON.parse(result.stdout)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048)
    expect(text).toContain('more changes')
    expect(text).not.toContain('hidden value')
  })
})

describe.runIf(mac)('pointer hit testing with synthetic accessibility and window records', () => {
  const display = { X: -2560, Y: 120, Width: 2560, Height: 1440 }
  const panel = { X: -1800, Y: 320, Width: 500, Height: 350 }
  const window = (pid: number, layer: number, bounds = display) => ({
    kCGWindowOwnerPID: pid, kCGWindowLayer: layer, kCGWindowBounds: bounds, kCGWindowAlpha: 1
  })
  const dock = window(1, 20)
  const target = window(2, 0)
  const unavailable = { error: -25208 }
  function hit(windows: object[], hits: object[] = [unavailable, unavailable], screen: object | null = display) {
    const bundles = { 1: 'com.apple.dock', 2: 'test.target', 3: 'test.other',
      4: 'com.apple.WindowManager', 5: 'com.apple.WindowServer' }
    const r = spawnSync(EXE, ['--hit-test-fixture'], {
      input: JSON.stringify({ x: -1600, y: 450, windows, hits, display: screen, bundles }),
      encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HELM_COMPUTER_NO_WARP: '1' }, timeout: 3000
    })
    expect(r.status, r.stderr).toBe(0)
    return JSON.parse(r.stdout)
  }
  it('looks past a full-display Dock layer after two unavailable web hits', () => {
    expect(hit([dock, target])).toMatchObject({ calls: 2, owner: 2 })
    expect(hit([window(4, 8), window(5, 23), target])).toMatchObject({ calls: 2, owner: 2 })
  })
  it('keeps real windows and dialogs in front, including a full-screen third-party window', () => {
    expect(hit([dock, window(3, 0, panel), target]).owner).toBe(3)
    expect(hit([window(3, 20), target]).owner).toBe(3)
    expect(hit([window(1, 20, panel), target]).owner).toBe(1)
    expect(hit([window(1, 0), target]).owner).toBe(1)
    expect(hit([dock, target], undefined, null).owner).toBe(1)
  })
  it('retries once on a transient failure and respects the first successful AX answer', () => {
    expect(hit([target], [{ error: -25204 }, { pid: 3 }])).toMatchObject({ calls: 2, owner: 3 })
    expect(hit([target], [unavailable, { pid: 3 }])).toMatchObject({ calls: 2, owner: 3 })
    expect(hit([target], [{ pid: 3 }])).toMatchObject({ calls: 1, owner: 3 })
    expect(hit([target], [{ error: -25201 }])).toMatchObject({ calls: 1, owner: 2 })
  })
})

describe.runIf(mac)('v7 form facts and private typing on fixture apps', () => {
  const secret = 'fixture-only-' + 'sample!123'
  const host = { host: 'example.test' }
  const bundle = { bundle: 'test.native' }
  const root = (url: string | null, password = true) => {
    const children = [
      { role: 'AXTextField', title: 'Email', id: 'e2', required: true, name: 'username', placeholder: 'Work email' },
      { role: 'AXTextField', subrole: password ? 'AXSecureTextField' : '', title: 'Sign in', id: 'e3',
        name: 'login-pass', focused: true, ...(password ? { value: secret } : {}) },
      { role: 'AXGroup', id: 'e4', frame: [30,30,640,420] }
    ]
    return { role: 'AXWindow', bundle: 'test.native', children: url === null ? children : [
      { role: 'AXWebArea', url, id: 'e1', children }
    ] }
  }
  function run(mode: string, input: object) {
    const r = spawnSync(EXE, [mode], { input: JSON.stringify(input), encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HELM_COMPUTER_NO_WARP: '1', HELM_COMPUTER_NO_ACTIVATE: '1' }, timeout: 3000 })
    expect(r.status).toBe(0)
    expect((r.stdout + r.stderr).includes(secret)).toBe(false)
    return JSON.parse(r.stdout)
  }
  it('finds the paper in a picture, and knows a drawn line from a moved colour marker', () => {
    const r = run('--paper-fixture', {})
    for (const page of ['grey', 'white', 'dark', 'drawn']) expect(r[page], page).toEqual([272, 24, 600, 496])
    expect(r.text).toEqual([])
    expect(r.field).toBeLessThan(0.3)
    expect(r.sheet).toBeGreaterThan(0.3)
    expect(r.line).toBe(1)
    for (const not of ['marker', 'part', 'nothing']) expect(r[not], not).toBeLessThan(0.5)
  })

  it('reads from the pixels of a made-up window what a click did', () => {
    const r = run('--pixels-fixture', {})
    for (const is of ['pressed', 'tick', 'page', 'resized', 'caretAndPressed', 'videoAndPressed']) expect(r[is], is).toMatch(/^changed/)
    for (const not of ['same', 'noise', 'video']) expect(r[not], not).toBe('nothing')
    for (const blink of ['caret', 'caretGone']) expect(r[blink], blink).toBe('nothing caret')
    expect(r.panel).toBe('elsewhere')
    expect(r.spinner).toBe('unsure')
    // A click aimed at an old picture stops only when its own spot is different.
    expect(r.stale).toEqual({ same: false, listMoved: true, otherText: true, caret: false, video: false, moving: false })
  })
  it('finds a spot again in a text that changed, and tells the app\'s spelling from other text', () => {
    const r = run('--place-fixture', {})
    for (const same of ['same', 'typedAbove', 'typedBelow']) expect(r[same], same).toBe('What first?|')
    expect(r.gone).toBe('gone')
    expect(r.twice).toBe('gone')
    expect(r.repeated).toEqual([220, 225])
    expect(r.blank).toEqual([true, false])
    expect(r.plain).toBe(true)
    // A phone number in its own form or a code in capitals is fine. A name spelled another way is not what was asked.
    expect(r.asSent).toEqual([true, true, false, false, false])
    expect(r.corrected).toEqual([true, true, false, false])
    expect(r.written).toEqual(['X', 'new', null])
    expect(r.where).toEqual([0, 2, null])
    // Letters at a spot are text. The thin line of a text cursor is not.
    expect(r.ink).toEqual([false, false, true])
  })
  it('keeps the last two pictures a model saw for a short while, and never one that was grabbed', () => {
    const r = run('--pixels-fixture', {})
    expect(r.kept).toEqual([false, true, true])
    expect(r.later).toBe(0)
    const source = (name: string) => readFileSync(join(ROOT, 'src/main/computer/native', name + '.swift'), 'utf8')
    // A grab takes its picture through `sample`, which returns before anything is remembered.
    const [before, after] = source('shot').split('if let sample { try sample(img, frame); return [:] }')
    expect(before).not.toContain('seenPictures')
    expect(after!.match(/seenPictures\.add/g)).toHaveLength(1)
    expect(source('pixels')).toContain('init(keep: Double = 60_000)')
  })

  it('shows field metadata and a canvas, omitting query, credentials and fragment', () => {
    const { text } = run('--compact-fixture', { root: root('https://person:private@example.test/login?token=private#private') })
    expect(text).toContain('url "https://example.test/login"')
    expect(text).not.toContain('private')
    expect(text).toContain('e2 textfield "Email" = "" placeholder "Work email" name "username" required')
    expect(text).toContain('e3 password "Sign in" (password field) name "login-pass"')
    expect(text).toContain('e4 canvas 640x420')
  })
  it('keeps the system timeout at one second in the shared ordinary and private focus lookup', () => {
    // The stdin fixture cannot inspect the process-wide AX setting. Check
    // both callers and the exact objects receiving each timeout in source.
    const source = (name: string) => readFileSync(join(ROOT, 'src/main/computer/native', name + '.swift'), 'utf8')
    const lookup = source('tree').split('func focusedElement(')[1]!.split('func waitForFocus')[0]!
    expect(source('act')).toContain('focusedElement(target?.pid)')
    expect(source('forms')).toContain('focusedElement(pid)')
    expect(lookup).toContain('let system = AXUIElementCreateSystemWide()')
    expect(lookup).toContain('let app = appElement(pid)')
    expect(lookup.match(/AXUIElementSetMessagingTimeout\(.*\)/g)).toEqual([
      'AXUIElementSetMessagingTimeout(system, 1.0)', 'AXUIElementSetMessagingTimeout(app, 0.04)'
    ])
  })
  it('ordinary typing tries the app once and still types when neither focus lookup answers', () => {
    const action = { do: 'type', text: 'sample' }
    const input = { root: root(null), action, systemMissing: true, appDelay: 100 }
    expect(run('--login-fixture', input)).toMatchObject({ sent: action.text.length, appReads: 1 })
  })
  it('ordinary typing refuses a password field reported only by the app', () => {
    const action = { do: 'type', text: 'sample' }
    const input = { root: root('https://example.test'), action, systemMissing: true }
    expect(run('--login-fixture', input)).toMatchObject({ error: 'SECURE_FIELD', sent: 0 })
  })
  it('v8 polls app focus when system focus is unavailable and rechecks before Return', () => {
    const action = { do: 'type', secure: true, submit: true, expect: host, text: secret }
    const input = { root: root('https://example.test'), action, systemMissing: true, appDelay: 3 }
    expect(run('--login-fixture', input)).toMatchObject({
      result: { submitted: true }, sent: secret.length, appReads: secret.length + 5
    })
    expect(run('--login-fixture', { ...input, appDelay: 100 })).toMatchObject({ sent: 0 })
    expect(run('--login-fixture', { ...input, wrongSystem: true })).toMatchObject({ sent: 0 })
  })
  const interrupted = {
    root: root('https://example.test/login'), systemMissing: true, faultAt: 4,
    action: { do: 'type', secure: true, submit: true, expect: host, text: secret }
  }
  it('waits only for missing focus between characters and before Return', () => {
    for (const faultAt of [4, secret.length]) {
      expect(run('--login-fixture', { ...interrupted, faultAt, missingMs: 125 })).toMatchObject({
        result: { submitted: true }, sent: secret.length, elapsed: 125
      })
    }
    expect(run('--login-fixture', { ...interrupted, missingMs: 500 })).toMatchObject({
      error: 'NO_FIELD_FOCUS', sent: 4, elapsed: 250
    })
  })
  it.each(['otherField', 'otherApp', 'changedAddress'])('stops without retrying on %s during a password', fault => {
    const result = run('--login-fixture', { ...interrupted, fault })
    expect(result).toMatchObject({ error: expect.stringMatching(fault === 'changedAddress' ? /^WRONG_PLACE/ : /^NO_FIELD_FOCUS/),
      sent: 4, elapsed: 0 })
  })
  const attempts = [
    ['https://example.test:8443/login', host, false],
    ['https://example.test/login', host, true], ['https://accounts.example.test/', host, true],
    ['https://notexample.test/', host, false], ['https://example.test.evil.test/', host, false],
    ['https://example.test@other.test/', host, false], ['http://example.test/', host, false],
    ['', host, false], ['', bundle, false], [null, bundle, true], [null, host, false],
    [null, { bundle: 'test.other' }, false], ['https://example.test', bundle, false],
    ['https://example.test', {}, false], ['https://example.test', { ...host, ...bundle }, false]
  ] as const
  it.each(attempts)('verifies %s with %j', (url, expectPlace, allow) => {
    const response = run('--login-fixture', { root: root(url), action: { do: 'type', secure: true, expect: expectPlace, text: secret } })
    if (allow) expect(response).toMatchObject({ result: { typed: true, characters: secret.length }, sent: secret.length })
    else expect(response).toMatchObject({ error: expect.stringMatching(/^WRONG_PLACE/), sent: 0 })
  })
  it('refuses ordinary fields and card numbers even at the expected host', () => {
    const action = { do:'type', secure:true, expect:host, text:secret }
    expect(run('--login-fixture',{root:root('https://example.test',false),action})).toMatchObject({error:expect.stringMatching(/^WRONG_PLACE/),sent:0})
    expect(run('--login-fixture',{root:root('https://example.test'),action:{...action,text:'4111111111111111'}})).toMatchObject({error:'CARD_NUMBER',sent:0})
  })
})
