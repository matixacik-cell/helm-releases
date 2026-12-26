/**
 * Working together: the people in a shared project, drawn as little avatars. Who is who,
 * their color, what their Helm is doing. Pure, so the tests check the words.
 */
import { avatarLook, defaultAvatar, type AvatarLook } from '@shared/avatar'
import { BLOB_COLOR_IDS, blobColorId } from '@shared/blob'
import type { Person as SharedPerson } from '@shared/together'

/**
 * One person in a shared project (helm-together's live channel). `editing` is optional here: the avatars never need it.
 */
export type Person = Omit<SharedPerson, 'editing'> & { editing?: string[] }

/** "just now", "2 min ago", "1 h ago". */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

export interface AvatarPerson extends Person {
  look: AvatarLook
}

/** Me first, then the others. Two people still on the same id default never look alike on one screen. */
export function avatarPeople(people: readonly Person[]): AvatarPerson[] {
  const sorted = [...people.filter((p) => p.me), ...people.filter((p) => !p.me)]
  const taken = new Set<string>()
  return sorted.map((p) => {
    let look = avatarLook(p)
    // Everyone is the same bot; only the colour tells them apart.
    const key = (l: AvatarLook) => blobColorId(l.color)
    const d = defaultAvatar(p.id)
    if (taken.has(key(look)) && look.color === d.color && look.shape === d.shape && look.character === d.character) {
      // Same id default as someone already shown: the next colour instead.
      const start = BLOB_COLOR_IDS.indexOf(blobColorId(look.color))
      for (let i = 1; i < BLOB_COLOR_IDS.length; i++) {
        const next = { ...look, color: BLOB_COLOR_IDS[(start + i) % BLOB_COLOR_IDS.length]! }
        if (!taken.has(key(next))) {
          look = next
          break
        }
      }
    }
    taken.add(key(look))
    return { ...p, look }
  })
}

/** What their Helm does, in a few words ("making the boss slower", "idle"). */
export function doing(p: Pick<Person, 'working' | 'activity'>): string {
  if (p.activity.trim()) return p.activity.trim()
  return p.working ? 'working' : 'idle'
}

/** The hover text: "Parker · making the boss slower · 2 min ago" / "Morgan (you) · idle". */
export function avatarTooltip(p: Person, now: number): string {
  if (p.me) return `${p.name} (you) · ${doing(p)}`
  const what = doing(p)
  return what === 'idle' ? `${p.name} · idle · ${ago(p.at, now)}` : `${p.name} · ${what} · ${ago(p.at, now)}`
}

/** Under the avatars: the other people's live lines ("Parker's Helm: making the boss slower · 1 min ago"). Idle people stay quiet. */
export function activityLines(people: readonly Person[], now: number): { id: string; text: string }[] {
  return people
    .filter((p) => !p.me && (p.working || p.activity.trim()))
    .map((p) => ({ id: p.id, text: `${p.name}'s Tinihero: ${doing(p)} · ${ago(p.at, now)}` }))
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p

/** The pill's one line: "Parker · editing LoginPage.tsx", "Parker · thinking", "Parker · idle 5 min". */
export function pillLine(p: Person, now: number): string {
  const file = p.editing?.[0]
  if (file) return `${p.name} · editing ${baseName(file)}`
  if (p.activity.trim()) return `${p.name} · ${p.activity.trim()}`
  if (p.working) return `${p.name} · thinking`
  const minutes = Math.round((now - p.at) / 60_000)
  return `${p.name} · idle${minutes >= 1 ? ` ${minutes} min` : ''}`
}

/** With several friends, the one doing something most recently. */
export function latestFriend<T extends Person>(friends: readonly T[]): T | null {
  const score = (p: Person) => (p.working ? 1e15 : 0) + p.at
  return [...friends].sort((a, b) => score(b) - score(a))[0] ?? null
}

/** This chat's refused edit, while that friend is still on that file (a minute at most). */
export function waitingFor(wait: { by: string; path: string; at: number } | undefined, friends: readonly Person[], now: number): { by: string; file: string } | null {
  if (!wait || now - wait.at > 60_000) return null
  const friend = friends.find((f) => f.name === wait.by)
  if (!friend?.editing?.some((e) => baseName(e) === baseName(wait.path))) return null
  return { by: wait.by, file: baseName(wait.path) }
}

/** The quiet timeline line for one sync: one line, however many files. */
export function pulledNote(by: readonly string[], files: readonly string[]): string {
  const who = by.length ? by.join(' and ') : 'Your friend'
  const first = baseName(files[0] ?? '')
  return `${who} changed ${first}${files.length > 1 ? ` and ${files.length - 1} more` : ''} · synced`
}
