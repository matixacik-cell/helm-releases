/**
 * The safety check before any public upload: list every file inside a built app,
 * and refuse when something private is in it.
 *
 * Refused:
 *   - names: .env* (except .env.example), *.key, *.pem, *.p12, id_rsa/id_ed25519,
 *     anything with "token" or "secret" in the name, *.sqlite/*.db, an .npmrc with
 *     auth, the update-signing key, Helm's own instructions.md
 *   - contents (every file, inside app.asar too): the actual values of this computer's
 *     secrets (read from the app's .env files and HELM_SECRETS_DIR, never printed),
 *     a private key block, personal paths and details (see PERSONAL below)
 *
 * One exception, and only one: Work together's public client config (the Supabase URL and
 * publishable key) may sit in app.asar's out/main/public-client-config.json and nowhere else.
 * DEEPSEEK_GATE_* values are never allowed anywhere.
 */
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { readArchive } from '../dots-vm/archive.mjs'
import { PUBLIC_CONFIG_PATH, publicClientConfig } from './public-config.mjs'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')

const BAD_NAME = [
  [/(^|\/)\.env(\.[^/]*)?$/i, (p) => !/\.env\.example$/i.test(p), '.env file'],
  [/\.(key|pem|p12|pfx|keystore)$/i, () => true, 'key file'],
  [/(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/i, () => true, 'ssh key'],
  [/token|secret/i, (p) => !/node_modules\/.*(tokenizer|tokens?\.js|js-tokens|secret-handshake)/i.test(p) && !/\.(d\.ts|js|mjs|cjs|map)$/i.test(p), 'token/secret file'],
  [/\.(sqlite3?|db)$/i, () => true, 'database'],
  [/(^|\/)instructions\.md$/i, () => true, "someone's Helm instructions"],
  [/(^|\/)update-signing/i, () => true, 'update signing key'],
  // macOS metadata that leaks into zips made on a Mac (names, folders): never in an installer.
  [/(^|\/)(\._[^/]+|\.DS_Store|__MACOSX)$/i, () => true, 'macOS metadata file'],
  // Repo-only things that never belong in an installer: Claude settings, test output, test fixtures.
  [/(^|\/)\.claude\//i, () => true, '.claude settings'],
  [/(^|\/)test-output\//i, () => true, 'test output'],
  [/(^|\/)(__fixtures__|fixtures|e2e-fixtures)\//i, (p) => !/node_modules\//.test(p), 'test fixture']
]

/**
 * Text that must never ship: the builder's home path and Git email, private key blocks, and every line of the
 * file HELM_PRIVATE_WORDS_FILE names (kept outside the repo: own names, hosts, clients).
 */
export const PERSONAL = [
  homedir(), // a build path baked into the code leaks the builder's name
  ...gitEmails(),
  ...privateWords(),
  'BEGIN PRIVATE KEY',
  'BEGIN OPENSSH PRIVATE KEY',
  'BEGIN RSA PRIVATE KEY'
]

function privateWords() {
  const file = process.env.HELM_PRIVATE_WORDS_FILE
  if (!file) return []
  // A named file that cannot be read stops the check: a silent miss would look like a clean build.
  return readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
}

function gitEmails() {
  try {
    const out = execFileSync('git', ['config', '--global', '--get-all', 'user.email'], { encoding: 'utf8' })
    return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.includes('@'))
  } catch {
    return []
  }
}

/** Secret VALUES on this computer (to search for, never to print), with a printable label each. */
export function secretValues({ envFiles: onlyEnvFiles } = {}) {
  const vals = new Map() // value -> { label (never contains the value), allowIn }
  const add = (v, label, allowIn) => {
    if (!vals.has(v)) vals.set(v, { label, allowIn })
  }
  // Public on purpose, but only in their one generated file.
  const secretsDir = process.env.HELM_SECRETS_DIR
  const PUBLIC_ONLY = new Set(['HELM_TOGETHER_URL', 'HELM_TOGETHER_KEY'])
  const envFiles = onlyEnvFiles ?? [
    join(homedir(), 'Library', 'Application Support', 'Helm', '.env'),
    join(process.cwd(), '.env'),
    ...(secretsDir ? listDir(secretsDir).filter((f) => /\.env$/.test(f)) : [])
  ]
  for (const f of envFiles) {
    let text = ''
    try {
      text = readFileSync(f, 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s#]+)/.exec(line)
      const isPublic = m && PUBLIC_ONLY.has(m[1])
      if (m && m[2].length >= 12 && (isPublic || /TOKEN|KEY|SECRET|PASS|AUTH|CREDENTIAL|GATE/i.test(m[1]))) add(m[2], `the value of ${m[1]} (from ${f.replace(homedir(), '~')})`, isPublic ? PUBLIC_CONFIG_PATH : undefined)
    }
  }
  if (onlyEnvFiles) return [...vals].map(([value, v]) => ({ value, ...v })) // tests + the packaged proof: only those files
  try {
    const pem = readFileSync(process.env.HELM_SIGNING_KEY ?? '', 'utf8')
    const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
    if (body.length > 20) add(body, 'the update signing private key')
  } catch {
    // no signing key here
  }
  // The builder's own instructions: a distinctive chunk of the file, if it exists.
  try {
    const mine = readFileSync(join(homedir(), 'Helm', 'instructions.md'), 'utf8').trim()
    if (mine.length > 60) add(mine.slice(0, 80), 'the start of ~/Helm/instructions.md (personal instructions)')
  } catch {
    // none
  }
  return [...vals].map(([value, v]) => ({ value, ...v }))
}

function listDir(dir) {
  try {
    return readdirSync(dir).map((n) => join(dir, n))
  } catch {
    return []
  }
}

/** Every file under `dir` (relative paths), following into app.asar archives. */
export function listTree(dir) {
  const out = []
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      const st = lstatSync(p, { throwIfNoEntry: false })
      if (!st) continue
      const rel = relative(dir, p)
      // A link (the DMG's Applications shortcut, framework Versions/Current) is listed, never followed:
      // its target is either listed on its own inside the bundle or outside the build entirely.
      if (st.isSymbolicLink()) {
        out.push({ path: `${rel} -> ${readlinkSync(p)}`, abs: null })
        continue
      }
      if (st.isDirectory() && !n.endsWith('.app')) walk(p)
      else if (st.isDirectory()) {
        out.push({ path: `${rel}/`, abs: null })
        walk(p)
      } else {
        out.push({ path: rel, abs: p })
        if (n.endsWith('.tgz')) for (const f of readArchive(p)) out.push({ path: `${rel}!/${f.name}`, bytes: f.data })
        if (n.endsWith('.asar')) {
          for (const inner of asar.listPackage(p, { isPack: false })) {
            // asar answers in this OS's separators (\\ on Windows) and only finds a file by them;
            // `name` (always /) is for the listing and the checks.
            const raw = inner.replace(/^[\\/]/, '')
            const name = raw.replace(/\\/g, '/')
            let isFile = true
            try {
              const s = asar.statFile(p, raw, false)
              isFile = !('files' in s)
              if ('unpacked' in s && s.unpacked) isFile = false // real copy is in app.asar.unpacked (listed separately)
            } catch {
              isFile = false
            }
            if (isFile) out.push({ path: `${rel}!/${name}`, asar: p, inner: raw })
          }
        }
      }
    }
  }
  walk(dir)
  return out
}

/** Read a listed file's bytes (inside asar too). */
function bytesOf(entry) {
  if (entry.bytes) return entry.bytes
  if (entry.abs) return readFileSync(entry.abs)
  if (entry.asar) return asar.extractFile(entry.asar, entry.inner)
  return null
}

/**
 * Check a listing. Returns { problems: string[] } (empty = OK). Never prints a secret:
 * a content hit reports only the file and WHICH kind of thing matched.
 */
export function checkListing(entries, { secrets = secretValues(), personal = PERSONAL, maxBytes = 64 * 1024 * 1024 } = {}) {
  const problems = []
  const needles = [
    ...secrets.map((s) => ({ buf: Buffer.from(s.value), label: s.label, allowIn: s.allowIn })),
    ...personal.map((s) => ({ buf: Buffer.from(s), label: `personal text "${s}"` }))
  ]
  for (const e of entries) {
    const p = e.path.replace(/\\/g, '/')
    for (const [re, extra, why] of BAD_NAME) if (re.test(p) && extra(p)) problems.push(`${why}: ${e.path}`)
    if (/(^|\/)\.npmrc$/.test(p)) {
      const b = bytesOf(e)
      if (b && /_auth|_authToken|:_password/.test(b.toString('utf8'))) problems.push(`.npmrc with auth: ${e.path}`)
    }
    if (p.endsWith('/') || p.endsWith('.asar')) continue
    let b = null
    try {
      const size = e.abs ? statSync(e.abs).size : 0
      if (size > maxBytes) continue // Electron framework binaries: no text of ours inside
      b = bytesOf(e)
    } catch {
      continue
    }
    if (!b) continue
    for (const n of needles) if (!n.allowIn?.test(p) && b.indexOf(n.buf) !== -1) problems.push(`${n.label} inside ${e.path}`)
  }
  return { problems }
}

/**
 * A release must carry a valid channel config, or a friend's Helm says "Not set up":
 * exactly the file, exactly two fields, a publishable key. Problems never hold a value.
 */
export function checkPublicConfig(entries) {
  const found = entries.filter((e) => PUBLIC_CONFIG_PATH.test(e.path.replace(/\\/g, '/')))
  if (found.length === 0) return { problems: ['the Together public config is missing from app.asar (export HELM_TOGETHER_URL and HELM_TOGETHER_KEY for the build)'] }
  const problems = []
  for (const e of found) {
    try {
      const cfg = JSON.parse(bytesOf(e).toString('utf8'))
      if (Object.keys(cfg).sort().join() !== 'key,url') throw new Error('holds other fields')
      publicClientConfig({ HELM_TOGETHER_URL: cfg.url, HELM_TOGETHER_KEY: cfg.key })
      if (!cfg.url || !cfg.key) throw new Error('is empty')
    } catch (err) {
      problems.push(`the Together public config in ${e.path} ${err instanceof Error ? err.message : 'is not valid'}`)
    }
  }
  return { problems }
}

/**
 * The Rust tools inside a build (Resources/native on Mac, resources\\native on Windows). Without this check a release
 * made on a Mac would quietly carry no Rust at all. `run` is the otool/codesign runner (tests pass a stand-in).
 */
export function checkNativeTools(file, platform, { run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), present = existsSync } = {}) {
  if (!present(file)) return { problems: [`the native tools are missing from the ${platform} build: ${file}`] }
  if (platform !== 'darwin') return { problems: [] }
  const problems = []
  try {
    const libs = run('otool', ['-L', file]).split('\n').slice(1).map((l) => l.trim().split(' ')[0]).filter(Boolean)
    const foreign = libs.filter((l) => !l.startsWith('/usr/lib/') && !l.startsWith('/System/Library/'))
    if (foreign.length) problems.push(`the native tools link libraries a friend's Mac may not have: ${foreign.join(', ')}`)
  } catch {
    problems.push(`could not read which libraries the native tools link: ${file}`)
  }
  try {
    run('codesign', ['--verify', '--strict', file])
  } catch {
    problems.push(`the native tools are not validly signed: ${file}`)
  }
  return { problems }
}

export function exists(p) {
  return existsSync(p)
}
