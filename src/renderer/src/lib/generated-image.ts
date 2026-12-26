/**
 * Loads a generated picture's preview (data URL) from main. Screenshot scenarios swap the
 * loader (`setGeneratedImageLoader`) so a picture shows without a real file on disk.
 */
type Loader = (path: string) => Promise<string | null>

const cache = new Map<string, Promise<string | null>>()

const fromMain: Loader = (path) => {
  const api = typeof window !== 'undefined' ? window.helm?.attach : undefined
  return api ? api.thumbnail(path, 720).catch(() => null) : Promise.resolve(null)
}

let loader: Loader = fromMain

export function setGeneratedImageLoader(next: Loader | null): void {
  loader = next ?? fromMain
  cache.clear()
}

export function loadGeneratedImage(path: string): Promise<string | null> {
  let p = cache.get(path)
  if (!p) {
    p = loader(path)
    cache.set(path, p)
  }
  return p
}
