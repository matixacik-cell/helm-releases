/**
 * One click for the whole app: a pressed row keeps its hover fill and goes from there into its
 * chosen look in one move; what has its menu open stays lit; only one place is lit at a time. The rules live once in
 * renderer/src/hover.css ("A click"). The scans below read every component and stylesheet, so a new row cannot bring back
 * a press that cuts the fill. That Search leaves one lit row is in components/codex/CodexSidebar.test.tsx.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { PRESS_EXCEPTIONS } from '../shared/hover-exceptions'

const RENDERER = join(__dirname, '../renderer')
function files(kind: RegExp, dir = RENDERER): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f): [string, string][] => {
    const path = join(dir, f.name)
    if (f.isDirectory()) return f.name === 'harness' ? [] : files(kind, path)
    const name = relative(RENDERER, path).replaceAll('\\', '/')
    return kind.test(name) && !/\.test\./.test(name) ? [[name, readFileSync(path, 'utf8')]] : []
  })
}
/** Every rule of a stylesheet, nested ones with their own selector only. */
const rulesOf = (text: string) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .map((m) => ({ sel: m[1]!.trim().replace(/\s+/g, ' '), body: m[2]!.trim() }))
const hover = rulesOf(readFileSync(join(RENDERER, 'src/hover.css'), 'utf8'))
const CHOSEN = /\[aria-(current|selected|pressed|checked)|\.is-(selected|active|current|on|open|menu)\b/

it('a press never takes the hover fill away', () => {
  for (const { sel, body } of hover.filter((r) => r.sel.includes(':active'))) expect(body, sel).not.toMatch(/opacity: 0/)
  expect(hover.filter((r) => /:active[^,]*::before/.test(r.sel))).toEqual([])
})

it('the chosen look comes in with the time the hover fill goes out with', () => {
  const chosen = hover.filter((r) => CHOSEN.test(r.sel) && !r.sel.includes('::before'))
  expect(chosen).toHaveLength(2) // every button, and .sidebar-hover-row
  for (const { sel, body } of chosen) {
    expect(body, sel).toContain('background-color var(--hover-fade)')
    for (const state of [':hover', '[aria-current]', "[aria-selected='true']", "[aria-pressed='true']", '.is-on']) expect(sel).toContain(state)
  }
  const unlit = hover.filter((r) => CHOSEN.test(r.sel) && r.sel.includes('::before') && /opacity: 0/.test(r.body))
  expect(unlit.length).toBeGreaterThan(0)
  for (const { sel, body } of unlit) expect(body, sel).not.toContain('transition')
})

it('what has its menu open keeps the fill, and the chosen look wins over it', () => {
  const at = (find: RegExp, body: RegExp) => hover.findIndex((r) => find.test(r.sel) && body.test(r.body))
  const open = at(/\.is-menu.*::before/, /opacity: 1/)
  expect(open).toBeGreaterThan(-1)
  expect(hover[open]!.sel).toContain("[aria-haspopup][aria-expanded='true']")
  expect(at(/\.is-selected.*::before/, /opacity: 0/)).toBeGreaterThan(open)
})

it('no part brings a press, or a cut, of its own', () => {
  const used = new Set<string>()
  const listed = (file: string, piece: string) => PRESS_EXCEPTIONS.some((x) => x.find.some((find) => {
    const yes = (file.endsWith('.css') ? piece.includes(find) : piece === find) && (!x.file || file.endsWith(x.file))
    if (yes) used.add(find)
    return yes
  }))
  const wrong: string[] = []
  for (const [file, text] of files(/\.tsx?$/)) {
    text.split('\n').forEach((line, i) => {
      for (const c of line.match(/[^\s'"`]*\bactive:[^\s'"`:][^\s'"`]*/g) ?? []) {
        // Only class names: `active: true` in code has a space after the colon.
        if (!listed(file, c)) wrong.push(`${file}:${i + 1}  ${c}`)
        else if (c.endsWith('bg-press') && !/bg-(action|hi|voice)|hover:bg-/.test(line)) wrong.push(`${file}:${i + 1}  ${c} on a button that is not filled`)
      }
      if (/sidebar-hover-row/.test(line) && /\btransition-none\b/.test(line)) wrong.push(`${file}:${i + 1}  transition-none on a row`)
      if (/\b(menu|open)( === '[\w-]+')? (&&|\?) '[^']*\bbg-/.test(line)) wrong.push(`${file}:${i + 1}  a fill of its own while its menu is open: the hover fill stays by itself (aria-haspopup + aria-expanded, or .is-open)`)
      if (/group-focus-within/.test(line)) wrong.push(`${file}:${i + 1}  group-focus-within stays after a mouse click: use group-has-[:focus-visible]`)
    })
  }
  for (const [file, text] of files(/\.css$/)) {
    if (file === 'src/hover.css') continue
    for (const { sel, body } of rulesOf(text)) {
      if (sel.includes(':active') && !listed(file, sel)) wrong.push(`${file}  ${sel.slice(0, 160)}`)
      if (CHOSEN.test(sel) && !sel.includes('data-state') && /transition: none/.test(body)) wrong.push(`${file}  ${sel.slice(0, 160)}  (cuts the chosen look)`)
    }
  }
  expect(wrong, 'The press and the chosen look are the shared ones in hover.css: take this away, or list it with its reason in PRESS_EXCEPTIONS (src/shared/hover-exceptions.ts).').toEqual([])
  expect(PRESS_EXCEPTIONS.flatMap((x) => x.find).filter((f) => !used.has(f)), 'These exceptions match nothing any more: remove them.').toEqual([])
})
