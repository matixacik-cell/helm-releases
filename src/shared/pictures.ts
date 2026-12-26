/**
 * The in-app picture viewer's main-side calls (src/main/pictures.ts): the full picture,
 * Copy picture and Save as. A picture is a file on this computer (`path`) or, for a
 * computer-use screenshot that only lives in main, the bytes the window already has.
 */

/** Which picture: a file on this computer, or a data: URL with the name to save it as. */
export type PictureRef = { path: string } | { dataUrl: string; name: string }

/** The full picture for the viewer. `width`/`height` are its real pixels (0 when unknown). */
export interface LoadedPicture {
  url: string
  width: number
  height: number
}

export const PICTURES_IPC = {
  /** invoke(path: string) -> LoadedPicture | null (null = not an image, gone or too big) */
  load: 'helm:pictures:load',
  /** invoke(PictureRef) -> boolean (true = the picture is on the clipboard) */
  copy: 'helm:pictures:copy',
  /** invoke(PictureRef) -> string | null (where it was saved; null = the user cancelled) */
  save: 'helm:pictures:save'
} as const

export interface PicturesApi {
  load(path: string): Promise<LoadedPicture | null>
  copy(ref: PictureRef): Promise<boolean>
  save(ref: PictureRef): Promise<string | null>
}
