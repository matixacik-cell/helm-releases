/**
 * What a brain's shell may do. The `ask` verdict becomes a card only in a Hero's chat (server.ts); every other
 * chat follows its access mode.
 * Both brains ask this before every shell command (server.ts: Claude through a PreToolUse hook in
 * Helm's own --settings, Pi through Helm's bundled tool_call extension):
 *
 * - Keystrokes and clicks sent from the shell are refused: they would skip Helm's cursor, glow, safety
 *   rules and Esc. The AI gets one line telling it to use the computer tool.
 * - Deleting outside the task's own folder is an `ask`. Inside it is normal coding and does not ask.
 *   The system's temp folders do not ask either (nothing of the user's lives there).
 *
 * The cage (cageAllows) is for test runs of a REAL model on the fake Mac only: nothing but
 * helm-computer and helm-plan may run.
 *
 * Pure (paths and files come in through ShellContext), so it is unit-tested directly. It reads what a
 * command says: a compiled program, or a script that deletes by itself, is not seen.
 *
 * Windows gets the same two rules. Git Bash commands go through the POSIX reading below with paths in
 * Git Bash's form (dialects.ts); PowerShell and cmd, at the top level or nested in another shell, have
 * their own readers. Anything a reader cannot place counts as unknown, and an unknown delete asks.
 */
import { posix } from 'node:path'
import { shellTokens } from '@shared/step-titles'
import { SUBSHELL_CLOSE, SUBSHELL_OPEN, SUB_WORD, canonWindowsPath, cmdPayload, cmdSegments, driveForm, hasGroupMark, posixGroups, posixSubstitutions, powershellPayload, psCodeOnly, psSegments, psSubexpressions, subWord, type Dialect, type NestedShell, type Seg } from './dialects'

export const REFUSE_INPUT = 'Tinihero does not send keystrokes or clicks from the shell. Use the computer tool instead: that way the user sees it, and Esc and the safety rules apply.'
export const CAGE_REFUSAL = 'Blocked: in this test run only helm-computer and helm-plan can run.'

export type ShellVerdict = { kind: 'allow' } | { kind: 'refuse'; reason: string } | { kind: 'ask'; title: string; detail: string }

export interface ShellContext {
  /** Where the command starts. */
  cwd: string
  /** The task's own folder. */
  workspace: string
  home: string
  /** Folders whose contents may be deleted without asking. */
  tempDirs: readonly string[]
  /** A script's text (null = not readable). */
  readFile?: (path: string) => string | null
  /** The real path of something that exists (throws otherwise). */
  realpath?: (path: string) => string
  /** win32: cwd, workspace, home and tempDirs are in Git Bash's form (/c/Users/me), and case does not count. */
  platform?: NodeJS.Platform
  /** An enclosing command went to a folder only known when it runs, so `cwd` cannot be trusted. */
  cwdUnknown?: boolean
}

const ALLOW: ShellVerdict = { kind: 'allow' }
const INTERPRETER = /^(osascript|python[\d.]*|py|node|ruby|perl|swift|sh|bash|zsh|dash|php|lua|wscript|cscript)$/
const SHELLS = /^(sh|bash|zsh|dash)$/
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'caffeinate', 'nice', 'builtin'])

/** Text that drives the keyboard or mouse (AppleScript, JXA, CGEvent, the usual libraries). */
const INPUT_CODE: readonly RegExp[] = [
  /system events[\s\S]*\b(keystroke|key code|key down|key up|click|perform action|set (the )?value of)\b/i,
  /\bCGEvent(Create\w*|Post\w*|SetType)\b|\bpyautogui\b|\bpynput\b|\brobotjs\b|@nut-tree|\bAXUIElementPerformAction\b|\bkAXPressAction\b/,
  /\bForms\.SendKeys\b|\bWScript\.Shell\b[\s\S]{0,4000}?\.SendKeys\b|\buser32\b[\s\S]{0,4000}?\b(SendInput|keybd_event|mouse_event|SetCursorPos)\b/i
]
const INPUT_PROGRAMS = new Set(['cliclick', 'xdotool', 'ydotool', 'autohotkey', 'autohotkey32', 'autohotkey64', 'autohotkeyu64', 'ahk', 'autoit3'])
const NIRCMD_INPUT = /^(sendkey|sendkeypress|sendmouse|setcursor|setcursorwin)$/i
/** AppleScript that deletes through the Finder, and code that deletes by a call. */
const FINDER_DELETE = /finder[\s\S]*\b(delete\b|empty(\s+the)?\s+trash|move\b[\s\S]*\bto\s+(the\s+)?trash)/i
const CODE_DELETE = /\b(shutil\.rmtree|os\.(remove|unlink|rmdir)|fs\.(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)|rimraf|FileUtils\.rm\w*|trashItem|removeItem)\b/
const PS_CODE_DELETE = /\[(System\.)?IO\.(File|Directory)\]::Delete\b|\bFileSystem\]::Delete(File|Directory)\b/i

/** Simple commands, with their pipes. Heredoc bodies are not commands. */
function segments(text: string): Seg[] {
  const out: Seg[] = []
  let cur: string[] = []
  let redirect = false
  let piped: Seg | undefined
  const flush = (next?: 'pipe') => {
    let seg: Seg | undefined
    if (cur.length) {
      seg = { argv: cur, ...(piped ? { from: piped } : {}) }
      out.push(seg)
    }
    cur = []
    piped = next === 'pipe' ? seg : undefined
  }
  for (const t of shellTokens(text)) {
    if ('op' in t) {
      if (t.op === '>' || t.op === '>>' || t.op === '<' || t.op === '<<') redirect = true
      else flush(t.op === '|' ? 'pipe' : undefined)
      continue
    }
    if (redirect) {
      redirect = false
      continue
    }
    cur.push(t.word)
  }
  flush()
  return out
}

