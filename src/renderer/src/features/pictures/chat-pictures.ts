/**
 * Every picture a chat shows, in the order they appear: pictures the user attached to the user's own
 * messages, pictures the AI made and screenshots.
 * The viewer's arrows step through this list; each thumbnail (or the step that took it) opens
 * it at its own key.
 */
import type { TimelineItem } from '../../types'
import { baseName, isImageName } from '../../components/composer/attachments'

export type PictureSource =
  /** A file on this computer (main reads it). */
  | { kind: 'file'; path: string; generated?: boolean }
  /** A computer-use screenshot (main keeps it by id). */
  | { kind: 'screen'; id: string }

export interface ChatPicture {
  key: string
  source: PictureSource
  /** File name (also the Save as name). */
  name: string
  /** What it is, shown under the name: "You attached", "Made by the AI", "Screenshot of Safari". */
  caption: string
  /** Real size when the chat already knows it (screenshots). */
  width?: number
  height?: number
}

export const pictureKey = {
  attachment: (itemId: string, path: string) => `att:${itemId}:${path}`,
  generated: (itemId: string) => `gen:${itemId}`,
  screen: (shotId: string) => `screen:${shotId}`,
  saved: (itemId: string) => `saved:${itemId}`
}

function shotName(app: string, at: number): string {
  const d = new Date(at)
  const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('.')
  return `Screenshot ${app} ${t}.png`
}

/** A picture taken while the AI works, as the viewer shows it. */
export function pictureOf(it: Extract<TimelineItem, { kind: 'screen' | 'roblox-shot' }>): ChatPicture {
  return it.kind === 'screen'
    ? { key: pictureKey.screen(it.shot.id), source: { kind: 'screen', id: it.shot.id }, name: shotName(it.shot.app, it.shot.at), caption: `Screenshot of ${it.shot.app}`, width: it.shot.width, height: it.shot.height }
    : { key: pictureKey.saved(it.id), source: { kind: 'file', path: it.path }, name: baseName(it.path), caption: 'Screenshot' }
}

export function chatPictures(items: readonly TimelineItem[]): ChatPicture[] {
  const out: ChatPicture[] = []
  for (const it of items) {
    switch (it.kind) {
      case 'user':
        for (const p of it.attachments ?? []) {
          if (isImageName(p)) out.push({ key: pictureKey.attachment(it.id, p), source: { kind: 'file', path: p }, name: baseName(p), caption: 'You attached' })
        }
        break
      case 'generated-image':
        for (const { id, path } of [it, ...(it.more ?? [])]) out.push({ key: pictureKey.generated(id), source: { kind: 'file', path, generated: true }, name: baseName(path), caption: 'Made by the AI' })
        break
      case 'tools':
        for (const step of it.steps) if (step.pictures) out.push(...step.pictures)
        break
      case 'screen':
      case 'roblox-shot':
        out.push(pictureOf(it))
        break
    }
  }
  return out
}

/** Where the picture is a file the user can show in Finder (computer-use screenshots live only inside Helm). */
export function pictureFile(p: ChatPicture): string | null {
  return p.source.kind === 'file' ? p.source.path : null
}
