/**
 * The gear menu's "Check for updates": asks main's updater to check now and
 * says what happened in one toast. A found update downloads and, once its
 * signature is checked, the usual "Restart to update" card appears.
 */
import type { UpdateCheck } from '@shared/ipc'
import { updateFailureSentence } from '@shared/update-failure'

export function updateMessage(r: UpdateCheck | null): string {
  if (!r) return 'Tinihero could not check for updates right now.'
  if (!r.enabled) return `This copy of Tinihero (${r.current}) does not update itself. The installed Tinihero does.`
  if (r.state === 'ready') return `Tinihero ${r.version ?? ''} is ready. Restart to update.`.replace('  ', ' ')
  if (r.state === 'downloading') return `Downloading Tinihero ${r.version ?? 'update'}${r.total ? `, ${Math.floor(((r.received ?? 0) / r.total) * 100)}%` : ''}. It shows at the bottom left.`
  if (r.state === 'error') return updateFailureSentence(r.failure)
  return `You have the latest Tinihero (${r.current}).`
}

export async function checkForUpdates(toast: (text: string) => void): Promise<void> {
  const api = window.helm?.update
  if (!api?.check) {
    toast(updateMessage(null))
    return
  }
  toast('Checking for updates…')
  const r = await api.check().catch(() => null)
  toast(updateMessage(r))
}
