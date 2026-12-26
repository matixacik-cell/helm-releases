import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'
import { afterEach, expect, it, vi } from 'vitest'
import { DOT_SETUP_OPEN, DOT_TRIGGER_OPEN, isDotSetup, isDotTrigger, SETUP_KICKOFF } from '@shared/dot-words'
import { DOT_NAME } from '@shared/edition'

/**
 * The helpers people call Heroes were called Dots. The code still says dot (ids, folders, dot_* tools,
 * helm-dots), but no text a person or the AI reads may: those take the word from DOT_NAME in src/shared/edition.ts.
 */
const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** The word on its own, never a part of a name (dot_setup, helm-dots, /dots, dots.json, a.dot, helm:dots, {"dot":). */
const WORD = /(?<![\w\-./$@:"'])dots?(?![\w\-/=[("']|\.\w|:(?:$| ?["']))/i

/** Other meanings, and the places that must know the old word. Keep this short: a new one needs its reason. */
const ALLOWED: { file: string; text: string; whole?: true; why: string }[] = [
  { file: 'src/main/index.ts', text: 'Dots', whole: true, why: 'the folder ~/Helm/Dots' },
  { file: 'src/runner/main.ts', text: 'Dots', whole: true, why: 'the same folder on the Heroes computer' },
  { file: 'src/main/dots/ask-first.ts', text: 'new bot bots dot dots hero heroes', why: 'what a person may still call it' },
  { file: 'src/renderer/src/components/settings/SettingsNav.tsx', text: 'dots always on computer', why: 'the old word still finds the page' },
  { file: 'src/renderer/src/components/settings/SettingsNav.tsx', text: 'primary bot heroes dots notes', why: 'the old word still finds the row' },
  { file: 'src/renderer/src/components/settings/SettingsNav.tsx', text: 'heroes dots computer', why: 'the old word still finds the row' },
  { file: 'src/main/engines/pi/deepseek-dot.ts', text: '(?:Dot|Hero) memory', why: 'code for Pi that reads both words, in one long text' },
  { file: 'src/main/engines/pi/deepseek-dot.ts', text: 'native Dot schemas', why: 'a comment inside that code' },
  { file: 'src/shared/hover-exceptions.ts', text: 'Dots', why: 'notes for builders, shown nowhere' },
  { file: 'src/shared/fake-engine.ts', text: '--reporter=dot', why: 'a made-up test command' }
]
/** What's new: the line that tells people about the new name, and round dots. */
const ALLOWED_NEWS = [
  'Dots are now called Heroes', 'Typing "dots" in Search', 'three-dots menu', 'a dot, "Working"', 'empty grey dot', 'unread dot',
  'colour dot', 'typing dots', 'blue dot', 'moving dots', 'green dot', 'The dots under the chat', 'thinking dots', 'twinkling dots'
]

const files = (dir: string, ext: RegExp): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).map((f) => `${dir}/${f.replaceAll('\\', '/')}`).filter((f) => ext.test(f) && !/\.test\.|\.gen\./.test(f))
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8').replaceAll('\r\n', '\n')

interface Text { file: string; line: number; text: string }
const lineOf = (code: string, at: number): number => code.slice(0, at).split('\n').length

/** Every text in a source file: strings, template parts and the words between tags. */
function texts(file: string, code = read(file)): Text[] {
  if (!/dots?\b/i.test(code)) return []
  const { program, errors } = parseSync(file, code)
  if (errors.length) throw new Error(`${file}: ${errors[0]!.message}`)
  const out: Text[] = []
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object') return
    const node = n as Record<string, unknown>
    const text = node.type === 'TemplateElement' ? (node.value as { raw: string }).raw : node.type === 'JSXText' || node.type === 'Literal' ? node.value : null
    if (typeof text === 'string') out.push({ file, line: lineOf(code, node.start as number), text })
    else for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(program)
  return out
}

/** A lone dot or dots in small letters is an id ('dots' the page, 'dot' the kind), never something shown. */
const isId = (t: Text): boolean => /^dots?$/.test(t.text)
const old = (all: Text[]): string[] =>
  all.filter((t) => !isId(t) && WORD.test(t.text) && !ALLOWED.some((a) => a.file === t.file && (a.whole ? t.text === a.text : t.text.includes(a.text))))
    .map((t) => `${t.file}:${t.line} ${t.text.trim().slice(0, 120)}`)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('the guard sees the old name in strings, templates and tags', () => {
  expect(old(texts('a.tsx', "const a = <p title='New dot'>Your Dots <b>{`a Dot’s chat ${x}`}</b></p>; go('dots')"))).toHaveLength(3)
  expect(old(texts('a.ts', "const a = ['dot_setup asks', 'run helm-dots pair', 'dots.json', '[data-dots]', `dot-${id}`]"))).toEqual([])
})

it('no text of the app or of the AI’s tools says Dot', () => {
  const all = files('src', /\.(tsx?|mjs)$/).filter((f) => f !== 'src/shared/edition.ts').flatMap((f) => texts(f))
  expect(all.length).toBeGreaterThan(5000)
  expect(old(all)).toEqual([])
}, 60_000)

it('nor do What’s new and the fast tools’ help', () => {
  const news = ALLOWED_NEWS.reduce((s, a) => s.replaceAll(a, ''), read('CHANGELOG.md'))
  expect(news.split('\n').filter((l) => WORD.test(l))).toEqual([])
  const help = /const HELP[^]*?"#;/.exec(read('native/helm-tools/src/browser.rs'))![0]
  expect(help).toContain('Hero')
  expect(help.split('\n').filter((l) => WORD.test(l))).toEqual([])
})

it('a Hero is only ever a helper: the mascot is the buddy', () => {
  const mascot = /Tinihero[’']s (?:own )?hero\b|\bA hero on your home|\blittle hero\b|\bthe hero back\b/i
  expect('You see Tinihero’s hero on the home page').toMatch(mascot)
  const buddy = read('src/renderer/src/components/BuddyPicture.tsx')
  expect(buddy).toContain('Tinihero’s buddy')
  for (const text of [buddy, read('CHANGELOG.md')]) expect(text.split('\n').filter((l) => mascot.test(l))).toEqual([])
})

it('says the same words in the app and in the tools that import nothing', async () => {
  expect(DOT_NAME).toEqual({ Dot: 'Hero', Dots: 'Heroes', dot: 'Hero', dots: 'Heroes' })
  expect((await import('./browser/bin/names.mjs')).DOT_NAME).toEqual(DOT_NAME)
})

it('reads the app’s own quiet messages from before the rename', () => {
  expect(SETUP_KICKOFF.startsWith('(Hero setup: ')).toBe(true)
  for (const text of [`${DOT_SETUP_OPEN} hello)`, '(Dot setup: the user just made you)']) expect(isDotSetup(text)).toBe(true)
  for (const text of [`${DOT_TRIGGER_OPEN} your schedule)`, '(Dot trigger: your schedule)']) expect(isDotTrigger(text)).toBe(true)
  expect(isDotTrigger('a (Dot trigger: in his own words)')).toBe(false)
})
