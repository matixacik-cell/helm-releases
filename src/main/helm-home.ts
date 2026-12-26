/**
 * Helm's own folder (`~/Helm`) and what the / menu lists:
 * - the user's Claude skills: `~/.claude/skills/<folder>/SKILL.md` (READ ONLY: Helm never writes there),
 * - the user's custom commands: `~/Helm/commands/<name>.md` (one file = one /command),
 * - Helm's instructions (the system prompt): `~/Helm/instructions.md`.
 *
 * Test knobs: HELM_HOME (instead of ~/Helm), HELM_SKILLS_DIR (instead of ~/.claude/skills).
 * No Electron imports, so it is unit-tested on temp folders.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { DATA_NAME } from '@shared/edition'
import type { CommandCatalog, CustomCommand, InstructionsInfo, SkillInfo } from '@shared/ipc'

type Env = Record<string, string | undefined>

export function helmHome(env: Env = process.env): string {
  return env.HELM_HOME?.trim() || join(homedir(), DATA_NAME)
}
export function skillsDir(env: Env = process.env): string {
  return env.HELM_SKILLS_DIR?.trim() || join(homedir(), '.claude', 'skills')
}
export function commandsDir(env: Env = process.env): string {
  return join(helmHome(env), 'commands')
}
export function instructionsPath(env: Env = process.env): string {
  return join(helmHome(env), 'instructions.md')
}

/** Bigger files are skipped (a SKILL.md or command is a page of text, not megabytes). */
const MAX_BYTES = 256 * 1024
const MAX_DESCRIPTION = 200

