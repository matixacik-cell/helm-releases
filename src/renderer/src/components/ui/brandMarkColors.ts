/**
 * The makers' own colors for the marks in brandMarkPaths.ts, from the same package: Lobe Icons,
 * @lobehub/icons-static-svg 1.97.0 (MIT), the `icons/<name>-color.svg` of each. The values are theme
 * tokens (theme.css), dark and light; the outline look turns them all into the text color (outline.css).
 *
 * No entry here = the maker publishes the mark in black and white only, so it keeps the text color:
 * anthropic, openai, github, grok, xai, groq, moonshot (the package has no color file for them).
 * Two logos have a part in the text color as well: Kimi's K and the letter in Cerebras.
 * Meta's file is thirteen blues a few points apart; at 12 to 16 px that is its main blue.
 */
import { BRAND_PATHS, type BrandMark } from './brandMarkPaths'

/** A theme token, or the color of the text around it. */
export type BrandFill = `--color-brand-${string}` | 'text'
export interface BrandGradient {
  /** x1, y1, x2, y2: in the 24 x 24 drawing (`user`) or as a share of the shape. */
  line: readonly [string, string, string, string]
  user?: boolean
  /** Where, which token, how solid (default 1). */
  stops: readonly (readonly [offset: number, token: BrandFill, opacity?: number])[]
}
export interface BrandPart { d: string; fill: BrandFill | BrandGradient }

const all = (mark: BrandMark, fill: BrandPart['fill']): BrandPart[] => BRAND_PATHS[mark].map((d) => ({ d, fill }))
const each = (mark: BrandMark, fills: readonly BrandFill[]): BrandPart[] => BRAND_PATHS[mark].map((d, i) => ({ d, fill: fills[i]! }))
/** Gemini's green, red and yellow tips: each fades out over the blue star. */
const tip = (token: BrandFill, line: BrandGradient['line'], end = 1): BrandPart[] => all('gemini', { line, user: true, stops: [[0, token], [end, token, 0]] })

export const BRAND_PARTS: Partial<Record<BrandMark, readonly BrandPart[]>> = {
  claude: all('claude', '--color-brand-claude'),
  deepseek: all('deepseek', '--color-brand-deepseek'),
  gemini: [
    ...all('gemini', '--color-brand-gemini'),
    ...tip('--color-brand-gemini-green', ['7', '15.5', '11', '12']),
    ...tip('--color-brand-gemini-red', ['8', '5.5', '11.5', '11']),
    ...tip('--color-brand-gemini-yellow', ['3.5', '13.5', '17.5', '12'], 0.46)
  ],
  openrouter: all('openrouter', '--color-brand-openrouter'),
  qwen: all('qwen', '--color-brand-qwen'),
  // The color file cuts the M into its five rows.
  mistral: [
    { d: 'M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z', fill: '--color-brand-mistral-1' },
    { d: 'M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z', fill: '--color-brand-mistral-2' },
    { d: 'M3.428 10.258h17.144v3.428H3.428v-3.428z', fill: '--color-brand-mistral-3' },
    { d: 'M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z', fill: '--color-brand-mistral-4' },
    { d: 'M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z', fill: '--color-brand-mistral-5' }
  ],
  meta: all('meta', '--color-brand-meta'),
  kimi: each('kimi', ['--color-brand-kimi', 'text']),
  zhipu: all('zhipu', '--color-brand-zhipu'),
  minimax: all('minimax', {
    line: ['0%', '50.057%', '100.182%', '50.057%'],
    stops: [[0, '--color-brand-minimax-pink'], [1, '--color-brand-minimax-orange']]
  }),
  gemma: all('gemma', {
    line: ['24.419%', '75.581%', '75.194%', '25.194%'],
    stops: [[0, '--color-brand-gemma-1'], [0.36661, '--color-brand-gemma-2'], [0.83221, '--color-brand-gemma-3']]
  }),
  microsoft: each('microsoft', ['--color-brand-microsoft-red', '--color-brand-microsoft-green', '--color-brand-microsoft-blue', '--color-brand-microsoft-yellow']),
  cohere: each('cohere', ['--color-brand-cohere-green', '--color-brand-cohere-lilac', '--color-brand-cohere-coral']),
  nvidia: all('nvidia', '--color-brand-nvidia'),
  together: each('together', ['--color-brand-together-pink', '--color-brand-together-lilac', '--color-brand-together-orange']),
  fireworks: all('fireworks', '--color-brand-fireworks'),
  perplexity: all('perplexity', '--color-brand-perplexity'),
  cerebras: each('cerebras', ['--color-brand-cerebras', 'text'])
}
