import { artifactExtension, artifactFormat, isArtifactChange, isInternalArtifactPath, turnResults, type TurnResults } from '@shared/artifacts'
import type { FileChange } from '@shared/engine'
import type { TimelineItem } from '../types'
import { isTurnStart } from './timeline'

interface ArtifactContext {
  dir: string
  prompt: string
  reply: string
}

const requestAction = /\b(?:make|create|generate|write|draft|prepare|build|produce|give|send|attach|save|export|download|put|turn|convert)\b/i
const fileRequest = /\b(?:files?|documents?|exports?|downloads?|attachments?)\b/i
const formats: [RegExp, string[]][] = [
  [/\bmarkdown\b/i, ['md', 'markdown']],
  [/\b(?:plain[- ]?text|text file)\b/i, ['txt']],
  [/\b(?:excel|spreadsheet|workbook|xlsx|csv|tsv)\b/i, ['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv']],
  [/\b(?:word document|docx|pdf|powerpoint|presentation|slides?)\b/i, ['docx', 'doc', 'pdf', 'pptx', 'ppt', 'odp']],
  [/\b(?:web page|html)\b/i, ['html', 'htm']],
  [/\bjson\b/i, ['json', 'jsonl']]
]
const siteRequest = /\b(?:web ?sites?|sites?|web ?pages?|landing pages?|home ?pages?|web ?apps?)\b/i
/** Their index.html is a shell that stays blank when opened from the folder. */
const needsServer = /\.(?:jsx|tsx|vue|svelte|astro)$/i
const pictureRequest = /\b(?:pictures?|images?|photos?|logos?|icons?|illustrations?|drawings?|posters?|banners?|png|jpe?g|svg)\b/i
const delivery = /\b(?:attach(?:ed)?|download|export(?:ed)?|deliver(?:ed)?|saved|output (?:is|file)|(?:report|results?|document|file|summary|data|script) (?:is|are) (?:in|at))\b/i
const created = /\b(?:wrote|created|generated)\b/i
const scratch = /\b(?:temporary|scratch|intermediate)\b/i

function mentionsFile(words: string, name: string): boolean {
  // Hundreds of files against every line of an answer: only a line that holds the name pays for the exact check.
  if (!words.toLowerCase().includes(name.toLowerCase())) return false
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_.-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'iu').test(words)
}

export function artifactFiles(files: readonly FileChange[], { dir, prompt, reply }: ArtifactContext): FileChange[] {
  const requestedFormats = formats.filter(([words]) => words.test(prompt)).flatMap(([, extensions]) => extensions)
  const hasRequest = requestAction.test(prompt)
  const page = hasRequest && siteRequest.test(prompt) && !files.some((file) => needsServer.test(file.name))
  const resultLines = reply.split(/\r?\n|(?<=[.!?])\s+/)
  return files.filter((file) => {
    if (!isArtifactChange(file) || /^(?:[a-z]:|[/\\])/i.test(file.name) || file.name.split(/[/\\]/).includes('..') ||
        isInternalArtifactPath(file.path) || isInternalArtifactPath(`${dir}/${file.name}`)) return false
    const name = file.name.split(/[/\\]/).pop()!
    const format = artifactFormat(name)!
    const references = resultLines.filter((line) => mentionsFile(line, name))
    if (references.some((line) => scratch.test(line))) return false
    if (!format.needsIntent) return true

    const extension = artifactExtension(name)
    if (references.some((line) => delivery.test(line) || format.icon !== 'code' && created.test(line))) return true
    if (!hasRequest) return false
    if (mentionsFile(prompt, name) || requestedFormats.includes(extension)) return true
    if (page && file.status === 'added' && (extension === 'html' || extension === 'htm')) return true
    // A generic request for a file can nominate a new output. It does not nominate unrelated edits.
    return file.status === 'added' && !requestedFormats.length && fileRequest.test(prompt)
  })
}

const drawn = new WeakMap<readonly FileChange[], { dir: string; prompt: string; reply: string; results: TurnResults }>()

/** The cards of one turn. Kept with its file list, which never changes once the turn is over. */
export function artifactResults(files: readonly FileChange[], context: ArtifactContext): TurnResults {
  const { dir, prompt, reply } = context
  const hit = drawn.get(files)
  if (hit && hit.dir === dir && hit.prompt === prompt && hit.reply === reply) return hit.results
  const leaf = (file: FileChange) => file.name.split(/[/\\]/).pop()!
  const asked = requestAction.test(prompt) && (pictureRequest.test(prompt) || fileRequest.test(prompt))
  const lines = asked ? reply.split(/\r?\n|(?<=[.!?])\s+/).filter((line) => delivery.test(line) || created.test(line)) : []
  const results = turnResults(artifactFiles(files, context), {
    named: (file) => mentionsFile(prompt, leaf(file)),
    delivered: (file) => lines.some((line) => mentionsFile(line, leaf(file)))
  }, files)
  drawn.set(files, { dir, prompt, reply, results })
  return results
}

export function artifactContext(timeline: readonly TimelineItem[], index: number, dir: string): ArtifactContext {
  const replies: string[] = []
  let readingReply = true
  for (let i = index - 1; i >= 0; i--) {
    const item = timeline[i]!
    if (item.kind === 'user' && isTurnStart(item)) return { dir, prompt: item.text, reply: replies.reverse().join('\n') }
    if (item.kind === 'tools' && replies.length) readingReply = false
    if (readingReply && item.kind === 'text') replies.push(item.text)
  }
  return { dir, prompt: '', reply: replies.reverse().join('\n') }
}
