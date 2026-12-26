/**
 * The user's design rules, checked mechanically (design research report, B0):
 * no gradients, no glows or blurred shadows, no backdrop blur, no spinners, no
 * glowing status dots anywhere in the renderer. Plus the exact motion timings.
 * The one gradient: `.accent-text` (the accent word), only through <Accent>
 * and only in the places ACCENT_PLACES lists (snappy pass).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const RENDERER = join(__dirname, '..', 'renderer')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(tsx?|css)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : []
  })
}

const BANNED: [string, RegExp][] = [
  ['gradient', /linear-gradient\(|radial-gradient\(|bg-gradient-/],
  ['backdrop blur', /backdrop-blur|backdrop-filter/],
  ['blurred shadow', /shadow-\[0_[0-9]+px_[0-9]+px|box-shadow:\s*0 0 [1-9]/],
  ['halo ring', /0_0_0_[23]px|ring-\[#/],
  ['spinner', /animate-spin|Loader2|helm-browser-ping/],
  ['glowing status dot', /rounded-full bg-(green|amber|red)/]
]

/** The `.accent-text` rule in styles.css (the only place a gradient may appear). */
const ACCENT_RULE = /\.accent-text \{[^}]*\}/

/**
 * Fade masks (sidebar titles fade under the hover buttons and at a scrolling name's edges) are alpha only, never
 * colour: black to transparent. Any other colour in one fails.
 */
/** Liquid glass: the selection lens, the frosted dock, the hover lift. Blur lives only here. */
const GLASS_FILE = join('src', 'glass.css')

const FADE_MASK = /(?:-webkit-)?mask-image:\s*linear-gradient\(([^;]*)\);/g
const maskColorsOk = (args: string): boolean =>
  !/#(?!000\b)[0-9a-f]{3,8}\b|rgb|hsl|color-mix|var\(/i.test(args.replace(/transparent/g, ''))

/**
 * Where an accent word may go: file -> the <Accent where=...> places it may use.
 * Page titles and empty states, Profile's name + streak number, the onboarding
 * headline, the Plan pill and the model chip's brain name. Nothing else.
 */
const ACCENT_PLACES: Record<string, string[]> = {
  'src/renderer/src/components/Welcome.tsx': ['title'],
  'src/renderer/src/features/automations/Page.tsx': ['title'],
  'src/renderer/src/features/sites/Page.tsx': ['title'],
  'src/renderer/src/features/together/Page.tsx': ['title'],
  'src/renderer/src/features/knowledge/Page.tsx': ['title'],
  'src/renderer/src/features/skills/Page.tsx': ['title'],
  'src/renderer/src/features/wiki/Page.tsx': ['title', 'empty'],
  'src/renderer/src/components/settings/ProfilePage.tsx': ['profile'],
  'src/renderer/src/components/ComposerExtras.tsx': ['plan'],
  'src/renderer/src/components/Composer.tsx': ['brain']
}

