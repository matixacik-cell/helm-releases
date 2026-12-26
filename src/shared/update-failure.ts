/**
 * Why an update did not happen, in one plain sentence (the sidebar card and the
 * "Check for updates" toast). Main's raw reason stays in the update log.
 */
export type UpdateFailure =
  /** The update server could not be reached. Quiet: only "Check for updates" says so. */
  | 'check'
  | 'download'
  | 'signature'
  /** The downloaded file changed between the check and the install. */
  | 'changed'
  /** Mac: Helm is somewhere it cannot replace itself. */
  | 'location'
  | 'install'

/** Where a friend can get the installer by hand when an update cannot finish. */
export const UPDATE_DOWNLOAD_PAGE = 'https://github.com/matixacik-cell/tinihero/releases/latest'

const SENTENCES: Record<UpdateFailure, string> = {
  check: 'Tinihero could not reach the update server. Check your internet and try again.',
  download: 'The update could not be downloaded. Tinihero will try again later.',
  signature: 'The update was refused because it is not signed by Tinihero.',
  changed: 'The update was refused because the file changed after it was checked.',
  location: 'Tinihero cannot update itself from where it is. Move it to your Applications folder.',
  install: 'The update could not finish installing, so Tinihero is still on the old version.'
}

export function updateFailureSentence(failure: UpdateFailure | undefined): string {
  return SENTENCES[failure ?? 'download']
}

/** A failure worth a card. The server being unreachable is not: laptops go offline all the time. */
export function updateFailureShowsCard(failure: UpdateFailure | undefined): boolean {
  return failure !== undefined && failure !== 'check'
}
