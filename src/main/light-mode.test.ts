/**
 * Light mode cannot inherit dark. Two checks over every stylesheet:
 *   1. In every theme and layout Settings offers, a colour variable with a dark value also has a light one.
 *   2. A raw colour in a rule that draws in both modes has a light twin (the same selector under data-theme='light').
 * What is right in both modes as it stands is named below, with the reason. A new hit fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLORWAY_IDS } from '@shared/colorways'

const SRC = join(__dirname, '..', 'renderer', 'src')

interface Rule { file: string; selector: string; decls: [string, string][]; layer: boolean; order: number }

/** Every rule of a stylesheet, nested blocks (media, container, starting-style) flattened. */
function rulesOf(css: string, file: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(?:import|custom-variant|source|plugin)[^;{]*;/g, '')
  const out: Rule[] = []
  const walk = (from: number, to: number, parent: string | null, layer: boolean): void => {
    let start = from
    let own = ''
    for (let i = from; i < to; i++) {
      if (text[i] === '(') i = closing(text, i, '(', ')')
      else if (text[i] === ';') {
        own += text.slice(start, i + 1)
        start = i + 1
      } else if (text[i] === '{') {
        const head = text.slice(start, i).trim().replace(/\s+/g, ' ')
        const end = closing(text, i, '{', '}')
        if (/^@(?:theme|layer)/.test(head)) walk(i + 1, end, head.startsWith('@theme') ? ':root' : null, true)
        else if (!/^@(?:keyframes|property|font-face|utility)/.test(head)) walk(i + 1, end, head.startsWith('@') ? parent : head, layer)
        i = end
        start = end + 1
      }
    }
    own += text.slice(start, to)
    const decls = own.split(/;(?![^(]*\))/).flatMap((d): [string, string][] => {
      const at = d.indexOf(':')
      return at > 0 ? [[d.slice(0, at).trim(), d.slice(at + 1).trim().replace(/\s+/g, ' ')]] : []
    })
    if (parent && decls.length) out.push({ file, selector: parent, decls, layer, order: 0 })
  }
  walk(0, text.length, null, false)
  return out
}

function closing(text: string, at: number, open: string, close: string): number {
  let depth = 0
  for (let i = at; i < text.length; i++) {
    if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i
  }
  throw new Error('unbalanced stylesheet')
}

const split = (list: string): string[] => {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i <= list.length; i++) {
    if (i === list.length || (list[i] === ',' && depth === 0)) {
      parts.push(list.slice(from, i).trim())
      from = i + 1
    } else if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
  }
  return parts
}

/** `a:is(b, c) d` -> `ab d`, `ac d`: so a light rule written either way is recognised as the twin. */
function expand(selector: string): string[] {
  return split(selector).flatMap((one) => {
    const at = one.indexOf(':is(')
    if (at < 0) return [one]
    const end = closing(one, at + 3, '(', ')')
    return split(one.slice(at + 4, end)).flatMap((inner) => expand(one.slice(0, at) + inner + one.slice(end + 1)))
  })
}

