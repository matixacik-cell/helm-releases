/**
 * macOS updater for the UNSIGNED Helm.app (Apple's Squirrel updater only
 * works for code-signed apps, so Helm does it itself):
 *
 *   1. fetch <feed>/latest-mac.json; newer than this app?
 *   2. download the zip to <userData>/updates/ (core.ts: resumable, progress,
 *      a finished verified zip is never downloaded twice)
 *   3. check its size, sha512 AND our Ed25519 signature (refuse anything else)
 *   4. unzip with ditto into a staging folder; its Info.plist must say the same version
 *   5. "ready": the popup shows. Keeps only the signed zip until it is installed
 *   6. installing (Restart, or quitting Helm): checks the zip's signature again and
 *      unpacks it fresh, so what goes in is what was just checked, then starts a
 *      tiny shell script that waits for Helm to quit, swaps Helm's HOME (home.ts,
 *      never the folder of a stray copy that happens to run), clears the
 *      quarantine flag, re-registers the path with macOS and, for Restart,
 *      opens exactly that path. Every step is a line in updates/apply-update.log.
 */
import { EDITION } from '@shared/edition'
import { spawn, execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { FeedUpdater, KnownFailure, fetchFeedFile, type FeedEntry, type UpdaterOptions } from './core'
import { APP_FILES, BUNDLE_ID, LSREGISTER, bundleVersion } from './handoff'
import { canWriteDir, homeLine } from './home'
import { parseMacFeed } from './verify'

export interface MacUpdaterOptions extends UpdaterOptions {
  /** Path of the running executable (…/Helm.app/Contents/MacOS/Helm). */
  exePath: string
  /** Helm's home (home.ts): every update goes here, whatever copy runs. */
  home: string
}

/** The .app folder that holds this executable, or null when not inside one. */
export function appBundleOf(exePath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath)
  return m ? m[1]! : null
}

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout: 120_000 }, (err, out) => (err ? reject(err) : resolve(String(out))))
  )

export class MacUpdater extends FeedUpdater {
  /** Filled just before installing. */
  private app: string | null = null

  constructor(private readonly mo: MacUpdaterOptions) {
    super(mo)
  }

  protected async readFeed(f: typeof fetch): Promise<FeedEntry | null> {
    const res = await fetchFeedFile(f, this.o.feedBase, 'latest-mac.json')
    if (!res) {
      this.o.log('check: no update feed yet')
      return null
    }
    return parseMacFeed(await res.json())
  }

  protected override preflight(): void {
    const running = appBundleOf(this.mo.exePath)
    if (!running) throw new KnownFailure('location', 'Tinihero is not running from a Tinihero.app bundle.')
    if (!canWriteDir(dirname(this.mo.home))) throw new KnownFailure('location', `Tinihero cannot write to ${dirname(this.mo.home)}, so it cannot update itself.`)
    this.o.log(homeLine(running, this.o.currentVersion, this.mo.home, bundleVersion(this.mo.home), `installing into ${this.mo.home}`))
  }

  protected override async afterVerify(file: string, feed: FeedEntry): Promise<void> {
    // Unpacked once now so a broken update is found now; only the signed zip is kept until the install.
    rmSync(dirname(await this.unpack(file, feed)), { recursive: true, force: true })
    this.o.log(`unpack check ok: the zip holds Tinihero ${feed.version}`)
  }

  protected override async prepare(file: string, feed: FeedEntry): Promise<void> {
    this.app = await this.unpack(file, feed)
  }

  private async unpack(zip: string, feed: FeedEntry): Promise<string> {
    const stage = join(this.o.workDir, `staged-${feed.version}`)
    rmSync(stage, { recursive: true, force: true })
    mkdirSync(stage, { recursive: true })
    await run('/usr/bin/ditto', ['-x', '-k', zip, stage])
    const app = APP_FILES.map((f) => join(stage, f)).find((p) => existsSync(p)) ?? join(stage, APP_FILES[0]!)
    const plist = join(app, 'Contents', 'Info.plist')
    if (!existsSync(plist)) throw new Error(`The update has no ${EDITION.name} app inside.`)
    const version = (await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist])).trim()
    if (version !== feed.version) throw new Error(`The update says ${feed.version} but holds ${version}. Refused.`)
    return app
  }

  /** Starts the swap script. It waits for this Helm to be gone; the caller quits right after. */
  launch(relaunch: boolean): boolean {
    const staged = this.staged
    if (!staged || !this.app || !appBundleOf(this.mo.exePath) || !existsSync(this.app)) return false
    startInstallScript({ workDir: this.o.workDir, home: this.mo.home, from: this.app, mode: 'move', relaunch })
    this.o.log(`swap script started: ${staged.feed.version} goes into ${this.mo.home}${relaunch ? ', then it opens there' : ''}`)
    return true
  }
}

/**
 * Starts APPLY_SCRIPT detached: once this Helm (pid) is gone it puts `from` into `home`
 * ('move' = the staged update, 'copy' = this running copy, e.g. from a backup or the dmg)
 * and, with `backupDir`, keeps the old home as a zip there first.
 */
