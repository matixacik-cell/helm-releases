/**
 * The AI's working plan (Pi's `helm-plan` command and Claude's checklist tool).
 * Electron-free: engines import this.
 */
import { join } from 'node:path'
import type { TodoItem } from '@shared/engine'
import { checklistTool } from './bin/checklist.mjs'

export const CLAUDE_CHECKLIST_SERVER = 'helm-plan'
export const CLAUDE_CHECKLIST_TOOL = `mcp__${CLAUDE_CHECKLIST_SERVER}__${checklistTool.name}`

export function planBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'plan', 'bin')
}

/** What a Pi chat needs to offer `helm-plan`. */
export interface PlanTool {
  /** Folder with `helm-plan` (+ .cmd), put first on PATH. */
  binDir: string
  /** A Node runtime for the tool (Helm's own Electron binary). */
  nodePath: string
  /** Folder of the per-chat plan files. */
  plansDir: string
}

/** The plan file of one chat (safe file name). */
export function planFile(plansDir: string, chatId: string): string {
  return join(plansDir, `${chatId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
}

export function planEnv(tool: PlanTool, chatId: string): Record<string, string> {
  return { HELM_PLAN_FILE: planFile(tool.plansDir, chatId), HELM_PLAN_NODE: tool.nodePath }
}

/** A bare `helm-plan ...` command (no shell operators): its tool row is hidden, the checklist shows instead. */
export function isPlanCommand(cmd: string): boolean {
  return /^helm-plan(\s+[^;&|`$<>()\n\\]*)?$/.test(cmd.trim())
}

/** Any command that may print a helm-plan checklist. */
export function mentionsPlan(cmd: string): boolean {
  return /(^|[\s;&|(])helm-plan(\s|$)/.test(cmd)
}

/** Plain-English title of a helm-plan call. */
export function planCommandTitle(cmd: string): string | undefined {
  const m = /^\s*helm-plan(?:\s+([a-z-]+))?/.exec(cmd.split('\n')[0] ?? '')
  if (!m) return undefined
  switch (m[1] ?? 'show') {
    case 'set':
      return 'Wrote a plan'
    case 'add':
      return 'Added to the plan'
    case 'start':
      return 'Started a plan step'
    case 'done':
    case 'check':
      return 'Checked off a plan step'
    case 'show':
    case 'list':
      return 'Looked at the plan'
    default:
      return 'Updated the plan'
  }
}

const LINE = /^\[( |>|x)\] (\w+)\. (.+)$/
const STATUS = { ' ': 'pending', '>': 'in_progress', x: 'done' } as const

/**
 * The checklist helm-plan printed (`Plan: 1 of 3 done` + `[x] 1. text` lines; the last one) ->
 * the whole plan. undefined = not a plan printout (an error, other output).
 */
export function parsePlanOutput(text: string): TodoItem[] | undefined {
  const lines = text.replace(/\r/g, '').split('\n')
  // The last checklist wins (a chained command may print several).
  let head = -1
  lines.forEach((l, i) => {
    if (/^Plan: (\d+ of \d+ done|\(empty\))\s*$/.test(l.trim())) head = i
  })
  if (head < 0) return undefined
  if (/\(empty\)/.test(lines[head]!)) return []
  const items: TodoItem[] = []
  for (const raw of lines.slice(head + 1)) {
    const m = LINE.exec(raw.trim())
    if (!m) break
    items.push({ id: m[2]!, text: m[3]!.trim(), status: STATUS[m[1] as keyof typeof STATUS] })
  }
  return items
}
