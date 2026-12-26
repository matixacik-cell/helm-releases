/**
 * One hover for the whole app: the side panel's chat row is the model, its values live once in
 * renderer/src/hover.css. The last two tests read every component and stylesheet, so a new part cannot bring its own.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { HOVER_EXCEPTIONS, OWN_HOVER_FILES } from '../shared/hover-exceptions'

const RENDERER = join(__dirname, '../renderer')
const read = (path: string) => readFileSync(join(RENDERER, path), 'utf8')
const css = read('src/styles.css')
const hover = read('src/hover.css')

it('has the chat row\'s values once: 320 ms in and out at its full size, words in 150 ms', () => {
  expect(hover).toContain('--hover-fade: 320ms cubic-bezier(.25, .1, .25, 1);')
  expect(hover).toContain('--hover-ink-fade: 150ms cubic-bezier(.4, 0, .2, 1);')
  expect(hover).toContain('transition: opacity var(--hover-fade);')
  // Never growing from the middle.
  expect(hover).not.toMatch(/scale\(|transform/)
  // The same transition runs back: the lit state sets no time of its own.
  expect(hover.match(/&:hover::before \{([^}]*)\}/)?.[1]?.trim()).toBe('opacity: 1;')
  const all = files(/\.css$/).filter(([name]) => name !== 'src/hover.css').map(([, text]) => text).join('\n')
  expect(all).not.toMatch(/--hover-(ink-)?fade:/)
})

it('reaches every button by itself, and every window', () => {
  expect(hover).toMatch(/:where\(\.sidebar-hover-row, button:not\(:where\(/)
  expect(css).toContain('@import "./hover.css";')
  expect(read('src/island/island.css')).toContain('@import "../hover.css";')
})

it('makes reduced motion immediate', () => {
  expect(hover).toContain("[data-motion='reduce'] :where(button, .sidebar-hover-row) { transition-property: none; }")
  expect(hover).toContain(':where(button), .sidebar-hover-row { transition-property: none; }')
  expect(hover).toContain("[data-motion='reduce'] :where(button, .sidebar-hover-row)::before { transition: none;")
  expect(hover).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\}\s*:where\(button, \.sidebar-hover-row\)::before \{ transition: none;/)
})

it('keeps navigation hover lighter than selection and allows hover over the selected dock item', () => {
  expect(hover).toContain('--nav-hover-strength: 9%;')
  expect(css).toContain('--dock-selected: color-mix(in srgb, var(--color-ink) 14%, transparent);')
  expect(hover).toContain("[aria-current='page']:not([data-dock-item])")
  expect(css).not.toContain('.dock-primary:hover')
})

it('the Bot Marketplace reacts like the Dots list: the one fill, no lift, shadow or tint of its own', () => {
  const page = readFileSync(new URL('../renderer/src/features/dots/BotMarket.tsx', import.meta.url), 'utf8')
  for (const part of ['market-card', 'market-row', 'market-chip', 'market-add', 'market-arrow is-left', 'market-arrow is-right'])
    expect(page, part).toMatch(new RegExp(`['"]${part} (is-primary )?sidebar-hover-row `))
  const glass = readFileSync(new URL('../renderer/src/glass.css', import.meta.url), 'utf8')
  expect(`${css}\n${glass}`).not.toMatch(/\.market-(card|stage|row|chip|add|arrow)[^{,]*:hover/)
  // The stage is painted: the fill goes over it, the bot and the words over the fill.
  expect(css).toContain('.market-card::before { z-index: 0; }')
  expect(css).toContain('.market-stage > *, .market-card-foot { position: relative; z-index: 1; }')
})

const USE = 'A <button> has the shared hover already (hover.css): take this away. A row, card or link that is not a button gets the class "sidebar-hover-row" (and "sidebar-hover-hold" if it holds buttons). If it must differ, add it with its reason to src/shared/hover-exceptions.ts.'

function files(kind: RegExp, dir = RENDERER): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f): [string, string][] => {
    const path = join(dir, f.name)
    if (f.isDirectory()) return f.name === 'harness' ? [] : files(kind, path)
    const name = relative(RENDERER, path).replaceAll('\\', '/')
    return kind.test(name) && !/\.test\.|hover-exceptions/.test(name) ? [[name, readFileSync(path, 'utf8')]] : []
  })
}
const used = new Set<string>()
const listed = (file: string, piece: string) => HOVER_EXCEPTIONS.some((x) => x.find.some((find) => {
  // A class is matched whole, a selector by its part.
  const yes = (file.endsWith('.css') ? piece.includes(find) : piece.replace(/^enabled:/, '') === find) && (!x.file || file.endsWith(x.file))
  if (yes) used.add(find)
  return yes
}))

it('no component brings a hover fill, size, edge or timing of its own', () => {
  const wrong: string[] = []
  const quiet = new Set<string>()
  for (const [file, text] of files(/\.tsx?$/)) {
    if (/own-hover/.test(text)) quiet.add(file.replace('src/', ''))
    text.split('\n').forEach((line, i) => {
      const own = line.match(/[^\s'"`]*hover(\/\w+)?:[^\s'"`]+/g) ?? []
      for (const c of own) {
        // Words may change colour; a part that waits for the pointer may appear.
        if (/hover(\/\w+)?:(text-|decoration-|underline|opacity-100$|visible|invisible|hidden|pr-)/.test(c) && !listed(file, c)) continue
        if (/^disabled:hover:/.test(c) || listed(file, c)) continue
        wrong.push(`${file}:${i + 1}  ${c}`)
      }
      if (own.some((c) => /^(enabled:)?hover:/.test(c)) && /\btransition(-(colors|all)\b|-\[[^\]]*(background|color|border|filter)|(?=[\s'"`]))/.test(line)) wrong.push(`${file}:${i + 1}  a transition of its own beside a hover`)
    })
  }
  expect(wrong, USE).toEqual([])
  expect([...quiet].sort(), 'own-hover switches the shared hover off: say why in OWN_HOVER_FILES (src/shared/hover-exceptions.ts).').toEqual(Object.keys(OWN_HOVER_FILES).sort())
})

it('no stylesheet brings one either, and the list has no dead entries', () => {
  const rules = files(/\.css$/).filter(([name]) => name !== 'src/hover.css').flatMap(([name, text]) =>
    [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ name, sel: m[1]!.trim().replace(/\s+/g, ' '), body: m[2]! })))
  const hovered = new Set(rules.filter((r) => r.sel.includes(':hover')).flatMap((r) => r.sel.split(/,\s*(?![^(]*\))/)).filter((s) => /:hover$/.test(s)).map((s) => s.replace(/:hover$/, '')))
  const wrong: string[] = []
  for (const { name, sel, body } of rules) {
    const reveal = /^\s*opacity: 1;(\s*pointer-events: auto;)?\s*$/.test(body)
    const own = sel.includes(':hover') && !reveal && /(^|;)\s*(background|background-color|box-shadow|transform|translate|scale|border-color|filter|opacity|transition)\s*:/.test(body)
    const time = /transition[^;]*\b(background|background-color|color|border-color|filter) (?!var\(--hover)/.test(body) && sel.split(/,\s*(?![^(]*\))/).some((s) => hovered.has(s))
    if ((own || time) && !listed(name, sel)) wrong.push(`${name}  ${sel.slice(0, 160)}${time ? '  (a transition of its own)' : ''}`)
  }
  expect(wrong, USE).toEqual([])
  expect(HOVER_EXCEPTIONS.flatMap((x) => x.find).filter((f) => !used.has(f)), 'These exceptions match nothing any more: remove them.').toEqual([])
  for (const x of HOVER_EXCEPTIONS) expect(x.why.length, x.what).toBeGreaterThan(20)
})
