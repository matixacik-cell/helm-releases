/**
 * Mac: an app installed as Helm.app becomes Tinihero.app in the same folder, once. The Dock and Finder
 * show the file name, and an update installs into the path that is already there, so the name has to be
 * changed by the app itself.
 *
 * On its first normal start as Helm.app the app starts a small script and exits before any window opens.
 * The script waits until nothing runs from the bundle, renames it (one rename, nothing is copied or deleted) and
 * opens the new path; when that is not possible it opens the old one again and this version does not retry.
 * The first start under the new name (`finishRename`) repairs a pinned Dock tile that lost the app and leaves
 * a hidden link at the old path, for anything that still names it (old chats, scripts, older copies).
 */
import { DATA_NAME, EDITION } from '@shared/edition'
import { execFile, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { BUNDLE_ID, LSREGISTER, bundleId } from './handoff'
import { canWriteDir } from './home'

export interface AppRename {
  from: string
  to: string
}

/** updates/app-rename.json: the attempt, so a failed one is not repeated by the same version. */
interface RenameNote extends AppRename {
  version: string
  done?: boolean
}

const NAMES = { old: `${DATA_NAME}.app`, now: `${EDITION.name}.app` }
const noteFile = (workDir: string) => join(workDir, 'app-rename.json')
const logFile = (workDir: string) => join(workDir, 'app-rename.log')

const taken = (path: string): boolean => {
  try {
    lstatSync(path)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** The rename this copy still needs: only the home itself, and only under the old name. Pure. */
export function renameNeeded(running: string | null, home: string, names = NAMES): AppRename | null {
  if (names.old === names.now || !running || running !== home || basename(running) !== names.old) return null
  return { from: running, to: join(dirname(running), names.now) }
}

function readNote(workDir: string): RenameNote | null {
  try {
    const n = JSON.parse(readFileSync(noteFile(workDir), 'utf8')) as Partial<RenameNote>
    return typeof n.from === 'string' && typeof n.to === 'string' && typeof n.version === 'string' ? (n as RenameNote) : null
  } catch {
    return null
  }
}

function writeNote(workDir: string, note: RenameNote): void {
  mkdirSync(workDir, { recursive: true })
  writeFileSync(noteFile(workDir), JSON.stringify(note))
}

/** The script's own result line ("ok" / "kept: why"), or null when there is none. */
export function renameResult(workDir: string): string | null {
  try {
    return readFileSync(logFile(workDir), 'utf8').split('\n').filter((l) => /^(ok|kept: )/.test(l)).at(-1) ?? null
  } catch {
    return null
  }
}

/** Why the name stays as it is, or null when the rename may start. */
export function renameBlocked(r: AppRename, version: string, workDir: string): string | null {
  if (bundleId(r.from) !== BUNDLE_ID) return `${r.from} is not this app`
  if (taken(r.to)) return `${r.to} already exists`
  if (!canWriteDir(dirname(r.from))) return `${dirname(r.from)} is not writable`
  const note = readNote(workDir)
  if (note?.from === r.from && note.version === version) return `already tried by ${version} (${renameResult(workDir) ?? 'no result'})`
  return null
}

export interface RenameOptions extends AppRename {
  workDir: string
  version: string
  relaunch: boolean
  pid?: number
}

/** Starts RENAME_SCRIPT detached. The caller exits right after. */
export function startRename(o: RenameOptions): void {
  writeNote(o.workDir, { from: o.from, to: o.to, version: o.version })
  const script = join(o.workDir, 'app-rename.sh')
  writeFileSync(script, RENAME_SCRIPT)
  chmodSync(script, 0o700)
  rmSync(logFile(o.workDir), { force: true })
  const args = [script, String(o.pid ?? process.pid), o.from, o.to, logFile(o.workDir), BUNDLE_ID, LSREGISTER, o.relaunch ? '/usr/bin/open' : '', '100']
  spawn('/bin/sh', args, { detached: true, stdio: 'ignore' }).unref()
}

/**
 * $1 pid to wait for, $2 old path, $3 new path, $4 log, $5 bundle id, $6 lsregister,
 * $7 the `open` command (empty = do not reopen), $8 tenths of a second to wait for the app's other processes.
 * The result is the line "ok" or "kept: <why>".
 */
export const RENAME_SCRIPT = `#!/bin/sh
PID="$1"; OLD="$2"; NEW="$3"; LOG="$4"; ID="$5"; LSREG="$6"; OPEN="$7"; TRIES="$8"
say() { echo "$(date -u +%H:%M:%S) $*" >> "$LOG"; }
start() {
  [ -n "$OPEN" ] || return 0
  n=0
  while ! "$OPEN" -n "$1" 2>>"$LOG"; do
    n=$((n+1)); [ "$n" -ge 3 ] && return 1
    sleep 0.5
  done
  say "opened $1"
}
register() { [ -x "$LSREG" ] && "$LSREG" "$1" "$2" >/dev/null 2>&1; return 0; }
keep() { echo "kept: $*" >> "$LOG"; start "$OLD"; exit 1; }
in_use() {
  /bin/ps -axww -o comm= | while IFS= read -r c; do
    case "$c" in "$OLD"/*) echo yes; break ;; esac
  done
}
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1)); [ "$i" -gt 600 ] && { echo "kept: the app did not quit within 60 s" >> "$LOG"; exit 1; }
  sleep 0.1
done
i=0
while [ -n "$(in_use)" ]; do
  i=$((i+1)); [ "$i" -gt "$TRIES" ] && keep "something still runs from $OLD"
  sleep 0.1
done
{ [ -d "$OLD" ] && [ ! -L "$OLD" ]; } || keep "$OLD is not an app folder"
[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$OLD/Contents/Info.plist" 2>/dev/null)" = "$ID" ] || keep "$OLD is another app"
{ [ -e "$NEW" ] || [ -L "$NEW" ]; } && keep "$NEW already exists"
/bin/mv "$OLD" "$NEW" 2>>"$LOG" || keep "the rename failed"
if [ ! -d "$NEW/Contents" ]; then
  # $NEW appeared in between, so mv put the app inside it.
  /bin/mv "$NEW/\${OLD##*/}" "$OLD" 2>>"$LOG"
  keep "$NEW already exists"
fi
register -f "$NEW"
register -u "$OLD"
if ! start "$NEW"; then
  /bin/mv "$NEW" "$OLD" 2>>"$LOG"
  register -f "$OLD"
  keep "$NEW did not open"
fi
echo "ok" >> "$LOG"
exit 0
`

/** This start is the first one under the new name: the rename to finish, else null. */
export function renamedNow(running: string | null, workDir: string): AppRename | null {
  const note = readNote(workDir)
  return note && !note.done && note.to === running ? { from: note.from, to: note.to } : null
}

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out)))))