export function startInstallScript(o: { workDir: string; home: string; from: string; mode: 'move' | 'copy'; relaunch: boolean; backupDir?: string; pid?: number }): void {
  mkdirSync(o.workDir, { recursive: true })
  const script = join(o.workDir, 'apply-update.sh')
  const logFile = join(o.workDir, 'apply-update.log')
  writeFileSync(script, APPLY_SCRIPT)
  chmodSync(script, 0o700)
  rmSync(logFile, { force: true })
  const args = [script, String(o.pid ?? process.pid), o.home, o.from, logFile, o.relaunch ? '1' : '0', LSREGISTER, o.mode, o.backupDir ?? '', BUNDLE_ID]
  spawn('/bin/sh', args, { detached: true, stdio: 'ignore' }).unref()
}

/**
 * Waits for Helm (pid $1) to exit, then installs $3 as $2 (Helm's home), logging every step to $4,
 * and reopens exactly $2 if $5 = 1 ($6 = lsregister, so macOS knows the new version at that path).
 * $7 = move (the staged update is moved in) or copy (a running copy is copied in with ditto);
 * $8 = a folder: the old home is kept there as a zip first (never deleted without one);
 * $9 = this app's bundle id: anything else at $2 is left alone.
 * The result is the line "ok <version>" or "failed: <why>" (readApplyLog finds it).
 */
export const APPLY_SCRIPT = `#!/bin/sh
PID="$1"; OLD="$2"; NEW="$3"; LOG="$4"; RELAUNCH="$5"; LSREG="$6"; MODE="$7"; BACKUP="$8"; ID="$9"
say() { echo "$(date -u +%H:%M:%S) $*" >> "$LOG"; }
fail() { echo "failed: $*" >> "$LOG"; exit 1; }
ver() { /usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist" 2>/dev/null; }
say "waiting for Tinihero (pid $PID) to quit"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1)); [ "$i" -gt 600 ] && fail "Tinihero did not quit within 60 s"
  sleep 0.1
done
say "Tinihero quit; installing $NEW into $OLD ($MODE)"
if [ -n "$ID" ] && [ -e "$OLD" ] && [ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$OLD/Contents/Info.plist" 2>/dev/null)" != "$ID" ]; then fail "$OLD is another app"; fi
mkdir -p "$(dirname "$OLD")" || fail "could not make $(dirname "$OLD")"
if [ "$MODE" = "copy" ]; then
  TMP="$OLD.helm-new-$$"
  rm -rf "$TMP"
  # ditto keeps read-only folder modes and then cannot fill them; BSD cp can. Either way the copy ends writable.
  ERR="$LOG.err"
  if ! /usr/bin/ditto "$NEW" "$TMP" 2>"$ERR"; then
    head -n 5 "$ERR" >> "$LOG"
    /bin/chmod -R u+w "$TMP" 2>/dev/null; rm -rf "$TMP"
    if ! /bin/cp -R "$NEW" "$TMP" 2>"$ERR"; then head -n 5 "$ERR" >> "$LOG"; rm -f "$ERR"; /bin/chmod -R u+w "$TMP" 2>/dev/null; rm -rf "$TMP"; fail "could not copy $NEW"; fi
    say "copied with cp (ditto could not)"
  fi
  rm -f "$ERR"
  /bin/chmod -R u+w "$TMP"
  NEW="$TMP"
fi
if [ -e "$OLD" ]; then
  if [ -n "$BACKUP" ]; then
    OV=$(ver "$OLD")
    mkdir -p "$BACKUP"
    Z="$BACKUP/Tinihero-\${OV:-old}-$(date +%Y%m%d-%H%M%S).zip"
    if /usr/bin/ditto -c -k --keepParent "$OLD" "$Z"; then say "kept the old Tinihero \${OV:-?} as $Z"; else rm -f "$Z"; [ "$MODE" = "copy" ] && rm -rf "$NEW"; fail "could not back up the old app"; fi
  fi
  BAK="$OLD.helm-old-$$"
  mv "$OLD" "$BAK" || { [ "$MODE" = "copy" ] && rm -rf "$NEW"; fail "could not move the old app"; }
  if ! mv "$NEW" "$OLD"; then mv "$BAK" "$OLD"; fail "could not move the new app in"; fi
  rm -rf "$BAK"
else
  mv "$NEW" "$OLD" || fail "could not move the new app in"
fi
/usr/bin/xattr -dr com.apple.quarantine "$OLD" 2>/dev/null
[ -x "$LSREG" ] && "$LSREG" -f "$OLD" >/dev/null 2>&1
echo "ok $(ver "$OLD")" >> "$LOG"
if [ "$RELAUNCH" = "1" ]; then
  if /usr/bin/open -n "$OLD" 2>>"$LOG"; then say "opened $OLD"; else say "open failed for $OLD"; fi
fi
exit 0
`

/** The swap script's result ("ok 0.1.12" / "failed: …"), or null when it left none. */
export function readApplyLog(workDir: string): string | null {
  try {
    const lines = readFileSync(join(workDir, 'apply-update.log'), 'utf8').trim().split('\n')
    return lines.filter((l) => /^(ok |failed)/.test(l)).at(-1)?.trim() ?? null
  } catch {
    return null
  }
}

/** Everything the swap script wrote (for update.log on the next start). */
export function readApplyLogAll(workDir: string): string | null {
  try {
    return readFileSync(join(workDir, 'apply-update.log'), 'utf8').trim() || null
  } catch {
    return null
  }
}
