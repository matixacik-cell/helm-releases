import { isInternalArtifactPath } from './artifacts'

const privateTool = /(?:^|__)dot_(?:note|memory)$/
const privateCommand = /^\s*helm-browser(?:\.cmd)?\s+dot-(?:note|memory)\b/

export function isDotPrivateWork(step: { tool?: string; kind?: string; detail?: string; code?: { file: string } }): boolean {
  if (privateTool.test(step.tool ?? '') || privateCommand.test(step.detail ?? '')) return true
  if (step.kind !== 'read' && step.kind !== 'write' && step.kind !== 'edit') return false
  return isInternalArtifactPath(step.detail ?? '') || isInternalArtifactPath(step.code?.file ?? '')
}

const privateStatus = /^(?:memory|notes|work log)\s+(?:updated|saved)[.!]?$/i
const writePrefix = /^(?:i(?:['’]ve| have)?\s+)?(?:updated|saved|wrote(?: to)?|recorded in|stored in|logged in)\s+/i
const privateTarget = /^(?:(?:this|that|it) )?(?:(?:in|to) )?(?:(?:my|the|your) )?(?:private )?(?:memory|notes|work log)$/i
const privateFilePrefix = /^(?:`?(?:notes|memory)[/\\][^\s`]*|`?(?:life|memory|job|playbook|notes|instructions)(?:\.[a-z]*)?|(?:my |the )?(?:private )?(?:m|me|mem|memo|memor|memory|n|no|not|note|notes))$/i

/** Match complete receipts and paths, so an offer or an answer that mentions memory still reads normally. */
export function stripDotPrivateWork(text: string, privateWork = false, streaming = false): string {
  let changed = false
  const lines = text.split('\n').filter((line) => {
    const words = line.trim().replace(/^\*\*(.*)\*\*$/, '$1')
    const wrote = writePrefix.test(words)
    const path = words.replace(writePrefix, '').replace(/[.!]$/, '').replace(/^`(.*)`$/, '$1')
    const privatePath = /^[^<>!?\s]+\.[a-z][a-z0-9-]*$/i.test(path) && isInternalArtifactPath(path)
    const partialReceipt = streaming && privateWork && wrote && privateFilePrefix.test(path)
    const privateReceipt = privateStatus.test(words) || wrote && privateTarget.test(path) || privatePath || partialReceipt
    changed ||= privateReceipt
    return !privateReceipt
  })
  return changed ? lines.join('\n').trim() : text
}