/** One command that writes several files, a heredoc each: a line that can only be that, for a file no shell runs. */
const FILE_WORD = String.raw`[\w./][\w./-]*`
const STEP = `(?:mkdir -p|cd)(?: ${FILE_WORD})+`
const TEXT_FILE = String.raw`${FILE_WORD}\.(?:[cm]?[jt]sx?|json|md|txt|csv|css|html|svg|xml|ya?ml|toml|py|rs|go|java|swift|sql)`
const STEP_LINE = new RegExp(`^(?:${STEP}(?: && ${STEP})*)?$`)
const WRITE_LINE = new RegExp(`^(?:${STEP} && )*cat (?:>>? ?${TEXT_FILE} <<'(\\w+)'|<<'(\\w+)' >>? ?${TEXT_FILE})$`)
/** Runs a file's text in this shell, whatever the file is called. */
const RUNS_TEXT = /(^|[\s;&|(`])(\.|source|eval)\s/m

/**
 * The files' text apart from the commands, read from the first line on. The first line that is anything else ends it:
 * from there the command is judged whole, as if this did not exist.
 */
function writtenFiles(command: string): { head: string; body: string; bodyExpands: boolean } | null {
  const lines = command.split('\n')
  const head: string[] = []
  const bodies: string[] = []
  let i = 0
  while (i < lines.length) {
    const m = WRITE_LINE.exec(lines[i]!)
    if (!m && !STEP_LINE.test(lines[i]!)) break
    if (m) {
      const end = lines.indexOf(m[1] ?? m[2]!, i + 1)
      if (end < 0 || lines[i + 1]!.startsWith('#!')) break
      bodies.push(lines.slice(i + 1, end).join('\n'))
      head.push(lines[i]!)
      i = end + 1
    } else head.push(lines[i++]!)
  }
  const rest = lines.slice(i).join('\n')
  if (!bodies.length || RUNS_TEXT.test(rest)) return null
  return { head: [...head, rest].join('\n'), body: bodies.join('\n'), bodyExpands: false }
}

function splitHeredoc(command: string): { head: string; body: string | null; bodyExpands: boolean } {
  const files = writtenFiles(command)
  if (files) return files
  const m = /<<-?\s*(['"]?)(\w+)['"]?/.exec(command)
  const nl = command.indexOf('\n')
  if (!m || nl < 0 || m.index > nl) return { head: command, body: null, bodyExpands: false }
  const rest = command.slice(nl + 1).split('\n')
  const end = rest.indexOf(m[2]!)
  return { head: [command.slice(0, nl), ...(end >= 0 ? rest.slice(end + 1) : [])].join('\n'), body: rest.slice(0, end >= 0 ? end : undefined).join('\n'), bodyExpands: !m[1] }
}

/** Words that only steer the shell: the command comes after them. */
const COMPOUND = new Set(['if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', 'esac', 'in', '!', '{', '}', 'coproc'])
/** The rest of the segment is a variable and a list (or a value to match), not a command. */
const HEADER_ONLY = new Set(['for', 'select', 'case'])

/** The program and its arguments, past `FOO=1`, sudo, env, shell keywords and the like. */
function bare(argv: readonly string[]): string[] {
  let i = 0
  while (i < argv.length) {
    const w = argv[i]!
    if (HEADER_ONLY.has(w)) return []
    if (w === 'function') i += 2
    else if (COMPOUND.has(w)) i++
    else if (/^\w+=/.test(w)) i++
    else if (WRAPPERS.has(posix.basename(w))) {
      i++
      while (i < argv.length && argv[i]!.startsWith('-')) i++
    } else if (posix.basename(w) === 'timeout') i += 2
    else break
  }
  return argv.slice(i)
}

const base = (w: string) => (w.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '')
const drivesInput = (code: string) => INPUT_CODE.some((r) => r.test(code))

/** The first argument that names a script to run (not a flag or inline code). */
function scriptArg(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '-e' || a === '-c' || a === '-m') return undefined
    if (!a.startsWith('-')) return a
  }
  return undefined
}

const isWin = (ctx: ShellContext) => ctx.platform === 'win32'
const fold = (s: string, ctx: ShellContext) => (isWin(ctx) ? s.toLowerCase() : s)

function expand(word: string, ctx: ShellContext, cwd: string, dialect: Dialect = 'posix'): string | null {
  if (isWin(ctx) || dialect !== 'posix') return expandWindowsAware(word, ctx, cwd, dialect)
  let w = word
  if (w === '~' || w.startsWith('~/')) w = ctx.home + w.slice(1)
  w = w.replace(/\$\{?HOME\}?/g, ctx.home).replace(/\$\{?PWD\}?/g, cwd)
  if (ctx.tempDirs[0]) w = w.replace(/\$\{?TMPDIR\}?/g, ctx.tempDirs[0])
  return /[$`]|^~/.test(w) ? null : w
}

/** Variables of all three dialects, then (on Windows) one path form. */
function expandWindowsAware(word: string, ctx: ShellContext, cwd: string, dialect: Dialect): string | null {
  const form = (p: string) => (isWin(ctx) ? driveForm(p) : p)
  const home = form(ctx.home)
  const here = form(cwd)
  const temp = ctx.tempDirs[0] ? form(ctx.tempDirs[0]) : undefined
  let w = word
  if (w === '~' || w.startsWith('~/') || w.startsWith('~\\')) w = home + w.slice(1)
  if (dialect === 'cmd') {
    w = w.replace(/%(USERPROFILE|HOME)%/gi, home).replace(/%CD%/gi, here)
    if (temp) w = w.replace(/%(TEMP|TMP)%/gi, temp)
  } else {
    w = w.replace(/\$\{?(env:)?(HOME|USERPROFILE)\}?/gi, home).replace(/\$\{?PWD\}?/gi, here)
    if (temp) w = w.replace(/\$\{?(env:)?(TMPDIR|TEMP|TMP)\}?/gi, temp)
  }
  // In cmd any % left is a variable it will fill in: %SOMEVAR%, or a loop's %i.
  if (/[$`]|^~|%[^%\s]+%/.test(w) || (dialect === 'cmd' && w.includes('%'))) return null
  if (!isWin(ctx)) return w
  return canonWindowsPath(w, dialect, /^\/([a-zA-Z])(\/|$)/.exec(cwd)?.[1]?.toLowerCase() ?? 'c')
}

/** The real place: symlinks in its folders resolved (the last name stays: removing a link removes the link). */
function realPlace(path: string, ctx: ShellContext): string {
  if (!ctx.realpath) return path
  const tail: string[] = [posix.basename(path)]
  let dir = posix.dirname(path)
  for (;;) {
    try {
      return posix.join(ctx.realpath(dir), ...tail)
    } catch {
      if (dir === '/' || dir === '.') return path
      tail.unshift(posix.basename(dir))
      dir = posix.dirname(dir)
    }
  }
}

function strictlyIn(path: string, folder: string, ctx: ShellContext): boolean {
  const p = fold(path, ctx)
  const dir = fold(folder, ctx)
  return p !== dir && p.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
}

type Place = 'inside' | 'temp' | 'outside' | 'unknown'

function placeOf(word: string, ctx: ShellContext, cwd: string, dialect: Dialect = 'posix'): { place: Place; path: string } {
  const raw = expand(word, ctx, cwd, dialect)
  if (raw === null) return { place: 'unknown', path: word }
  const glob = raw.search(/[*?[{]/)
  // A glob stands for what is in that folder.
  const literal = glob < 0 ? raw : `${raw.slice(0, raw.lastIndexOf('/', glob) + 1)}*`
  const path = realPlace(posix.resolve(cwd, literal), ctx)
  const real = (d: string) => (ctx.realpath ? realPlace(`${d.replace(/\/$/, '')}/x`, ctx).slice(0, -2) : d.replace(/\/$/, ''))
  if (strictlyIn(path, real(ctx.workspace), ctx)) return { place: 'inside', path }
  if (ctx.tempDirs.some((d) => strictlyIn(path, real(d), ctx))) return { place: 'temp', path }
  return { place: 'outside', path }
}

/** What a simple command deletes: its target words, or null when it deletes nothing. */
function deletes(argv: readonly string[], seg: Seg): { targets: string[]; unknown?: boolean; dirs?: string[] } | null {
  const p = base(argv[0] ?? '')
  const args = argv.slice(1)
  const operands = (list: readonly string[]) => {
    const dd = list.indexOf('--')
    return dd >= 0 ? [...list.slice(0, dd).filter((a) => !a.startsWith('-')), ...list.slice(dd + 1)] : list.filter((a) => !a.startsWith('-'))
  }
  if (p === 'rm' || p === 'rmdir' || p === 'unlink' || p === 'shred' || p === 'srm' || p === 'trash' || p === 'trash-put') return { targets: operands(args) }
  if (p === 'gio' && args[0] === 'trash') return { targets: operands(args.slice(1)) }
  if (p === 'mv' || p === 'move' || p === 'move-item' || p === 'mi') {
    const ops = operands(args)
    const dest = ops[ops.length - 1] ?? ''
    if (ops.length >= 2 && (/(^|\/)\.Trash(\/|$)/.test(dest) || /(^|[\\/])\$Recycle\.Bin([\\/]|$)/i.test(dest))) return { targets: ops.slice(0, -1) }
    return null
  }
  if (p === 'robocopy' && args.some((a) => /^\/(mir|purge)$/i.test(a))) {
    const ops = args.filter((a) => !a.startsWith('/'))
    return ops[1] ? { targets: [], dirs: [ops[1]] } : { targets: [], unknown: true }
  }
  if (p === 'find' && (args.includes('-delete') || findExecDeletes(args))) {
    const roots: string[] = []
    for (const a of args) {
      if (a.startsWith('-') || a === '(' || a === '!') break
      roots.push(a)
    }
    return { targets: [], dirs: roots.length ? roots : ['.'] }
  }
  if (p === 'git') {
    let i = 0
    let dir = '.'
    while (i < args.length && args[i]!.startsWith('-')) {
      if (args[i] === '-C') {
        dir = args[i + 1] ?? '.'
        i += 2
      } else i++
    }
    if (args[i] === 'clean' && args.slice(i + 1).some((a) => /^-[a-zA-Z]*f/.test(a) || a === '--force') && !args.slice(i + 1).some((a) => /^-[a-zA-Z]*n/.test(a) || a === '--dry-run')) return { targets: [], dirs: [dir] }
    return null
  }
  if (p === 'xargs') {
    const inner = bare(args.filter((a, i) => !(a.startsWith('-') && i < 3)))
    if (!/^(rm|rmdir|unlink|trash)$/.test(base(inner[0] ?? ''))) return null
    const feeder = seg.from ? bare(seg.from.argv) : []
    if (base(feeder[0] ?? '') === 'find') {
      const roots: string[] = []
      for (const a of feeder.slice(1)) {
        if (a.startsWith('-') || a === '(') break
        roots.push(a)
      }
      return { targets: [], dirs: roots.length ? roots : ['.'] }
    }
    return { targets: [], unknown: true }
  }
  return null
}

function findExecDeletes(args: readonly string[]): boolean {
  const i = args.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok' || a === '-okdir')
  return i >= 0 && /^(rm|rmdir|unlink|trash)$/.test(base(args[i + 1] ?? ''))
}

function shortPath(p: string, ctx: ShellContext): string {
  const home = fold(ctx.home, ctx)
  const path = fold(p, ctx)
  if (path === home) return '~'
  if (path.startsWith(`${home}/`)) return `~/${p.slice(home.length + 1)}`
  const drive = isWin(ctx) ? /^\/([a-zA-Z])(\/.*)?$/.exec(p) : null
  return drive ? `${drive[1]!.toUpperCase()}:${(drive[2] ?? '/').replace(/\//g, '\\')}` : p
}

function askDelete(paths: readonly string[], command: string, ctx: ShellContext): ShellVerdict {
  const first = paths[0]
  const more = paths.length > 1 ? ` and ${paths.length - 1} more` : ''
  return { kind: 'ask', title: first ? `Delete ${shortPath(first, ctx)}${more}?` : 'Delete files outside this task?', detail: command.length > 300 ? `${command.slice(0, 299)}…` : command }
}

const FIXED_VARS = '(?:HOME|PWD|TMPDIR|USERPROFILE|TEMP|TMP)'
const FIXED_VAR = new RegExp(`\\$\\{${FIXED_VARS}\\}|\\$${FIXED_VARS}(?![A-Za-z0-9_])`, 'g')

/** A command word holding a substitution or a variable Helm cannot work out. ($HOME/bin/x is fine: its place is known.) */
const dynamicName = (word: string): boolean => {
  const left = word.replace(FIXED_VAR, '')
  return !left || /[$`]/.test(left)
}

function askDynamic(command: string): ShellVerdict {
  return { kind: 'ask', title: 'Run a command whose name is only known when it runs?', detail: command.length > 300 ? `${command.slice(0, 299)}…` : command }
}

/** What a nested shell runs, judged in its own language. */
function judgeNested(n: NestedShell | null, command: string, ctx: ShellContext, cwd: string, depth: number): ShellVerdict {
  if (!n) return ALLOW
  if ('opaque' in n || depth >= 3) return askDelete([], command, ctx)
  if ('text' in n) return judgeShell(n.text, { ...ctx, cwd }, depth + 1, n.dialect)
  const file = ctx.readFile?.(posix.resolve(cwd, expand(n.file, ctx, cwd, n.dialect) ?? n.file))
  return file ? judgeShell(file, { ...ctx, cwd }, depth + 1, n.dialect) : askDelete([], command, ctx)
}

/** A delete's targets against the task folder, in any dialect. */
function judgeDelete(del: NonNullable<ReturnType<typeof deletes>>, command: string, ctx: ShellContext, cwd: string, cwdKnown: boolean, dialect: Dialect): ShellVerdict {
  if (del.unknown || !cwdKnown) return askDelete([], command, ctx)
  // find and git clean remove what is IN the folders they name, so such a folder counts by its contents.
  const inFolders = (del.dirs ?? []).map((d) => placeOf(`${d.replace(/[\\/]$/, '')}/x`, ctx, cwd, dialect)).map((x) => ({ ...x, path: x.path.replace(/\/x$/, '') }))
  const places = [...del.targets.map((t) => placeOf(t, ctx, cwd, dialect)), ...inFolders]
  const risky = places.filter((x) => x.place === 'outside' || x.place === 'unknown')
  return risky.length ? askDelete(risky.map((x) => x.path), command, ctx) : ALLOW
}

/** A delete call's own literal argument: `fs.rmSync('/x')`, `shutil.rmtree("/x")`, `removeItem(atPath: "/x")`, `FileUtils.rm_rf "/x"`. */
const DELETE_CALL_ARG = /\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir)|fs\.(?:rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)|rimraf(?:\.sync)?|FileUtils\.rm\w*|trashItem|removeItem)[ \t\r\n]*\(?[ \t\r\n]*(?:\w+:[ \t\r\n]*)?(?:'([^'\n]*)'|"([^"\n]*)")/g

/**
 * Code that deletes by a call: asks when it names a place outside the task. Inline code (-c, -e, a heredoc) is
 * short and written for this one command, so any path it names counts. A script FILE only counts the paths given
 * to the delete call itself: anywhere else in a long file a quoted "/..." is a browser's path, a URL part or regex
 * text (`.replace(/'/g, '')` read as the path "/g, "), never what it deletes.
 */
function judgeCodeDelete(code: string, command: string, ctx: ShellContext, cwd: string, dialect: Dialect, fromFile = false): ShellVerdict {
  const literal = isWin(ctx) ? /['"]((?:[A-Za-z]:[\\/]|\/|~[\\/])[^'"\n]+)['"]/g : /['"]((?:\/|~\/)[^'"\n]+)['"]/g
  const pathLike = isWin(ctx) ? /^(?:[A-Za-z]:[\\/]|\/|~[\\/])/ : /^(?:\/|~\/)/
  const words = fromFile ? [...code.matchAll(DELETE_CALL_ARG)].map((m) => m[1] ?? m[2] ?? '').filter((w) => pathLike.test(w)) : [...code.matchAll(literal)].map((m) => m[1]!)
  const out = words.map((w) => placeOf(w, ctx, cwd, dialect)).filter((x) => x.place === 'outside')
  return out.length ? askDelete(out.map((x) => x.path), command, ctx) : ALLOW
}

/**
 * The commands lifted out of these words, judged where they run (once each). A refusal ends it, the first
 * card wins. Nesting beyond the limit asks instead of being passed over.
 */
function judgeSubstitutions(words: readonly string[], subs: readonly string[], seen: Set<number>, command: string, ctx: ShellContext, depth: number, dialect: Dialect): ShellVerdict {
  let verdict: ShellVerdict = ALLOW
  for (const word of words) {
    for (const m of word.matchAll(SUB_WORD)) {
      const n = Number(m[1])
      const text = subs[n]
      if (text === undefined || seen.has(n)) continue
      seen.add(n)
      const inner = depth >= 3 ? askDelete([], command, ctx) : judgeShell(text, ctx, depth + 1, dialect)
      if (inner.kind === 'refuse') return inner
      if (inner.kind === 'ask' && verdict.kind === 'allow') verdict = inner
    }
  }
  return verdict
}

const PS_SHELLS = /^(powershell|pwsh)$/
const SCRIPT_DIALECT: Record<string, Dialect> = { '.ps1': 'ps', '.bat': 'cmd', '.cmd': 'cmd' }
const scriptDialect = (word: string): Dialect | undefined => SCRIPT_DIALECT[/\.[a-z0-9]+$/i.exec(word)?.[0]?.toLowerCase() ?? '']
const looksLikePath = (word: string, ctx: ShellContext) => word.includes('/') || (isWin(ctx) && word.includes('\\'))

/** The answer for one command. */
export function judgeShell(command: string, ctx: ShellContext, depth = 0, dialect: Dialect = 'posix'): ShellVerdict {
  if (dialect !== 'posix') return judgeWindowsDialect(command, ctx, depth, dialect)
  if (hasGroupMark(command)) return askDelete([], command, ctx)
  const split = splitHeredoc(command)
  const { body } = split
  const { text: lifted, subs: headSubs } = posixSubstitutions(split.head)
  const head = posixGroups(lifted)
  // An unquoted heredoc's body is expanded before the command runs.
  const subs = [...headSubs, ...(body !== null && split.bodyExpands ? posixSubstitutions(body).subs : [])]
  const seen = new Set<number>()
  let cwd = ctx.cwd
  let cwdKnown = !ctx.cwdUnknown
  let pending: ShellVerdict = ALLOW
  const here = () => ({ ...ctx, cwd, cwdUnknown: !cwdKnown })
  const subshells: { cwd: string; cwdKnown: boolean }[] = []
  for (const seg of segments(head)) {
    if (seg.argv[0] === SUBSHELL_OPEN) {
      subshells.push({ cwd, cwdKnown })
      continue
    }
    if (seg.argv[0] === SUBSHELL_CLOSE) {
      const outer = subshells.pop()
      if (outer) ({ cwd, cwdKnown } = outer)
      continue
    }
    const inner = judgeSubstitutions(seg.argv, subs, seen, command, here(), depth, 'posix')
    if (inner.kind === 'refuse') return inner
    if (inner.kind === 'ask' && pending.kind === 'allow') pending = inner
    const argv = bare(seg.argv)
    if (!argv.length) continue
    // The program is only known when this runs, so nothing below could judge it.
    if (dynamicName(argv[0]!)) {
      if (pending.kind === 'allow') pending = askDynamic(command)
      continue
    }
    const p = base(argv[0]!)
    if (p === 'cd') {
      const to = expand(argv[1] ?? ctx.home, ctx, cwd)
      if (to === null) cwdKnown = false
      else cwd = posix.resolve(cwd, to)
      continue
    }
    // Keystrokes and clicks.
    if (INPUT_PROGRAMS.has(p) || (p === 'nircmd' && NIRCMD_INPUT.test(argv[1] ?? ''))) return { kind: 'refuse', reason: REFUSE_INPUT }
    // PowerShell or cmd from this shell: judge what they run, in their own language.
    if (PS_SHELLS.test(p) || p === 'cmd') {
      const stdin = body ?? (seg.from ? seg.from.argv.slice(1).join(' ') : null)
      const inner = judgeNested(p === 'cmd' ? cmdPayload(argv.slice(1)) : powershellPayload(argv.slice(1), stdin), command, here(), cwd, depth)
      if (inner.kind === 'refuse') return inner
      if (inner.kind === 'ask' && pending.kind === 'allow') pending = inner
      continue
    }
    const scriptLang = scriptDialect(argv[0]!)
    if (scriptLang && looksLikePath(argv[0]!, ctx)) {
      const inner = judgeNested({ dialect: scriptLang, file: argv[0]! }, command, here(), cwd, depth)
      if (inner.kind === 'refuse') return inner
      if (inner.kind === 'ask' && pending.kind === 'allow') pending = inner
      continue
    }
    if (INTERPRETER.test(p) || looksLikePath(argv[0]!, ctx)) {
      const args = argv.slice(1)
      const script = INTERPRETER.test(p) ? scriptArg(args) : argv[0]
      const inline = !script || args.includes('-e') || args.includes('-c') || args.includes('-m')
      const file = script && !inline ? ctx.readFile?.(posix.resolve(cwd, expand(script, ctx, cwd) ?? script)) : null
      // Inline code, a heredoc, or a script piped in (then the whole command is the code).
      const code = inline || !script ? (body ?? '') + '\n' + (args.length ? args.join(' ') : head) : (file ?? '')
      if (drivesInput(code)) return { kind: 'refuse', reason: REFUSE_INPUT }
      // Shell inside a shell: judge what it runs.
      if (SHELLS.test(p) && depth < 3) {
        const c = args.indexOf('-c') >= 0 ? args[args.indexOf('-c') + 1] : body
        if (c) {
          const inner = judgeShell(c, here(), depth + 1)
          if (inner.kind === 'refuse') return inner
          if (inner.kind === 'ask' && pending.kind === 'allow') pending = inner
        }
      }
      if (FINDER_DELETE.test(code) && pending.kind === 'allow') pending = askDelete([], command, ctx)
      if (CODE_DELETE.test(code) && pending.kind === 'allow') pending = judgeCodeDelete(code, command, ctx, cwd, 'posix', !inline && !!script)
    }
    if (p === 'eval' && depth < 3) {
      const inner = judgeShell(argv.slice(1).join(' '), here(), depth + 1)
      if (inner.kind === 'refuse') return inner
      if (inner.kind === 'ask' && pending.kind === 'allow') pending = inner
    }
    // Deleting.
    if (pending.kind !== 'allow') continue
    const del = deletes(argv, seg)
    if (!del) continue
    pending = judgeDelete(del, command, ctx, cwd, cwdKnown, 'posix')
  }
  // Those no command's words carried: in a redirect's target, or a heredoc's body.
  const rest = judgeSubstitutions(subs.map((_, i) => subWord(i)), subs, seen, command, here(), depth, 'posix')
  if (rest.kind === 'refuse') return rest
  return rest.kind === 'ask' && pending.kind === 'allow' ? rest : pending
}

const PS_DELETE = new Set(['remove-item', 'ri', 'rm', 'rmdir', 'rd', 'del', 'erase'])
const CMD_DELETE = new Set(['del', 'erase', 'rd', 'rmdir'])
const CD = new Set(['cd', 'chdir', 'set-location', 'sl', 'pushd'])
const PS_LISTERS = new Set(['get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi'])
/** A command that only prints or searches: naming SendKeys there drives nothing. */
const READS_ONLY = new Set(['select-string', 'sls', 'findstr', 'grep', 'rg', 'echo', 'write-output', 'write-host', 'git'])
const PS_PATH_PARAM = /^-(p|pa|pat|path|l|li|lit\w*|pspath|lp)$/i
const PS_VALUE_PARAM = /^-(fi|filter|in|include|ex|exclude|cr|credential|st|stream|ea|erroraction|wa|warningaction|ia|informationaction|ev|errorvariable|wv|warningvariable|iv|informationvariable|ov|outvariable|ob|outbuffer|pv|pipelinevariable|de|depth)$/i

/** A PowerShell command's path arguments, and whether -WhatIf makes it a dry run. */
function psPaths(args: readonly string[]): { paths: string[]; whatIf: boolean } {
  const paths: string[] = []
  let whatIf = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (!a.startsWith('-')) {
      paths.push(a)
      continue
    }
    const colon = a.indexOf(':')
    const name = colon > 0 ? a.slice(0, colon) : a
    const inline = colon > 0 ? a.slice(colon + 1) : undefined
    if (PS_PATH_PARAM.test(name)) {
      const v = inline ?? args[++i]
      if (v !== undefined) paths.push(v)
    } else if (PS_VALUE_PARAM.test(name)) {
      if (inline === undefined) i++
    } else if (/^-whatif$/i.test(name) && !/^\$false$/i.test(inline ?? '')) whatIf = true
  }
  return { paths, whatIf }
}

function psDeletes(argv: readonly string[], seg: Seg): NonNullable<ReturnType<typeof deletes>> | null {
  const p = base(argv[0]!)
  if (p === 'clear-recyclebin') return { targets: [], unknown: true }
  if (!PS_DELETE.has(p)) return null
  const { paths, whatIf } = psPaths(argv.slice(1))
  if (whatIf) return null
  if (paths.length) return { targets: paths }
  const feeder = seg.from?.argv
  if (feeder && PS_LISTERS.has(base(feeder[0] ?? ''))) {
    const roots = psPaths(feeder.slice(1)).paths
    return { targets: [], dirs: roots.length ? roots : ['.'] }
  }
  return { targets: [], unknown: true }
}

function cmdDeletes(argv: readonly string[]): NonNullable<ReturnType<typeof deletes>> | null {
  if (!CMD_DELETE.has(base(argv[0]!))) return null
  const targets = argv.slice(1).filter((a) => !/^\/[a-z](:.*)?$/i.test(a))
  return targets.length ? { targets } : { targets: [], unknown: true }
}

/** The command in a cmd line, past @, do, else, call, start, and the condition of an `if`. */
function cmdBare(words: readonly string[]): string[] {
  const argv = [...words]
  if (argv[0]?.startsWith('@')) argv[0] = argv[0].slice(1)
  for (;;) {
    const w = (argv[0] ?? '').toLowerCase()
    if (w === 'do' || w === 'else' || w === 'call') argv.shift()
    else if (w === 'start') {
      argv.shift()
      while (argv[0] === '' || /^\/[a-z]/i.test(argv[0] ?? '')) argv.shift()
    } else if (w === 'if') {
      const at = argv.findIndex((a, i) => i > 0 && (CMD_DELETE.has(a.toLowerCase()) || a.toLowerCase() === 'cmd' || PS_SHELLS.test(a.toLowerCase())))
      return at > 0 ? argv.slice(at) : []
    } else return argv
  }
}

/** `-Name:value` as two words. */
const psSplitNamed = (args: readonly string[]): string[] =>
  args.flatMap((a) => {
    const m = /^(-[a-z]+):(.+)$/i.exec(a)
    return m ? [m[1]!, m[2]!] : [a]
  })

/** Start-Process's own options. Anything else after -ArgumentList belongs to the program, `-c` included. */
const START_PROCESS_OWN = /^-(filepath|verb|wait|nonewwindow|passthru|credential|loaduserprofile|usenewenvironment|environment|workingdirectory|windowstyle|redirectstandard\w*)$/i

/** Start-Process cmd -ArgumentList '/c del x' -> cmd /c del x. */
function startProcessLine(given: readonly string[]): string {
  const args = psSplitNamed(given)
  const words: string[] = []
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (/^-(f|file\w*)$/i.test(a)) words.push(args[++i] ?? '')
    else if (/^-(a|arg\w*)$/i.test(a)) {
      while (i + 1 < args.length && !START_PROCESS_OWN.test(args[i + 1]!)) rest.push(args[++i]!)
    } else if (/^-(wo\w*|workingdirectory|verb|rs\w*|redirect\w*|windowstyle|w|cred\w*)$/i.test(a)) i++
    else if (!a.startsWith('-')) rest.push(a)
  }
  const line = [...words, ...rest]
  // A POSIX shell's -c takes one word: keep each argument whole for it.
  const quoted = SHELLS.test(base(line[0] ?? ''))
  return line.map((w, i) => (quoted && i > 0 && /\s/.test(w) ? `'${w.replaceAll("'", "''")}'` : w)).join(' ')
}

const ICM_CODE = /^-(sc\w*|command)$/i
const ICM_FILE = /^-(f\w*|pspath)$/i
/** Invoke-Command options that take a value which is not code. Any other option counts as a switch, so what follows it is read as code. */
const ICM_VALUE = /^-(cn|comp\w*|cred\w*|cert\w*|port|arg\w*|sess\w*|inp\w*|thr\w*|job\w*|conf\w*|conn\w*|uri|app\w*|auth\w*|vm\w*|cont\w*|host\w*|user\w*|key\w*|subs\w*|opt\w*)$/i

/**
 * What Invoke-Command runs. A literal { block } needs nothing here: its commands are segments of their own.
 * 'dynamic' = only known at run time; a file = judge that script; null = nothing more to read.
 */
function icmTarget(given: readonly string[], seg: Seg): 'dynamic' | { file: string } | null {
  const words = psSplitNamed(given)
  for (let i = 0; i < words.length; i++) {
    const a = words[i]!
    if (ICM_VALUE.test(a)) i++
    else if (ICM_FILE.test(a)) {
      const file = words[i + 1]
      return file === undefined || psDynamic(file) ? 'dynamic' : { file }
    } else if (ICM_CODE.test(a)) {
      const code = words[++i]
      if (code === undefined) return seg.openedParen ? 'dynamic' : null
      if (psDynamic(code)) return 'dynamic'
    } else if (!a.startsWith('-') && psDynamic(a)) return 'dynamic'
  }
  // `icm (expr)`, `icm server (expr)`: an expression where the code goes. After another option it is that option's value.
  return seg.openedParen && !words.at(-1)?.startsWith('-') ? 'dynamic' : null
}

/** PowerShell's ways to turn text into code and run it, read with strings removed (psCodeOnly). A literal { }.Invoke() is read as commands. */
const PS_RUNS_CODE = [/\[\s*(?:(?:system\.)?management\.automation\.)?scriptblock\s*\]\s*::\s*create\b/i, /(?<!\})\.\s*invoke(?:returnasis)?\s*\(/i]

const PS_COMPOUND = new Set(['if', 'elseif', 'else', 'foreach', 'for', 'while', 'do', 'until', 'try', 'catch', 'finally', 'switch', 'trap', 'return', 'throw', 'exit', 'begin', 'process', 'end', 'clean', 'parallel', 'sequence', 'inlinescript'])
const PS_ASSIGN = /^(?:\[[^\]]+\])*\$[\w:.[\]]+(?:[-+*/%]?=)(.*)$/

/** The command in a PowerShell segment, past keywords, dot-sourcing and `$x =`. Blocks are already segments of their own. */
function psBare(words: readonly string[]): { argv: string[]; dotted: boolean } {
  const argv = [...words]
  let dotted = false
  for (;;) {
    const w = argv[0] ?? ''
    const lower = w.toLowerCase()
    if (w === '.') {
      dotted = true
      argv.shift()
    } else if (w.startsWith('.$')) {
      dotted = true
      argv[0] = w.slice(1)
    } else if (PS_COMPOUND.has(lower)) argv.shift()
    else if (lower === 'function' || lower === 'filter' || lower === 'workflow' || lower === 'class') argv.splice(0, 2)
    else if (/^(?:\[[^\]]+\])*\$[\w:.[\]]+$/.test(w) && /^[-+*/%]?=$/.test(argv[1] ?? '')) argv.splice(0, 2)
    else {
      const glued = PS_ASSIGN.exec(w)
      if (!glued) return { argv, dotted }
      if (glued[1]) argv[0] = glued[1]
      else argv.shift()
    }
  }
}

const PS_KNOWN = '(?:HOME|PWD|PSScriptRoot|env:(?:USERPROFILE|HOME|TEMP|TMP|SystemRoot|windir|ProgramFiles|ProgramFiles\\(x86\\)|ProgramData|LOCALAPPDATA|APPDATA))'
const PS_FIXED_VAR = new RegExp(`\\$\\{${PS_KNOWN}\\}|\\$${PS_KNOWN}(?![\\w:.[(])`, 'gi')

/** PowerShell text holding a variable Helm cannot work out. ($HOME\\x and $env:ProgramFiles\\x are fine: their place is known.) */
const psDynamic = (word: string): boolean => {
  const left = word.replace(PS_FIXED_VAR, '')
  return !left || left.includes('$')
}

/** The code Invoke-Expression runs, or null when that is only known at run time. */
function iexCode(args: readonly string[], seg: Seg): string | null {
  if (seg.from) return null
  const rest = [...args]
  const named = /^-c[a-z]*(?::(.*))?$/i.exec(rest[0] ?? '')
  if (named) {
    if (named[1]) rest[0] = named[1]
    else rest.shift()
  } else if (rest[0]?.startsWith('-')) return null
  const code = rest.join(' ')
  return code && !psDynamic(code) ? code : null
}

/** PowerShell and cmd.exe: the same two rules as the POSIX reading above. */
function judgeWindowsDialect(command: string, ctx: ShellContext, depth: number, dialect: 'ps' | 'cmd'): ShellVerdict {
  const { text, subs } = dialect === 'ps' ? psSubexpressions(command) : { text: command, subs: [] as string[] }
  const segs = dialect === 'ps' ? psSegments(text) : cmdSegments(text)
  if (!segs.every((s) => READS_ONLY.has(base(s.argv[0] ?? ''))) && drivesInput(subs.length ? text : command)) return { kind: 'refuse', reason: REFUSE_INPUT }
  const seen = new Set<number>()
  let cwd = ctx.cwd
  let cwdKnown = !ctx.cwdUnknown
  let pending: ShellVerdict = ALLOW
  const take = (v: ShellVerdict) => {
    if (v.kind === 'ask' && pending.kind === 'allow') pending = v
  }
  const here = () => ({ ...ctx, cwd, cwdUnknown: !cwdKnown })
  if (dialect === 'ps' && PS_CODE_DELETE.test(text)) {
    const named = /['"]((?:[A-Za-z]:[\\/]|\/|~[\\/])[^'"\n]+)['"]/.test(text)
    take(named ? judgeCodeDelete(text, command, ctx, cwd, dialect) : askDelete([], command, ctx))
  }
  if (dialect === 'ps') {
    const code = psCodeOnly(text)
    if (PS_RUNS_CODE.some((r) => r.test(code))) take(askDynamic(command))
  }
  let sawInvokeCommand = false
  // cmd's way to run a command for its output: for /f %i in ('command') do ...
  if (dialect === 'cmd') {
    for (const m of text.matchAll(/\bfor\s+\/f\b[^(\n]*\(\s*(['`])(.*?)\1\s*\)/gi)) {
      const inner = depth >= 3 ? askDelete([], command, ctx) : judgeShell(m[2]!, ctx, depth + 1, 'cmd')
      if (inner.kind === 'refuse') return inner
      take(inner)
    }
  }
  for (const seg of segs) {
    const lifted = judgeSubstitutions(seg.argv, subs, seen, command, here(), depth, dialect)
    if (lifted.kind === 'refuse') return lifted
    take(lifted)
    const ps = dialect === 'ps' ? psBare(seg.argv) : null
    const argv = ps ? ps.argv : cmdBare(seg.argv)
    // The program is only known when this runs, so nothing below could judge it.
    if (seg.computed || (ps && argv.length && (seg.call || ps.dotted) && psDynamic(argv[0]!))) {
      take(askDynamic(command))
      continue
    }
    if (!argv.length) continue
    // A ( ) or { } splits Invoke-Command's options into segments: `icm -cn (x) -ScriptBlock $y`.
    if (ps && sawInvokeCommand && argv[0]!.startsWith('-')) {
      if (icmTarget(argv, seg) === 'dynamic') take(askDynamic(command))
      continue
    }
    const p = base(argv[0]!)
    const args = argv.slice(1)
    if (CD.has(p)) {
      const target = dialect === 'ps' ? psPaths(args).paths[0] : args.find((a) => !/^\/[a-z]$/i.test(a))
      if (target === undefined) continue
      const to = expand(target, ctx, cwd, dialect)
      if (to === null) cwdKnown = false
      else cwd = posix.resolve(cwd, to)
      continue
    }
    if (p === 'popd') {
      cwdKnown = false
      continue
    }
    if (INPUT_PROGRAMS.has(p) || (p === 'nircmd' && NIRCMD_INPUT.test(args[0] ?? ''))) return { kind: 'refuse', reason: REFUSE_INPUT }
    let nested: NestedShell | null | undefined
    if (PS_SHELLS.test(p)) nested = powershellPayload(args, null)
    else if (p === 'cmd') nested = cmdPayload(args)
    else if (SHELLS.test(p)) nested = args.includes('-c') ? { dialect: 'posix', text: args[args.indexOf('-c') + 1] ?? '' } : undefined
    else if (dialect === 'ps' && (p === 'invoke-expression' || p === 'iex')) {
      const code = iexCode(args, seg)
      if (code === null) {
        take(askDynamic(command))
        continue
      }
      nested = { dialect: 'ps', text: code }
    }
    else if (dialect === 'ps' && (p === 'invoke-command' || p === 'icm')) {
      sawInvokeCommand = true
      const target = icmTarget(args, seg)
      if (target === 'dynamic') {
        take(askDynamic(command))
        continue
      }
      nested = target ? { dialect: 'ps', file: target.file } : undefined
    }
    else if (dialect === 'ps' && (p === 'start-process' || p === 'saps' || p === 'start')) {
      const line = startProcessLine(args)
      if (seg.openedParen || psDynamic(line)) {
        take(askDynamic(command))
        continue
      }
      nested = { dialect: 'ps', text: line }
    }
    else if (scriptDialect(argv[0]!) && looksLikePath(argv[0]!, ctx)) nested = { dialect: scriptDialect(argv[0]!)!, file: argv[0]! }
    if (nested !== undefined) {
      const inner = judgeNested(nested, command, here(), cwd, depth)
      if (inner.kind === 'refuse') return inner
      take(inner)
      continue
    }
    if (INTERPRETER.test(p)) {
      const inline = args.includes('-c') || args.includes('-e')
      const script = inline ? undefined : scriptArg(args)
      const code = inline ? args.join(' ') : script ? (ctx.readFile?.(posix.resolve(cwd, expand(script, ctx, cwd, dialect) ?? script)) ?? '') : ''
      if (drivesInput(code)) return { kind: 'refuse', reason: REFUSE_INPUT }
      if (CODE_DELETE.test(code)) take(judgeCodeDelete(code, command, ctx, cwd, dialect, !inline && !!script))
    }
    if (pending.kind !== 'allow') continue
    const del = (dialect === 'ps' ? psDeletes(argv, seg) : cmdDeletes(argv)) ?? deletes(argv, seg)
    if (del) take(judgeDelete(del, command, ctx, cwd, cwdKnown, dialect))
  }
  const rest = judgeSubstitutions(subs.map((_, i) => subWord(i)), subs, seen, command, here(), depth, dialect)
  return rest.kind === 'refuse' ? rest : (take(rest), pending)
}

/**
 * The cage's rule, strict on purpose: only helm-computer / helm-plan, joined by && or ; at most.
 * Text may be single-quoted, or double-quoted without $, backtick or backslash. No other shell syntax at all.
 */
export function cageAllows(command: string): boolean {
  const out: string[] = ['']
  let i = 0
  const c = command.trim()
  while (i < c.length) {
    const ch = c[i]!
    if (ch === "'") {
      const end = c.indexOf("'", i + 1)
      if (end < 0) return false
      out[out.length - 1] += 'Q'
      i = end + 1
    } else if (ch === '"') {
      const end = c.indexOf('"', i + 1)
      if (end < 0 || /[$`\\]/.test(c.slice(i + 1, end))) return false
      out[out.length - 1] += 'Q'
      i = end + 1
    } else if (c.startsWith('&&', i)) {
      out.push('')
      i += 2
    } else if (ch === ';') {
      out.push('')
      i++
    } else if (/[\w ./:=,@%+-]/.test(ch)) {
      out[out.length - 1] += ch
      i++
    } else return false
  }
  return out.every((s) => /^(helm-computer|helm-plan)( |$)/.test(s.trim()))
}

/** The cage's second, independent lock: Pi's shell itself (its settings' shellPath). Same language as cageAllows. */
export const CAGE_SHELL_SOURCE = `#!/bin/sh
# Written by Tinihero for test runs of a real model on the fake Mac: only helm-computer and helm-plan can run.
for cmd; do :; done
deny() { echo "${CAGE_REFUSAL}" >&2; exit 126; }
# One left-to-right pass, as the shell reads it: whichever quote opens first wins.
flat=$(printf '%s' "$cmd" | tr '\\n' '\\001' | sed -E "s/'[^']*'|\\"[^\\"\\$\\\`\\\\\\\\]*\\"/Q/g")
rest=$(printf '%s' "$flat" | sed -e 's/&&/;/g')
bad=$(printf '%s' "$rest" | tr -d 'A-Za-z0-9_ ./:=,@%+;-')
[ -z "$bad" ] || deny
old=$IFS; IFS=';'; set -f
for seg in $rest; do
  seg=\${seg#"\${seg%%[! ]*}"}
  case "$seg" in helm-computer|"helm-computer "*|helm-plan|"helm-plan "*) ;; *) deny ;; esac
done
IFS=$old; set +f
exec /bin/bash -c "$cmd"
`