function readSmall(path: string): string | undefined {
  try {
    const st = statSync(path) // follows symlinks (skills are often linked in)
    if (!st.isFile() || st.size > MAX_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/* ---------------------------------------------------------------- frontmatter */

export interface Frontmatter {
  data: Record<string, string>
  body: string
}

function unquote(v: string): string {
  const t = v.trim()
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const inner = t.slice(1, -1)
    return t.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, ' ') : inner.replace(/''/g, "'")
  }
  return t
}

/**
 * The `---` block at the top of a markdown file, YAML-ish: top-level `key: value`,
 * quoted values, `|` / `>` block scalars and indented continuation lines. Anything
 * nested (lists, maps) is skipped. No frontmatter = empty data, whole text as body.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const lines = src.split('\n')
  if (lines[0]?.trim() !== '---') return { data: {}, body: src }
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l))
  if (end < 0) return { data: {}, body: src }
  const data: Record<string, string> = {}
  let i = 1
  while (i < end) {
    const line = lines[i]!
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    i++
    if (!m) continue
    const key = m[1]!.toLowerCase()
    let raw = m[2]!
    if (!/^\s*["']/.test(raw)) raw = raw.replace(/\s+#.*$/, '') // YAML comment
    const cont: string[] = []
    while (i < end && (/^\s+\S/.test(lines[i]!) || lines[i]!.trim() === '')) {
      cont.push(lines[i]!)
      i++
    }
    const block = /^([|>])[+-]?\s*$/.exec(raw.trim())
    if (block) {
      const parts = cont.map((l) => l.trim())
      while (parts.length && parts[parts.length - 1] === '') parts.pop()
      data[key] = block[1] === '|' ? parts.join('\n') : parts.filter(Boolean).join(' ')
    } else if (raw.trim() === '' && cont.some((l) => /^\s+-\s/.test(l))) {
      continue // a list: not a string field
    } else {
      data[key] = [unquote(raw), ...cont.map((l) => l.trim()).filter(Boolean)].join(' ').trim()
    }
  }
  return { data, body: lines.slice(end + 1).join('\n') }
}

/** First real line of text (headings lose their #), for files without a description. */
function firstLine(body: string): string {
  for (const l of body.split('\n')) {
    const t = l.trim().replace(/^#+\s*/, '')
    if (t && !t.startsWith('<!--')) return t
  }
  return ''
}

function clip(s: string, max = MAX_DESCRIPTION): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

/** "My Thing!" -> "my-thing" (what follows the "/" in the menu). */
export function commandName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/* ---------------------------------------------------------------- skills */

/** Every `<dir>/<folder>/SKILL.md`, sorted by name. Odd, empty or unreadable entries are skipped. */
export function listSkills(dir: string): SkillInfo[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const seen = new Set<string>()
  const out: SkillInfo[] = []
  for (const folder of names.sort()) {
    if (folder.startsWith('.')) continue
    const path = join(dir, folder, 'SKILL.md')
    const text = readSmall(path)
    if (text === undefined || !text.trim()) continue
    const { data, body } = parseFrontmatter(text)
    const name = commandName(data.name || folder) || commandName(folder)
    if (!name || seen.has(name)) continue
    seen.add(name)
    const full = data.description || firstLine(body)
    // The Skills page's side sheet shows the whole description; the / menu keeps the short one.
    out.push({ name, description: clip(full), path, ...(full.replace(/\s+/g, ' ').trim().length > MAX_DESCRIPTION ? { details: clip(full, 1500) } : {}) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/* ---------------------------------------------------------------- custom commands */

export const COMMANDS_README = `# Tinihero commands

One .md file in this folder = one / command in Tinihero.

- The file name is the command: \`fix-typos.md\` becomes /fix-typos.
- The file's text is what Tinihero types into the message box when you pick it.
  You can edit it there before you press Enter.
- Optional: a short description for the menu, at the very top of the file:

    ---
    description: Fix spelling mistakes on the page
    ---
    Check every page of this site for spelling mistakes and fix them.

Tinihero reads this folder every time you type "/", so new files show up at once.
This README is not a command.
`

/** Make `~/Helm/commands` with its README the first time. Never overwrites. */
export function ensureCommandsDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
  const readme = join(dir, 'README.md')
  if (!existsSync(readme)) writeFileSync(readme, COMMANDS_README)
}

/** Every `<dir>/*.md` except the README. Built-in command names are left to the caller to skip. */
export function listCustomCommands(dir: string): CustomCommand[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const seen = new Set<string>()
  const out: CustomCommand[] = []
  for (const file of names.sort()) {
    if (!/\.md$/i.test(file) || /^readme\.md$/i.test(file) || file.startsWith('.')) continue
    const path = join(dir, file)
    const text = readSmall(path)
    if (text === undefined) continue
    const { data, body } = parseFrontmatter(text)
    const prompt = body.trim()
    const name = commandName(basename(file, file.slice(file.lastIndexOf('.'))))
    if (!prompt || !name || seen.has(name)) continue
    seen.add(name)
    out.push({ name, description: clip(data.description || firstLine(prompt)), path, body: prompt })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export function commandCatalog(env: Env = process.env): CommandCatalog {
  const dir = commandsDir(env)
  try {
    ensureCommandsDir(dir)
  } catch {
    // read-only home: list what is there
  }
  return { skills: listSkills(skillsDir(env)), commands: listCustomCommands(dir), commandsDir: dir }
}

/* ---------------------------------------------------------------- instructions */

/** Biggest instructions file Helm sends (a runaway file must not eat the context). */
export const MAX_INSTRUCTIONS_CHARS = 32_000

/** The user's instructions, created from the default on first use. A file that cannot be read = the default. */
export function readInstructions(path: string, defaultText: string): InstructionsInfo {
  if (!existsSync(path)) {
    try {
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, `${defaultText.trim()}\n`)
    } catch {
      return { text: defaultText.trim(), path, defaultText: defaultText.trim() }
    }
  }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    text = defaultText
  }
  return { text: text.trim().slice(0, MAX_INSTRUCTIONS_CHARS), path, defaultText: defaultText.trim() }
}

export function saveInstructions(path: string, text: string, defaultText: string): InstructionsInfo {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim()
  if (clean.length > MAX_INSTRUCTIONS_CHARS) throw new Error(`Too long: keep it under ${MAX_INSTRUCTIONS_CHARS.toLocaleString('en-US')} characters.`)
  mkdirSync(join(path, '..'), { recursive: true })
  // Empty means "back to the default" (an empty system prompt would only confuse the AI).
  writeFileSync(path, `${clean || defaultText.trim()}\n`)
  return readInstructions(path, defaultText)
}

export function resetInstructions(path: string, defaultText: string): InstructionsInfo {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${defaultText.trim()}\n`)
  return readInstructions(path, defaultText)
}
