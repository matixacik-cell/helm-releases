/**
 * Files dropped anywhere on a chat go to that pane's message box. Each mounted
 * composer registers here under its pane; the drop area hands the files over.
 */
type Take = (files: File[]) => void

const takers = new Map<string, Take>()

export function registerComposerDrop(paneId: string, take: Take): () => void {
  takers.set(paneId, take)
  return () => {
    if (takers.get(paneId) === take) takers.delete(paneId)
  }
}

/** False when that pane has no message box to take them. */
export function dropIntoComposer(paneId: string, files: File[]): boolean {
  const take = takers.get(paneId)
  if (!take) return false
  take(files)
  return true
}