const LIGHT = /\[data-theme=['"]light['"]\]/
const DARK_ONLY = /:not\(\[data-theme=['"]light['"]\]\)|\[data-theme=['"]dark['"]\]/
const isLight = (s: string): boolean => LIGHT.test(s.replace(DARK_ONLY, ''))
const bare = (s: string): string => s.replace(DARK_ONLY, '').replace(LIGHT, '').replace(/^(?::root)?\s+/, '').replace(/^:root(?=\[)/, '').trim() || ':root'

/** A colour written out in a value. Names inside var() count only as their fallback. */
const RAW = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\((?!from)|(?<![\w-])(?:black|white)(?![\w-])/i
/** A fade's alpha mask and a shadow made of see-through black are the same in both modes by nature. */
const neutral = (property: string, value: string): boolean =>
  /mask/.test(property) || (/shadow|filter/.test(property) && !RAW.test(value.replace(/rgb\(0 0 0 \/ [\d.]+%?\)|#000000[0-4][0-9a-f]/g, '').replace(/var\(--[\w-]+, #(?:fff|000)\)/g, '')))

function sheets(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? sheets(p) : n.endsWith('.css') ? [p] : []
  })
}

/** The app's own order: styles.css imports the others where it says so. */
function ordered(): Rule[] {
  const main = join(SRC, 'styles.css')
  const css = readFileSync(main, 'utf8')
  const imported = [...css.matchAll(/@import ['"]\.\/([\w/-]+\.css)['"]/g)].map((m) => join(SRC, m[1]!))
  const rest = sheets(SRC).filter((f) => f !== main && !imported.includes(f))
  return [...imported, main, ...rest].flatMap((f) => rulesOf(readFileSync(f, 'utf8'), relative(SRC, f))).map((r, order) => ({ ...r, order }))
}

const ALL = ordered()

type Env = Record<string, string>
/** Does this selector name the page itself (<html>) in this theme and layout? Its weight, or -1. */
function rootWeight(selector: string, env: Env): number {
  if (!/^:root(?![\w-])/.test(selector) || /[\s>+~]/.test(selector.replace(/\([^)]*\)|\[[^\]]*\]/g, ''))) return -1
  let weight = 1
  let rest = selector.slice(5)
  while (rest) {
    const attr = /^\[([\w-]+)(?:=['"]([^'"]*)['"])?\]/.exec(rest)
    const fn = /^:(not|where|is)\(/.exec(rest)
    if (attr) {
      if (!has(env, attr[1]!, attr[2])) return -1
      weight++
      rest = rest.slice(attr[0].length)
    } else if (fn) {
      const end = closing(rest, fn[0].length - 1, '(', ')')
      const parts = split(rest.slice(fn[0].length, end)).map((p) => rootWeight(':root' + p, env))
      if (fn[1] === 'not' ? parts.some((w) => w >= 0) : parts.every((w) => w < 0)) return -1
      if (fn[1] !== 'where') weight++
      rest = rest.slice(end + 1)
    } else return -1
  }
  return weight
}
const has = (env: Env, name: string, value?: string): boolean => name in env && (value === undefined || env[name] === value)

/** The declaration of every variable that wins on <html>. */
function winners(env: Env): Map<string, { rule: Rule; value: string; weight: number }> {
  const won = new Map<string, { rule: Rule; value: string; weight: number }>()
  for (const rule of ALL) {
    const weight = Math.max(...split(rule.selector).map((s) => rootWeight(s, env))) - (rule.layer ? 100 : 0)
    if (weight === -1 || weight === -101) continue
    for (const [name, value] of rule.decls) {
      if (!name.startsWith('--')) continue
      const now = won.get(name)
      if (!now || weight >= now.weight) won.set(name, { rule, value, weight })
    }
  }
  return won
}

const LOOKS: Record<string, Env> = {
  workspace: { 'data-layout': 'codex', 'data-shell': 'sections', 'data-workspace-look': '' },
  outline: { 'data-layout': 'codex', 'data-shell': 'sections', 'data-identity': 'outline' },
  standard: { 'data-layout': 'codex' },
  classic: { 'data-layout': 'classic' }
}

/** Variables that need no light value of their own. */
const SAME_VARIABLE: Record<string, string> = {
  '--color-action-hi': 'a button under the pointer is its accent a little darker in both modes',
  '--color-press': 'a pressed button is its accent darker still in both modes',
  '--color-badge-ink': 'no rule draws with it outside the workspace look, which sets its own',
  '--home-tile': 'its light value is on .home-card (theme-green.css, workspace.css)',
  '--folder-ground': 'light uses the raised surface',
  '--folder-ink': 'light uses the second text colour',
  '--folder-ink-quiet': 'light uses the third text colour',
  '--settings-ground': 'light uses the raised surface',
  '--settings-frame': 'light uses the raised surface',
  '--settings-line': 'light uses the stronger divider',
  '--settings-card': 'light uses the page surface',
  '--settings-plan-line': 'light uses the strongest divider',
  '--settings-out': 'light has its own rule on .workspace-profile-out'
}

/** Raw colours in a rule for both modes: `selector { property }` -> why it is right in both. */
const SAME_RULE: Record<string, string> = {
  ".row-brand[data-mark='deepseek'] { color }": 'the maker\'s own logo colour, clear on both',
  '.workspace-profile-picture > span { color }': 'the word Edit on the darkened picture',
  '.dots-you-star { color }': 'the star on its orange disc; the disc has a light value',
  "[data-identity='outline'] [data-dots-chat-mode] [data-user-message] [data-chat-text] { color }": 'words on the dot\'s own coloured bubble',
  '.dots-composer-round { background }': 'a fallback: --soft-text has a light value',
  '[data-dots-chat-mode] { --color-app }': 'a fallback: --soft-chat has a light value',
  '[data-dots-chat-mode] { --dot-reply }': 'a fallback: --soft-raised has a light value',
  '[data-dots-chat-mode] [data-dot-turn-time] { color }': 'a fallback: --soft-dim has a light value',
  '[data-dots-chat-mode] [data-dot-trigger] { color }': 'a fallback: --soft-dim has a light value'
}

describe('light mode', () => {
  it('has its own value for every colour variable that dark mode sets', () => {
    const hits = new Set<string>()
    for (const colorway of COLORWAY_IDS) for (const [look, attrs] of Object.entries(LOOKS)) {
      const dark = winners({ ...attrs, 'data-colorway': colorway, 'data-theme': 'dark' })
      const light = winners({ ...attrs, 'data-colorway': colorway, 'data-theme': 'light' })
      for (const [name, d] of dark) {
        if (!RAW.test(d.value) || neutral(name, d.value) || name in SAME_VARIABLE) continue
        const l = light.get(name)
        if (!l) hits.add(`${name}: ${d.value} (${d.rule.file}, ${colorway} ${look}): no light value`)
        else if (l.rule === d.rule) hits.add(`${name}: ${d.value} (${d.rule.file}, ${colorway} ${look}): light mode gets the dark value`)
      }
    }
    expect([...hits]).toEqual([])
  })

  it('has a light twin for every raw colour in a rule for both modes', () => {
    const light = new Set(ALL.flatMap((r) => expand(r.selector).filter(isLight).flatMap((s) => r.decls.map(([p]) => `${bare(s)} { ${p} }`))))
    const hits = new Set<string>()
    const used = new Set<string>()
    for (const rule of ALL) for (const s of expand(rule.selector)) {
      if (isLight(s) || /^:root(\[data-(workspace-look|colorway|layout|identity|shell)[^\]]*\]|:not\([^)]*\)|:where\(.*\))*$/.test(s)) continue
      for (const [property, value] of rule.decls) {
        if (!RAW.test(value) || neutral(property, value)) continue
        const key = `${bare(s)} { ${property} }`
        if (key in SAME_RULE) used.add(key)
        else if (!light.has(key)) hits.add(`${key} ${value} (${rule.file})`)
      }
    }
    expect([...hits]).toEqual([])
    expect(Object.keys(SAME_RULE).filter((k) => !used.has(k)), 'listed but gone').toEqual([])
  })
})
