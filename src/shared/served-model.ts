/**
 * Which model really answers.
 *
 * A chat names a model ("bleeding_edge" on the user's own server); the server may answer as another one
 * (its reply's `model` field says "DeepSeek-V4.1-Flash"). Helm keeps what the server reported
 * (`servedBy`), shows it (under each reply, the model button's tooltip) and tells the AI plainly
 * what it runs on, so it never has to guess or say Helm keeps it from it.
 *
 * Pure, no Node or DOM imports (tested in served-model.test.ts).
 */

/** The model name a Pi model id stands for: `helm-custom/bleeding_edge` -> `bleeding_edge`, `openrouter/x/y` -> `x/y`. */
export function bareModel(id: string): string {
  const slash = id.indexOf('/')
  return slash > 0 ? id.slice(slash + 1) : id
}

/** A name the server reported that says more than the one already shown (not empty, not the same name). */
export function servedDiffers(servedBy: string | undefined, configured: string | undefined): servedBy is string {
  if (!servedBy?.trim()) return false
  const s = servedBy.trim().toLowerCase()
  return !configured || (s !== configured.trim().toLowerCase() && s !== bareModel(configured).trim().toLowerCase())
}

/** The effort level the chat's requests carry, by its name on screen ('High'); null = the model has none to set. */
export type ToldEffort = { level: string | null }

/** The AI cannot see its own effort setting, so it is told, always the one that is really sent. */
export function effortLine({ level }: ToldEffort): string {
  return level ? `This chat's effort level is ${level}.` : 'This model has no effort level to set.'
}

/** Takes the line's place in a request whose level the server refused (key-relay.ts). */
export const EFFORT_REFUSED_LINE = "This chat's server does not accept an effort level, so it runs without one."

/** The same for an engine that names its own model. */
export function effortNote(effort: ToldEffort): string {
  return `## Your effort level\n- ${effortLine(effort)} When the user asks, say exactly this.`
}

/**
 * The AI's own line about its model (the first note of a chat). `provider` is the name the user
 * knows it by ("Our server", "OpenRouter"), `model` the name the chat asks for.
 */
export function modelNote(o: { provider: string; model: string; servedBy?: string | undefined; effort?: ToldEffort | undefined }): string {
  const name = bareModel(o.model)
  // A server named "Our server (bleeding_edge)" in Settings is "Our server" here (the model follows).
  const provider = o.provider.endsWith(`(${name})`) ? o.provider.slice(0, -name.length - 2).trim() || o.provider : o.provider
  const served = servedDiffers(o.servedBy, o.model)
    ? ` Its server reports this model as ${o.servedBy!.trim()}: that is the model answering.`
    : ' If its server reports another model name for it, Tinihero adds a note saying which.'
  return [
    '## Your model',
    `- This chat runs on ${provider}, model \`${name}\`.${served}${o.effort ? ` ${effortLine(o.effort)}` : ''}`,
    `- When the user asks which model or AI you are${o.effort ? ', or at which effort' : ''}, say exactly this, plainly. Nothing about it is secret.`
  ].join('\n')
}

/** The hidden line before a message once the server named the model (a chat that started before it did). */
export function servedNote(model: string, servedBy: string): string {
  return `(Note from Tinihero: the server reports the model \`${bareModel(model)}\` as ${servedBy.trim()}. That is the model answering in this chat.)`
}

/** The model button's tooltip: "Our server (bleeding_edge) · DeepSeek-V4.1-Flash". */
export function servedTitle(label: string, servedBy: string | undefined): string {
  return servedBy?.trim() && servedBy.trim().toLowerCase() !== label.trim().toLowerCase() ? `${label} · ${servedBy.trim()}` : label
}

/** Fields OpenAI-compatible servers use for the model behind a listed name (vLLM `root`/`parent`, gateways' `model`...). */
const BEHIND = ['root', 'parent', 'model', 'upstream_model', 'underlying_model', 'base_model'] as const

/**
 * GET /v1/models on a server: the real model behind `id`, when the list says it (undefined when it
 * does not, or the list has another shape). Never throws.
 */
export function servedFromModelList(json: unknown, id: string): string | undefined {
  const data = (json as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return undefined
  const entry = data.find((e) => (e as { id?: unknown } | null)?.id === id) as Record<string, unknown> | undefined
  if (!entry) return undefined
  const nested = [(entry.litellm_params as { model?: unknown } | undefined)?.model, (entry.model_info as { base_model?: unknown } | undefined)?.base_model]
  for (const value of [...BEHIND.map((k) => entry[k]), ...nested]) {
    if (typeof value === 'string' && servedDiffers(value, id)) return value.trim()
  }
  return undefined
}
