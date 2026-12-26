import { constants, lstatSync } from 'node:fs'
import { open, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { BUDDY_FILES, type BuddyFile } from '@shared/settings'

const MAX_BYTES = 10 * 1024 * 1024
const extensions = BUDDY_FILES.map((name) => name.slice('buddy.'.length))

// Only the native picker supplies a path. A drop-in must be a regular file in this profile.
async function read(path: string) {
  const ext = extname(path).slice(1).toLowerCase()
  const name = BUDDY_FILES.find((file) => file === `buddy.${ext}`)
  if (!name) throw new Error('Unsupported picture')
  // Windows has no O_NOFOLLOW, so there this look is what keeps links out.
  if (!lstatSync(path).isFile()) throw new Error('Not a file')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) throw new Error('Invalid picture size')
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== stat.size) throw new Error('Incomplete picture')
    const mime = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext
    return { name, bytes, url: `data:image/${mime};base64,${bytes.toString('base64')}` }
  } finally {
    await file.close()
  }
}

export class BuddyPicture {
  private pending?: { id: string; name: BuddyFile; bytes: Buffer }
  current: BuddyFile | ''

  constructor(private dir: string, saved: BuddyFile | '') {
    const present = (name: BuddyFile) => {
      try { return lstatSync(join(dir, name)).isFile() } catch { return false }
    }
    this.current = saved && present(saved) ? saved : BUDDY_FILES.find(present) ?? ''
  }

  async load() {
    return this.current ? (await read(join(this.dir, this.current))).url : null
  }

  // Keep the exact bytes Chromium will decode, so changing the source during preview
  // cannot swap the picture. The page can accept or discard it, never supply bytes or a path.
  async choose(pick: (extensions: string[]) => Promise<string | undefined>) {
    const path = await pick(extensions)
    if (!path) return null
    const { name, bytes, url } = await read(path)
    const id = randomUUID()
    this.pending = { id, name, bytes }
    return { id, url }
  }

  async finish(id: string, accepted: boolean) {
    const pending = this.pending
    if (!pending || pending.id !== id) throw new Error('Picture selection expired')
    this.pending = undefined
    if (!accepted) return this.current
    const { name, bytes } = pending
    const tmp = join(this.dir, `.buddy-${id}.tmp`)
    try {
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
      await rename(tmp, join(this.dir, name))
    } catch (e) {
      await unlink(tmp).catch(() => {})
      throw e
    }
    if (this.current && this.current !== name) {
      try {
        await this.remove()
      } catch (e) {
        await unlink(join(this.dir, name)).catch(() => {})
        throw e
      }
    }
    this.current = name
    return name
  }

  async remove() {
    this.pending = undefined
    if (this.current) await unlink(join(this.dir, this.current)).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    this.current = ''
  }
}
