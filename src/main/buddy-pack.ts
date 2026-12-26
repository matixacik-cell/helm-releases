import { constants, lstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { BUDDY_ROLES, type BuddyPack, type BuddyPacks, type BuddyRole } from '@shared/buddy'

const MAX_BYTES = 256 * 1024
const MAX_POSES = 64
const isFolder = (path: string) => {
  try { return lstatSync(path).isDirectory() } catch { return false }
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A regular text file, read whole. Never through a link, never more than MAX_BYTES. */
async function text(path: string): Promise<string> {
  // Windows has no O_NOFOLLOW, so there this look is what keeps links out.
  if (!lstatSync(path).isFile()) throw new Error('Not a file')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) throw new Error('Invalid file size')
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

async function read(dir: string): Promise<BuddyPack | null> {
  if (!isFolder(dir)) return null
  const raw: unknown = JSON.parse(await text(join(dir, 'pack.json')))
  if (!isObject(raw) || !isObject(raw.poses)) return null
  const poses: Record<string, string> = Object.create(null)
  for (const [pose, file] of Object.entries(raw.poses).slice(0, MAX_POSES)) {
    // Only files that sit in the folder itself.
    if (!/^[\w-]{1,40}$/.test(pose) || typeof file !== 'string' || !/^[\w-]+\.svg$/i.test(file)) continue
    const source = await text(join(dir, file)).catch(() => null)
    if (source) poses[pose] = source
  }
  const first = Object.keys(poses)[0]
  const box = raw.box
  if (!first || !Array.isArray(box) || box.length !== 4 || !box.every((n) => Number.isFinite(n)) || box[2] <= 0 || box[3] <= 0) return null
  const colors: Record<string, BuddyRole> = {}
  for (const [color, role] of Object.entries(isObject(raw.colors) ? raw.colors : {})) {
    const known = BUDDY_ROLES.find((r) => r === role)
    if (known && /^#[0-9a-f]{6}$/i.test(color)) colors[color.toLowerCase()] = known
  }
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : 'Buddy',
    default: typeof raw.default === 'string' && poses[raw.default] ? raw.default : first,
    colors,
    box: box as BuddyPack['box'],
    poses
  }
}

/** Read once. A broken one counts as none, so what comes next in line still shows. */
const readOrNone = (dir: string) => read(dir).catch((e) => {
  console.warn('[helm] The buddy pack could not be read:', e instanceof Error ? e.message : e)
  return null
})

/** The built-in pack shows the app icon when the profile has no drawing or picture. */
export function heroFolder(o: { packaged: boolean; resourcesPath: string; appPath: string }): string {
  return o.packaged ? join(o.resourcesPath, 'hero') : join(o.appPath, 'build', 'hero')
}

/** The pack in this profile and the built-in hero, read once per start. */
export class BuddyPackFolder {
  private own?: Promise<BuddyPack | null>
  private hero?: Promise<BuddyPack | null>
  private dir: string

  constructor(userData: string, private heroDir: string | null, private discard: (path: string) => Promise<void>) {
    this.dir = join(userData, 'buddy')
  }

  async load(): Promise<BuddyPacks> {
    this.own ??= readOrNone(this.dir)
    this.hero ??= this.heroDir ? readOrNone(this.heroDir) : Promise.resolve(null)
    const [own, hero] = await Promise.all([this.own, this.hero])
    return { own, hero }
  }

  async remove() {
    if (isFolder(this.dir)) await this.discard(this.dir)
    this.own = Promise.resolve(null)
  }
}
