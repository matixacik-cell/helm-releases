/** Small shared helpers of the friend-chat views: a friend's character, and which workspace row shows them. */
import { avatarLook, type AvatarLook } from '@shared/avatar'
import type { SharedProject } from '@shared/together'
import type { Project } from '../../types'
import { sharedFor } from '../together/sync'

const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()

const LOOKS_KEY = 'helm.friend-looks.v1'
let looks: Record<string, AvatarLook> | null = null

function remembered(): Record<string, AvatarLook> {
  if (looks) return looks
  try {
    looks = JSON.parse(localStorage.getItem(LOOKS_KEY) ?? '{}') as Record<string, AvatarLook>
  } catch {
    looks = {}
  }
  return looks
}

/** Their character as presence draws it; while they are away, as it last was; else the one their id gives. */
export function friendLook(shared: readonly SharedProject[], workspace: string, id: string): AvatarLook {
  const person = shared.find((p) => p.workspace === workspace)?.people.find((x) => x.id === id)
  const known = remembered()
  if (!person) return avatarLook({ id, ...known[id] })
  const look = avatarLook(person)
  if (known[id]?.color !== look.color || known[id]?.shape !== look.shape) {
    known[id] = look
    try {
      localStorage.setItem(LOOKS_KEY, JSON.stringify(known))
    } catch {
      // no storage: an offline friend shows the character their id gives
    }
  }
  return look
}

/**
 * The shared project this workspace row stands for: only the workspace that IS the shared folder.
 * A workspace inside a shared folder is a workspace of its own, private until it gets its own code.
 */
export function sharedOfRow(shared: readonly SharedProject[], _projects: readonly Project[], project: Project): SharedProject | null {
  return sharedFor(shared, project.path)
}

/** This person's workspaces that a shared project's friends may see: only the shared folder itself. */
export function projectsOfShared(projects: readonly Project[], workspace: string): Project[] {
  return projects.filter((p) => norm(p.path) === norm(workspace))
}