/**
 * Edits an exported com.apple.dock plist: argv = file, old path, new path. A pinned tile is found by the file's id,
 * so it follows a rename; one saved before the last update holds the id of the replaced copy and would show a
 * question mark. Only those tiles are changed, to the short form without a bookmark. Prints how many.
 */
export const DOCK_SCRIPT = `ObjC.import('Foundation')
function run(argv) {
  const [file, from, to] = argv
  const data = $.NSData.dataWithContentsOfFile(file)
  if (data.isNil()) return '0'
  const root = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(data, 2, null, null)
  if (root.isNil()) return '0'
  const tiles = root.objectForKey('persistent-apps')
  if (tiles.isNil()) return '0'
  let changed = 0
  for (let i = 0; i < tiles.count; i++) {
    const tile = tiles.objectAtIndex(i).objectForKey('tile-data')
    if (tile.isNil()) continue
    const fileData = tile.objectForKey('file-data')
    if (fileData.isNil()) continue
    const text = fileData.objectForKey('_CFURLString')
    if (text.isNil()) continue
    const url = text.hasPrefix('/') ? $.NSURL.fileURLWithPath(text) : $.NSURL.URLWithString(text)
    if (url.isNil() || ObjC.unwrap(url.path) !== from) continue
    const book = tile.objectForKey('book')
    if (!book.isNil()) {
      const found = $.NSURL.URLByResolvingBookmarkDataOptionsRelativeToURLBookmarkDataIsStaleError(book, 256, $(), null, null)
      if (!found.isNil() && ObjC.unwrap(found.path) === to) continue
    }
    const next = $.NSMutableDictionary.alloc.init
    next.setObjectForKey($.NSURL.fileURLWithPathIsDirectory(to, true).absoluteString, '_CFURLString')
    next.setObjectForKey($.NSNumber.numberWithInt(15), '_CFURLStringType')
    tile.setObjectForKey(next, 'file-data')
    tile.setObjectForKey($(to).lastPathComponent.stringByDeletingPathExtension, 'file-label')
    tile.removeObjectForKey('book')
    changed++
  }
  if (changed) {
    const out = $.NSPropertyListSerialization.dataWithPropertyListFormatOptionsError(root, 100, 0, null)
    if (out.isNil() || !out.writeToFileAtomically(file, true)) return '0'
  }
  return String(changed)
}`

/** How many pinned tiles in `file` had lost the app and now point at the new path. */
export async function repairDockFile(file: string, r: AppRename): Promise<number> {
  return Number((await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', DOCK_SCRIPT, file, r.from, r.to])).trim()) || 0
}

async function repairDock(r: AppRename, workDir: string): Promise<string> {
  const file = join(workDir, 'dock.plist')
  try {
    await run('/usr/bin/defaults', ['export', 'com.apple.dock', file])
    copyFileSync(file, join(workDir, 'dock-before.plist'))
    if (!(await repairDockFile(file, r))) {
      rmSync(join(workDir, 'dock-before.plist'), { force: true })
      return 'a pinned Dock icon needs no repair'
    }
    await run('/usr/bin/defaults', ['import', 'com.apple.dock', file])
    await run('/usr/bin/killall', ['Dock'])
    return 'the pinned Dock icon was pointed at the new name'
  } finally {
    rmSync(file, { force: true })
  }
}

/** A hidden link at the old path. Never replaces anything. */
export async function linkOldName(r: AppRename): Promise<boolean> {
  if (taken(r.from)) return false
  symlinkSync(basename(r.to), r.from)
  await run('/usr/bin/chflags', ['-h', 'hidden', r.from]).catch(() => undefined)
  return true
}

/** The rest of the rename, from the app under its new name. Never throws. */
export async function finishRename(r: AppRename, o: { workDir: string; dock: boolean; log: (line: string) => void }): Promise<void> {
  const why = (err: unknown) => (err instanceof Error ? err.message : String(err))
  // The Dock first: with the old path gone, the Dock itself follows the rename.
  if (o.dock && !taken(r.from)) o.log(`rename: ${await repairDock(r, o.workDir).catch((err: unknown) => `the Dock was left as it is: ${why(err)}`)}`)
  try {
    if (await linkOldName(r)) o.log(`rename: hidden link left at ${r.from}`)
  } catch (err) {
    o.log(`rename: no link at ${r.from}: ${why(err)}`)
  }
  try {
    const note = readNote(o.workDir)
    if (note) writeNote(o.workDir, { ...note, done: true })
  } catch (err) {
    o.log(`rename: could not save its note: ${why(err)}`)
  }
}