describe('design rules', () => {
  const all = files(RENDERER).map((f) => ({ f, text: readFileSync(f, 'utf8') }))
  const rel = (f: string) => f.replace(RENDERER, 'src/renderer')

  for (const [name, re] of BANNED) {
    it(`no ${name} in the renderer`, () => {
      // The accent word's own rule is the single allowed gradient (checked below).
      const scan = name === 'gradient'
        ? all.map(({ f, text }) => ({ f, text: text.replace(new RegExp(ACCENT_RULE, 'g'), '').replace(FADE_MASK, '') }))
        : name === 'backdrop blur' || name === 'blurred shadow' ? all.filter(({ f }) => !f.endsWith(GLASS_FILE)) : all
      const hits = scan.filter(({ text }) => re.test(text)).map(({ f }) => rel(f))
      expect(hits).toEqual([])
    })
  }

  it('blur only in glass.css (the lens and the dock), never as a Tailwind class', () => {
    const blur = /backdrop-filter|backdrop-blur|\bblur-/
    expect(all.filter(({ f, text }) => !f.endsWith(GLASS_FILE) && blur.test(text)).map(({ f }) => rel(f))).toEqual([])
  })

  it('fade masks are alpha only (black to transparent)', () => {
    const bad = all.flatMap(({ f, text }) => [...text.matchAll(FADE_MASK)].filter((m) => !maskColorsOk(m[1]!)).map(() => rel(f)))
    expect(bad).toEqual([])
  })

  it('accent words: one gradient rule, text only, from the palette tokens', () => {
    const styles = readFileSync(join(RENDERER, 'src', 'styles.css'), 'utf8')
    // The rule itself + its forced-colors fallback (no gradient there); exactly one draws the gradient.
    const rules = (styles.match(new RegExp(ACCENT_RULE, 'g')) ?? []).filter((r) => /gradient/.test(r))
    expect(rules).toHaveLength(1)
    const rule = rules[0] ?? ''
    // Two stops, both theme tokens; clipped to the letters (never a background, border or glow).
    expect(rule).toMatch(/linear-gradient\(\d+deg, var\(--color-accent-a\)[^,]*, var\(--color-accent-b\)[^,)]*\)/)
    expect(rule).toMatch(/background-clip: text/)
    expect(rule).toMatch(/-webkit-text-fill-color: transparent/)
    expect(rule).not.toMatch(/shadow|border|filter/)
  })

  it('accent words: only <Accent> uses .accent-text, only in the allowed places, only on a word or short phrase', () => {
    const accentFile = 'src/renderer/src/components/ui/Accent.tsx'
    const classUsers = all.filter(({ f, text }) => /\.tsx?$/.test(f) && /accent-text/.test(text)).map(({ f }) => rel(f))
    expect(classUsers).toEqual([accentFile])
    const used: Record<string, string[]> = {}
    const bad: string[] = []
    for (const { f, text } of all) {
      const r = rel(f)
      if (r === accentFile || !/\.tsx$/.test(f)) continue
      for (const m of text.matchAll(/<Accent\b([^>]*)>([\s\S]*?)<\/Accent>/g)) {
        const where = /where="([a-z]+)"/.exec(m[1] ?? '')?.[1] ?? '(none)'
        ;(used[r] ??= []).push(where)
        if (!(ACCENT_PLACES[r] ?? []).includes(where)) bad.push(`${r}: <Accent where="${where}"> is not an allowed place`)
        // A word or short phrase: at most 3 words of plain text (or one {expression}).
        const inner = (m[2] ?? '').trim()
        const words = inner.startsWith('{') ? 1 : inner.split(/\s+/).length
        if (words > 3) bad.push(`${r}: accent on "${inner}" is longer than a short phrase`)
      }
      if (/<Accent\b/.test(text) && !used[r]) bad.push(`${r}: <Accent> without a where`)
    }
    expect(bad).toEqual([])
    // Every allowed place is in use (titles, empty state, Profile, onboarding, Plan pill, brain name).
    expect(Object.keys(used).sort()).toEqual(Object.keys(ACCENT_PLACES).sort())
  })

  it('the accent tokens exist for dark and light', () => {
    const theme = readFileSync(join(RENDERER, 'src', 'theme.css'), 'utf8')
    for (const sel of ['@theme', ":root[data-theme='light']"]) {
      const i = theme.indexOf(`${sel} {`)
      const block = theme.slice(i, theme.indexOf('}', i))
      expect(block, sel).toMatch(/--color-accent-a: #[0-9a-f]{6};/)
      expect(block, sel).toMatch(/--color-accent-b: #[0-9a-f]{6};/)
    }
  })

  it('icon tile hues (skills, MCP servers without a logo): the 8 tokens, dark and light, no purple', () => {
    const theme = readFileSync(join(RENDERER, 'src', 'theme.css'), 'utf8')
    const hues = ['blue', 'sky', 'periwinkle', 'denim', 'slate', 'amber', 'orange', 'rose']
    for (const sel of ['@theme', ":root[data-theme='light']"]) {
      const i = theme.indexOf(`${sel} {`)
      const block = theme.slice(i, theme.indexOf('}', i))
      expect([...block.matchAll(/--color-tile-([a-z]+): /g)].map((m) => m[1]), sel).toEqual(hues)
      for (const h of hues) expect(block, `${sel} ${h}-bg`).toMatch(new RegExp(`--color-tile-${h}-bg: rgb\\(\\d+ \\d+ \\d+ / 0\\.\\d+\\);`))
    }
    const hueTile = readFileSync(join(RENDERER, 'src', 'components', 'ui', 'HueTile.tsx'), 'utf8')
    expect(hueTile).toContain(`export const HUES = [${hues.map((h) => `'${h}'`).join(', ')}] as const`)
  })

  it('shimmer: the Codex constants (600 ms delay, 1 s sweep, 4 s period, half-width max(10%, 3))', () => {
    const src = readFileSync(join(RENDERER, 'src', 'lib', 'shimmer.ts'), 'utf8')
    expect(src).toMatch(/START_DELAY_MS = 600/)
    expect(src).toMatch(/SWEEP_MS = 1000/)
    expect(src).toMatch(/INTERVAL_MS = 4000/)
    // The band's half-width: max(10%, 3) letters for Codex's timing (the default everywhere but Dots).
    expect(src).toMatch(/CODEX_TIMING: ShimmerTiming = \{ delay: START_DELAY_MS, sweep: SWEEP_MS, interval: INTERVAL_MS, band: 0\.1 \}/)
    expect(src).toMatch(/Math\.max\(width \* t\.band, 3\)/)
    expect(src).toMatch(/t: ShimmerTiming = CODEX_TIMING/)
    // Dots use the Code chat's own thinking line: no second timing anywhere.
    expect(all.filter(({ text }) => text.includes('SOFT_TIMING')).map(({ f }) => f)).toEqual([])
  })

  it('no dashed circles or generic spinner icons on the working state', () => {
    const hits = all.filter(({ text }) => /CircleDashed|LoaderCircle|bob-dots|\.nudge/.test(text)).map(({ f }) => f)
    expect(hits).toEqual([])
  })

  it('chat activity has a single sweep, the turning ring stays on the island and the dots in the Code sidebar', () => {
    const theme = readFileSync(join(RENDERER, 'src', 'theme.css'), 'utf8')
    expect(theme).toMatch(/\.step-ring \{ animation: helm-ring-turn 1s linear infinite/)
    expect(theme).toContain('.step-enter { animation: helm-step-enter var(--control-motion) both; }')
    expect(theme).toMatch(/\.label-out \{ animation: helm-label-out 0\.36s/)
    const ringUsers = all.filter(({ f, text }) => /<StepRing\b/.test(text) && !f.endsWith('StepRing.tsx')).map(({ f }) => rel(f))
    expect(ringUsers).toEqual(['src/renderer/src/island/Island.tsx'])
    const circle = readFileSync(join(RENDERER, 'src', 'components', 'ui', 'RunningCircle.tsx'), 'utf8')
    expect(circle).not.toMatch(/animate|animation|className=\{cx\('[^']*(spin|pulse)/)
    expect(all.some(({ text }) => /working-star|helm-star-step|WorkingStar|data-matrix/.test(text))).toBe(false)
    // The 3 x 3 dots mark a running chat in the Code sidebar and nowhere else.
    expect(all.filter(({ text }) => /<ChatRunningGlyph\b/.test(text)).map(({ f }) => rel(f))).toEqual(['src/renderer/src/components/Sidebar.tsx'])
    expect(all.filter(({ text }) => /chat-running-glyph/.test(text)).map(({ f }) => rel(f)).sort()).toEqual(['src/renderer/src/components/RunningGlyph.tsx', 'src/renderer/src/theme.css'])
    expect(all.filter(({ text }) => /helm-matrix/.test(text)).map(({ f }) => rel(f))).toEqual(['src/renderer/src/theme.css'])
    expect(theme.match(/animation:\s*helm-matrix\b/g)).toHaveLength(1)
    expect(theme).toMatch(/\.chat-running-glyph > i \{[^}]*animation: helm-matrix 1\.2s steps\(6, jump-none\) infinite;/)
    const loops = all.flatMap(({ text }) => [...text.matchAll(/animation:\s*([\w-]+)[^;]*infinite/g)].map((m) => m[1]))
    expect([...new Set(loops)].sort()).toEqual([
      'helm-activity-sweep', 'helm-browser-progress', 'helm-matrix', 'helm-ring-turn'
    ])
    expect(theme).toMatch(/@keyframes helm-activity-sweep \{\s*0% \{ mask-position: 100% 0; \}\s*60%, 100% \{ mask-position: 0 0; \}/)
  })

  // Allowed: a skill row ("Used the taste skill") wears a small still green dot. It marks a skill,
  // it is not a status light: an SVG circle that never moves, drawn only by SkillRow.
  it('the skill dot: still, only in SkillRow', () => {
    const row = readFileSync(join(RENDERER, 'src', 'components', 'SkillRow.tsx'), 'utf8')
    expect(row).toMatch(/<circle cx="6\.5" cy="6\.5" r="3\.5" fill="currentColor" \/>/)
    expect(row).not.toMatch(/animat|step-ring|matrix/)
    expect(all.filter(({ text }) => /data-skill-dot/.test(text)).map(({ f }) => rel(f))).toEqual(['src/renderer/src/components/SkillRow.tsx'])
  })

  // Allowed: 3D avatar shading. SVG gradients live only in the avatar component; everything else stays flat.
  it('3D shading: SVG gradients only in the avatar component, shared by id, no blur filters', () => {
    // Reply diagrams are user content. The allowlist only sanitizes their source for image rendering.
    const ui = all.filter(({ f }) => !f.endsWith('reply-blocks/svg.ts'))
    const hits = ui.filter(({ text }) => /radialGradient|linearGradient|feGaussianBlur/.test(text)).map(({ f }) => rel(f))
    // ui/BrandIcon.tsx: the makers' own logos that are gradients (Gemini, MiniMax, Gemma; model icons in color, 2026-12-22).
    expect(hits.filter((f) => !f.includes('components/together/') && !f.endsWith('ui/FolderGlyph.tsx') && !f.endsWith('ui/BrandIcon.tsx'))).toEqual([]) // FolderGlyph: a folder icon that came before this
    const brand = readFileSync(join(RENDERER, 'src', 'components', 'ui', 'brandMarkColors.ts'), 'utf8')
    expect([...new Set([...brand.matchAll(/(?:tip\(|(\w+): all\('\w+', \{)/g)].map((m) => m[1] ?? 'gemini'))].sort()).toEqual(['gemini', 'gemma', 'minimax'])
    expect(brand).not.toMatch(/#[0-9a-f]{6}\b/i)
    expect(hits.join()).not.toMatch(/Avatars\.tsx/) // defined once in character-defs.ts
    expect(ui.some(({ text }) => /feGaussianBlur/.test(text))).toBe(false)
  })

  it("the makers' colors for the model marks: theme tokens in dark and light, all off in the outline look", () => {
    const read = (f: string) => readFileSync(join(RENDERER, 'src', f), 'utf8')
    const used = [...new Set(read(join('components', 'ui', 'brandMarkColors.ts')).match(/--color-brand-[a-z]+(?:-[a-z0-9]+)?(?=')/g))].sort()
    const defined = (css: string) => [...css.matchAll(/(--color-brand-[\w-]+): (?:#[0-9a-f]{6}|currentColor|transparent);/g)].map((m) => m[1]!).sort()
    const [dark, light] = read('theme.css').split(":root[data-theme='light'] {")
    expect(used.length).toBeGreaterThan(30)
    expect(defined(dark!)).toEqual(used)
    expect(defined(light!)).toEqual(used)
    expect(defined(read('outline.css'))).toEqual(used)
    expect(read('outline.css')).not.toMatch(/--color-brand-[\w-]+: #/)
  })

  it('the Heroes: one shared frame loop, attributes only, off when hidden or with reduced motion, idle off when unfocused', () => {
    const src = readFileSync(join(RENDERER, 'src', 'components', 'dots', 'cape-motion.ts'), 'utf8')
    expect(src).not.toMatch(/setInterval\(/)
    expect(src.match(/setTimeout\(/g)).toHaveLength(1) // the one sleeping timer between two glances
    // Hidden or Reduce motion = nothing moves. Unfocused = idle life stands still; a hovered Hero still follows the
    // pointer, which is on the window then.
    expect(src).toMatch(/const stopped = \(\): boolean => typeof document === 'undefined' \|\| document\.hidden \|\| !motionAllowed\(\)/)
    expect(src).toMatch(/const inFront = \(\): boolean => !stopped\(\) && document\.hasFocus\(\)/)
    expect(src).not.toMatch(/\.style\b/)
    expect(all.filter(({ text }) => text.includes('__helmMotionInHidden')).map(({ f }) => f)).toEqual([])
    expect(src).toMatch(/IntersectionObserver/)
  })

  // Allowed: avatar look-around, blink, wobble, hover.
  it('the characters: one shared timer, transforms only, off when hidden or with reduced motion', () => {
    const src = readFileSync(join(RENDERER, 'src', 'components', 'together', 'avatar-motion.ts'), 'utf8')
    expect(src.match(/setTimeout\(/g)).toHaveLength(1) // the one sleeping timer
    expect(src).not.toMatch(/setInterval\(/) // no fixed tick
    expect(src.match(/requestAnimationFrame\(/g)).toHaveLength(1) // only for the pointer, at most once a frame
    expect(src.match(/'pointermove'/g)).toHaveLength(1) // one window listener, none per avatar
    expect(src).toMatch(/hasFocus/)
    expect(src).toMatch(/document\.hidden/)
    expect(src).toMatch(/prefers-reduced-motion/)
    expect(src).toMatch(/IntersectionObserver/)
    expect([...src.matchAll(/style\.(\w+)\s*=/g)].map((m) => m[1]).every((k) => k === 'transform')).toBe(true) // will-change and the eye tilt go through setProperty
  })

  // Allowed: computer-use cursor animation (src/main/computer/cursor-html.ts).
  // Allowed: soft cursor glow. Allowed: screen-edge glow + Helm name tag.
  // Allowed: premium cursor shadows/sheen.
  // These glows and shadows are allowed there and nowhere else: the renderer checks above still refuse every
  // gradient, blur, shadow and glow.
  it('computer-use overlay: Codex-style glow on #glow + screen-edge glow on #edge only, flat otherwise, short, never endless', () => {
    const page = readFileSync(join(__dirname, 'computer', 'cursor-html.ts'), 'utf8')
    expect(page).toContain('Allowed: computer-use cursor animation')
    expect(page).toContain('Allowed: soft cursor glow')
    expect(page).toContain('Allowed: screen-edge glow + Helm name tag')
    expect(page).toContain('Allowed: premium cursor shadows/sheen')
    const code = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/conic-gradient|blur\(|text-shadow|infinite/)
    // The shadows: the arrow's lift (#art) and the tag's (#tag), nowhere else.
    expect(code.split('\n').filter((l) => /drop-shadow|filter:/.test(l)).map((l) => /^\s*([#\w-]+)\{/.exec(l)?.[1])).toEqual(['#art'])
    expect(code.split('\n').filter((l) => /box-shadow/.test(l)).map((l) => /^\s*([#\w-]+)\{/.exec(l)?.[1])).toEqual(['#tag'])
    // The gradients: the cursor's soft disc (#glow, radial) and the screen's edges (#edge, linear; `side()` builds them).
    const rules = code.split('\n').filter((l) => /^\s*[#\w-]+\{.*(gradient|side\()/.test(l)).map((l) => /^\s*([#\w-]+)\{/.exec(l)?.[1])
    expect(rules.sort()).toEqual(['#edge', '#glow'])
    expect(code.split('\n').filter((l) => /radial-gradient/.test(l)).map((l) => /^\s*([#\w-]+)\{/.exec(l)?.[1])).toEqual(['#glow'])
    expect(code.split('\n').filter((l) => /linear-gradient/.test(l)).map((l) => /const (\w+)/.exec(l)?.[1])).toEqual(['side'])
    // Every timing stays short: glides <= 200 ms, the bloom back ~300 ms, nothing over 400 ms.
    const ms = [...code.matchAll(/export const (\w+_MS) = (\d+)/g)].map((m) => [m[1], Number(m[2])] as const)
    expect(ms.length).toBeGreaterThanOrEqual(6)
    // FAREWELL_MS is a pause (the tag's goodbye stays readable), not motion.
    for (const [name, v] of ms) expect(v, name).toBeLessThanOrEqual(name === 'FAREWELL_MS' ? 800 : 300)
    // Permission setup stays in the chat. It must not create another floating window.
    expect(readFileSync(join(__dirname, 'computer', 'setup.ts'), 'utf8')).not.toContain('BrowserWindow')
  })

  it('every color goes through theme tokens (light and dark): no white/black classes or hex classes in components', () => {
    const comps = all.filter(({ f }) => /\.tsx$/.test(f) && !/scenarios|harness/.test(f))
    const hits = comps
      .flatMap(({ f, text }) =>
        [...text.matchAll(/(?:^|[\s'"`:])((?:bg|text|border|ring|accent|fill|stroke|outline|decoration)-(?:white|black)(?:\/[\w.[\]]+)?|[\w:-]+-\[#[0-9a-fA-F]{3,8}\](?:\/[\w.[\]]+)?)/g)].map((m) => `${f.replace(RENDERER, 'src/renderer')}: ${m[1]}`)
      )
      // The browser viewport behind a web page stays white, like a real browser.
      .filter((h) => !/BrowserPanel\.tsx: bg-white$/.test(h))
    expect(hits).toEqual([])
  })

  it('light mode defines every color token', () => {
    const theme = readFileSync(join(RENDERER, 'src', 'theme.css'), 'utf8')
    const block = (sel: string) => theme.slice(theme.indexOf(`${sel} {`), theme.indexOf('}', theme.indexOf(`${sel} {`)))
    const tokens = [...block('@theme').matchAll(/--color-([\w-]+):/g)].map((m) => m[1] ?? '')
    expect(tokens.length).toBeGreaterThan(40)
    const light = block(":root[data-theme='light']")
    const missing = tokens.filter((t) => !['badge-ink'].includes(t) && !light.includes(`--color-${t}:`))
    expect(missing).toEqual([])
  })

  it('keeps desktop layout motion quick and shares the easing for menus and cards', () => {
    const theme = readFileSync(join(RENDERER, 'src', 'theme.css'), 'utf8')
    const styles = readFileSync(join(RENDERER, 'src', 'styles.css'), 'utf8')
    expect(theme).toContain('--quick-motion: 140ms var(--ease-out-quint)')
    expect(theme).toContain('--control-motion: 200ms var(--ease-out-quint)')
    expect(theme).toContain('--press-motion: 100ms var(--ease-out-quint)')
    expect(theme).toContain('grid-template-rows var(--quick-motion)')
    expect(styles).toContain('helm-fade-up var(--control-motion)')
    expect(styles).toContain('height var(--quick-motion)')
  })
})
