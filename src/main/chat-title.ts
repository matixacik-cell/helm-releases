import type { ChatTitleRequest } from '@shared/ipc'
import type { BrainId, OneShotRequest } from '@shared/engine'

export function generateChatTitle(
  query: ChatTitleRequest,
  cwd: string,
  oneShot: (brain: BrainId, req: OneShotRequest) => Promise<string>
): Promise<string> {
  const { brain } = query
  const prompt = String(query.prompt ?? '').trim().slice(0, 6000)
  if (!prompt || (brain !== 'claude' && brain !== 'cli' && brain !== 'deepseek')) throw new Error('Invalid chat title request.')
  const model = typeof query.model === 'string' ? query.model.trim() : ''
  if (!model) throw new Error('No selected model for this title.')
  return oneShot(brain, {
    prompt,
    cwd,
    model,
    purpose: 'title',
    timeoutMs: 20_000
  })
}
