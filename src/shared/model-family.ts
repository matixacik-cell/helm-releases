/**
 * Which family a model belongs to, from its name. One list for every place: the model button and
 * menu marks (BrandIcon), the turn's "answered by" line and Profile's activity tooltip. Works on any
 * spelling a server or OpenRouter uses: "DeepSeek-V4.1-Flash", "deepseek/deepseek-v4:free",
 * "meta-llama/Llama-4-Maverick", "accounts/fireworks/models/qwen3-coder".
 *
 * Pure (tested in model-family.test.ts).
 */

/** The family's mark: a key of the renderer's BRAND_PATHS (components/ui/brandMarkPaths.ts). */
export type FamilyMark =
  | 'claude' | 'deepseek' | 'gemini' | 'openai' | 'qwen' | 'mistral' | 'meta' | 'kimi' | 'zhipu'
  | 'minimax' | 'gemma' | 'microsoft' | 'cohere' | 'nvidia' | 'grok'

export interface ModelFamily {
  /** The name a person knows it by ("DeepSeek", "Llama"). */
  name: string
  mark: FamilyMark
}

/** First match wins: a name that carries two ("llama-3.1-nemotron", "deepseek-r1-distill-qwen") is its maker's. */
const FAMILIES: readonly [RegExp, ModelFamily][] = [
  [/nemotron/, { name: 'Nemotron', mark: 'nvidia' }],
  [/claude|(^|\/)(opus|sonnet|haiku|fable)\b/, { name: 'Claude', mark: 'claude' }],
  [/deepseek/, { name: 'DeepSeek', mark: 'deepseek' }],
  [/\bgemma/, { name: 'Gemma', mark: 'gemma' }],
  [/gemini/, { name: 'Gemini', mark: 'gemini' }],
  [/\b(qwen|qwq|qvq)/, { name: 'Qwen', mark: 'qwen' }],
  [/\b(mistral|mixtral|codestral|ministral|magistral|devstral|pixtral)/, { name: 'Mistral', mark: 'mistral' }],
  [/\bllama/, { name: 'Llama', mark: 'meta' }],
  [/\b(kimi|moonshot)/, { name: 'Kimi', mark: 'kimi' }],
  [/\b(glm|chatglm|codegeex)/, { name: 'GLM', mark: 'zhipu' }],
  [/\b(minimax|abab)/, { name: 'MiniMax', mark: 'minimax' }],
  [/\bphi-?\d/, { name: 'Phi', mark: 'microsoft' }],
  [/\b(command-|command$|c4ai|aya\b|aya-)/, { name: 'Cohere', mark: 'cohere' }],
  [/\bgrok/, { name: 'Grok', mark: 'grok' }],
  [/(^|\/)(gpt|o[1-9]\b|chatgpt|codex)/, { name: 'OpenAI', mark: 'openai' }]
]

/** The family of a model name, or null when the name says nothing ("bleeding_edge"). */
export function familyOf(model: string | undefined): ModelFamily | null {
  const m = model?.trim().toLowerCase()
  if (!m) return null
  for (const [pattern, family] of FAMILIES) if (pattern.test(m)) return family
  return null
}

/** Every family, in order (the logo grid in the proof shots). */
export const ALL_FAMILIES: readonly ModelFamily[] = FAMILIES.map(([, f]) => f)
