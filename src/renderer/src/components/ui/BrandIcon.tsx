/**
 * The small brand mark of the model family that answers, or the service a model runs on
 * (prompt bar, model picker, Settings > Models, first-run setup), in its maker's own colors
 * (brandMarkColors.ts); a mark its maker shows only in black and white takes the text color.
 * "Other (OpenAI-compatible)" servers get a plain server glyph.
 */
import { Server } from 'lucide-react'
import { useId, type CSSProperties } from 'react'
import type { BrainId } from '@shared/engine'
import { makerPlan } from '@shared/api-key-providers'
import { GATE_MODEL_ID, piModelProvider, type PiModelEntry } from '@shared/providers'
import { familyOf } from '@shared/model-family'
import { BRAND_PATHS, type BrandMark } from './brandMarkPaths'
import { BRAND_PARTS, type BrandFill, type BrandGradient } from './brandMarkColors'
import { cx } from './cx'

/** Which mark a provider shows. */
export function providerMark(p: PiModelEntry['provider']): BrandMark | null {
  // A maker's plan wears the maker's own mark.
  const id = makerPlan(p)?.maker ?? p
  switch (id) {
    case 'anthropic':
      return 'anthropic'
    case 'openai':
      return 'openai'
    case 'google':
      return 'gemini'
    case 'deepseek':
    case 'gate':
      return 'deepseek'
    case 'minimax':
    case 'qwen':
    case 'openrouter':
    case 'xai':
    case 'groq':
    case 'mistral':
    case 'together':
    case 'fireworks':
    case 'perplexity':
    case 'cerebras':
    case 'ollama':
      return id
    case 'moonshotai':
      return 'kimi'
    case 'zai':
      return 'zhipu'
    default:
      return null
  }
}

/** The mark beside a model-menu / Settings provider heading (null = "Your own API": a server glyph). */
export function groupMark(group: string): BrandMark | null {
  switch (group) {
    case 'Anthropic':
      return 'anthropic'
    case 'OpenAI':
      return 'openai'
    case 'OpenRouter':
      return 'openrouter'
    case 'Google':
      return 'gemini'
    case 'DeepSeek':
      return 'deepseek'
    case 'GitHub':
      return 'github'
    default:
      return null
  }
}

/** A subscription's mark (ChatGPT = OpenAI, Google AI = Gemini, Copilot = GitHub, Kimi). */
export function subscriptionMark(sub: string | undefined): BrandMark | null {
  return sub === 'chatgpt' ? 'openai' : sub === 'gemini' ? 'gemini' : sub === 'copilot' ? 'github' : sub === 'kimi' ? 'kimi' : null
}

/**
 * Which mark a model shows. The model its server says really answers wins (`servedBy`: "bleeding_edge"
 * on the user's own server is DeepSeek, so the DeepSeek whale); then the family its own name says (an
 * OpenRouter or own-server model: "qwen/qwen3-coder" = Qwen); then the service it runs on.
 * Own-server names that say nothing keep the server glyph.
 */
export function modelMark(brain: BrainId, model: string | undefined, servedBy?: string): BrandMark | null {
  const served = familyOf(servedBy)?.mark
  if (served) return served
  if (brain === 'claude') return 'claude'
  if (brain === 'cli') return subscriptionMark(model?.split('/')[0])
  if (!model || model === GATE_MODEL_ID) return 'deepseek'
  const p = piModelProvider(model)
  const named = familyOf(model.slice(model.indexOf('/') + 1))?.mark
  if (p === 'openrouter') {
    if (named) return named
    const maker = model.split('/')[1] ?? ''
    if (maker === 'anthropic') return 'claude'
    if (maker === 'openai') return 'openai'
    if (maker === 'google') return 'gemini'
    if (maker === 'deepseek') return 'deepseek'
    return 'openrouter'
  }
  if (p === 'custom' || p === 'ollama' || p === 'lmstudio') return named ?? (p === 'ollama' ? 'ollama' : null)
  return p ? providerMark(p) : null
}

const paint = (fill: BrandFill): string => (fill === 'text' ? 'currentColor' : `var(${fill})`)

function Gradient({ id, of }: { id: string; of: BrandGradient }) {
  const [x1, y1, x2, y2] = of.line
  return (
    <linearGradient id={id} x1={x1} y1={y1} x2={x2} y2={y2} gradientUnits={of.user ? 'userSpaceOnUse' : undefined}>
      {of.stops.map(([offset, token, opacity], i) => (
        <stop key={i} offset={offset} style={{ stopColor: paint(token), stopOpacity: opacity } as CSSProperties} />
      ))}
    </linearGradient>
  )
}

/** `mono`: one color with the text around it, for a greyed-out row or a decoration; never for a model the user can
* pick. */
export function BrandIcon({ mark, size = 15, className, mono }: { mark: BrandMark | null; size?: number; className?: string; mono?: boolean }) {
  // Several icons of one mark share the page: every icon's gradients get ids of their own.
  const own = useId().replace(/[^\w-]/g, '')
  if (!mark) return <Server size={size} strokeWidth={1.5} className={cx('shrink-0', className)} aria-hidden />
  const parts = mono ? undefined : BRAND_PARTS[mark]
  const ref = (i: number) => `brand-${mark}-${own}-${i}`
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden
      data-brand={mark}
      className={cx('shrink-0', className)}
    >
      {parts?.map(({ fill }, i) => typeof fill !== 'string' && <Gradient key={i} id={ref(i)} of={fill} />)}
      {parts
        ? parts.map(({ d, fill }, i) => <path key={i} d={d} style={{ fill: typeof fill === 'string' ? paint(fill) : `url(#${ref(i)})` }} />)
        : BRAND_PATHS[mark].map((d, i) => <path key={i} d={d} />)}
    </svg>
  )
}
