/**
 * Plan mode's Save button: writes the plan to docs/plans/<slug>.md inside the
 * chat's folder (never overwrites: a second plan with the same name gets -2, -3...).
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { parsePlan, planHeadline, planSlug } from '@shared/plan'

export function savePlan(dir: string, title: string, text: string): string {
  if (!dir || !isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('The chat folder is missing, so the plan could not be saved.')
  if (!text.trim()) throw new Error('This plan is empty.')
  const folder = join(dir, 'docs', 'plans')
  mkdirSync(folder, { recursive: true })
  const slug = planSlug(planHeadline(parsePlan(text)) || title)
  let file = join(folder, `${slug}.md`)
  for (let n = 2; existsSync(file); n++) file = join(folder, `${slug}-${n}.md`)
  writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`, { flag: 'wx' })
  return relative(dir, file)
}
