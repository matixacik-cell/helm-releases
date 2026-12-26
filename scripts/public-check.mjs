#!/usr/bin/env node
/**
 * Fails when something private is about to be published: home folders, private network addresses,
 * emails outside the example domains, key shapes, environment and key files. It reads every file Git
 * tracks: the file's name, its text, and the readable strings inside binaries. Nothing is changed and
 * nothing is sent anywhere. Findings show the file and line, never the value of a key.
 *
 *   node scripts/public-check.mjs [--root=<folder>]
 *
 * Your own private words (names, hosts, clients) never belong in this repository. Keep them in a file
 * outside it and name that file in HELM_PRIVATE_WORDS_FILE:
 *
 *   some name                                 a word or phrase, upper and lower case alike
 *   =Name                                     exactly as written
 *   #allow <path pattern> | <text> | <why>    this text may stay in files whose path matches
 *   # anything else                           a note
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Made-up people of the examples and tests, and folders that belong to no one. */
const HOME_NAMES = new Set(['you', 'me', 'amy', 'ann', 'foo', 'somebody', 'test', 'user', 'username', 'name', 'someone', 'morgan', 'parker', 'shared', 'public', 'default', 'runner', 'runneradmin', 'builder'])

const EXAMPLE_MAIL = /@(?:[\w-]+\.)*(?:example|example\.(?:com|org|net)|test|invalid|localhost|local)$/i

/** What counts as private in any project. `skip` = a match that is not what it looks like. */
const RULES = [
  { id: 'home folder', re: /(?:\/Users\/|\/home\/|[A-Za-z]:\\{1,4}Users\\{1,4})([A-Za-z0-9][\w.-]*)/g, skip: (m) => { const who = m[1].toLowerCase().replace(/\.+$/, ''); return who.length === 1 || HOME_NAMES.has(who) } },
  {
    id: 'private address',
    re: /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/g
  },
  { id: 'private host', re: /\b[\w-]+\.[\w-]+\.ts\.net\b/gi },
  {
    id: 'email',
    re: /(?<![\w.+/:@%-])[A-Za-z][\w.+-]*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?![\w-])/g,
    // git@host:repo is an address of a repository; icon@2x.png and pkg@1.0.tgz are file names.
    skip: (m) => EXAMPLE_MAIL.test(m[0]) || /^git@/.test(m[0]) || /\.(?:png|jpe?g|webp|svg|js|mjs|ts|tsx|css|json|md|tgz|zip|py)$/i.test(m[0])
  },
  { id: 'private key block', secret: true, re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s*[A-Za-z0-9+/=]{16,}/g },
  {
    id: 'key shape',
    secret: true,
    re: /\b(?:sk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,}|AIza[\w-]{35}|AKIA[A-Z0-9]{16}|xox[abprs]-[\w-]{12,}|sb_secret_[\w-]{16,}|[rs]k_live_\w{16,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|eyJ[\w-]{16,}\.eyJ[\w-]{16,}\.[\w-]{16,})/g,
    skip: (m) => madeUp(m[0])
  }
]

const BAD_FILES = [
  [/(^|\/)\.env(\.[^/]*)?$/i, 'environment file', (f) => /(^|\/)\.env\.example$/.test(f)],
  [/\.(vars|key|pem|p12|pfx|keystore|mobileprovision|sqlite3?|db)$/i, 'key or database file'],
  [/(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/i, 'ssh key'],
  [/(^|\/)(\.DS_Store|\._[^/]+)$/, 'macOS metadata file']
]

/** Places where a match is meant to be there. Keep each one narrow and say why. */
const ALLOW = [
  { file: /^src\/main\/hero-computer\/hero-computer\.test\.ts$/, rule: 'home folder', text: /^\/home\/heroes$/, why: 'the fixed service account in the installer' },
  { file: /^src\/.*\.test\.tsx?$/, rule: 'private address', why: 'tests of how private address ranges are handled' },
  { file: /^src\/main\/.*tailscale\.ts$/, rule: 'private address', why: 'names the address range itself' },
  { file: /^src\/main\/favicons\.test\.ts$/, rule: 'private host', text: /^box\.tail1234\.ts\.net$/, why: 'a made-up host in a test of private hosts' },
  { file: /^skills\/ui-ux\/data\//, rule: 'home folder', text: /Users\\data$/, why: 'an upstream example path' },
  { file: /^src\/renderer\/src\/lib\/dot-messages\.test\.ts$/, rule: 'home folder', text: /^\/home\/helm$/, why: 'the service account of a server without a screen' },
  { file: /^package-lock\.json$/, rule: 'email', why: 'contact addresses package authors publish themselves' },
  { file: /^src\/main\/together\/github-publish\.ts$/, rule: 'email', text: /^helm@users\.noreply\.github\.com$/, why: 'the address that stands for no one' },
  { file: /^skills\//, rule: 'email', text: /@(?:company\.com|northwind\.co)$/, why: 'placeholder addresses in upstream skills' }
]

/** Keys of the tests: they say so, repeat themselves or count up. A real key does none of these. */
export function madeUp(key) {
  const body = key.replace(/^(?:sk-(?:ant-|proj-|or-v1-)?|gh[pousr]_|github_pat_|AIza|AKIA|xox[abprs]-|sb_secret_|[rs]k_live_|glpat-|npm_)/, '')
  if (/fake|test|example|dummy|sample|not-?a?-?real|unreal|secret|placeholder|your|never|xxxx|abcdef|012345|123456|987654/i.test(body)) return true
  return new Set(body.toLowerCase()).size < 9
}

/** The private word list: { words: [{ re, word }], allow: [{ file, text, why }] }. */
export function parseWords(text) {
  const words = []
  const allow = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#allow ')) {
      const [file, what, why] = line.slice(7).split(' | ').map((s) => s.trim())
      if (!file || !what || !why) throw new Error('private words: an #allow line needs "<path pattern> | <text> | <why>"')
      allow.push({ file: new RegExp(file), text: what, why })
    } else if (line && !line.startsWith('#')) {
      const exact = line.startsWith('=')
      const word = exact ? line.slice(1) : line
      const edge = (c, look) => (/[\p{L}\p{N}]/u.test(c) && exact ? look : '')
      words.push({ word, re: new RegExp(edge(word[0], '(?<![\\p{L}\\p{N}])') + escape(word) + edge(word.at(-1), '(?![\\p{L}\\p{N}])'), exact ? 'gu' : 'giu') })
    }
  }
  return { words, allow }
}

/** The readable text of a file: as it is, or for a binary its runs of plain characters (also two-byte ones). */
function readable(buf) {
  if (!buf.subarray(0, 8000).includes(0)) return { text: buf.toString('utf8'), binary: false }
  const one = buf.toString('latin1').match(/[\x20-\x7e]{6,}/g) ?? []
  const two = (buf.toString('latin1').match(/(?:[\x20-\x7e]\0){6,}/g) ?? []).map((s) => s.replaceAll('\0', ''))
  return { text: [...one, ...two].join('\n'), binary: true }
}

/** Findings in one file: [{ file, line, rule, text }]. `text` is left out for keys. */
export function checkFile(file, buf, { words = [], allow = [] } = {}) {
  const out = []
  // An exception covers a hit only when the hit is part of the excepted text itself, never because it stands nearby.
  const within = (whole, at, hit, part) => {
    const lower = part.toLowerCase()
    const from = Math.max(0, at - lower.length)
    const near = whole.slice(from, at + hit.length + lower.length).toLowerCase()
    for (let i = near.indexOf(lower); i >= 0; i = near.indexOf(lower, i + 1)) if (from + i <= at && from + i + lower.length >= at + hit.length) return true
    return false
  }
  const allowed = (rule, hit, whole, at) =>
    ALLOW.some((a) => a.rule === rule && a.file.test(file) && (!a.text || a.text.test(hit))) || (rule === 'private word' && allow.some((a) => a.file.test(file) && within(whole, at, hit, a.text)))
  for (const [re, what, ok] of BAD_FILES) if (re.test(file) && !ok?.(file)) out.push({ file, line: 0, rule: what })
  for (const { re } of words) for (const m of file.matchAll(re)) if (!allowed('private word', m[0], file, m.index)) out.push({ file, line: 0, rule: 'private word', text: m[0] })
  const { text, binary } = readable(buf)
  const add = (rule, m, secret) => {
    if (allowed(rule, m[0], text, m.index)) return
    out.push({ file, line: binary ? 0 : text.slice(0, m.index).split('\n').length, rule, ...(secret ? {} : { text: m[0] }) })
  }
  for (const r of RULES) {
    // The pinned licences include 26 published author contacts. Any change to that list requires review.
    if (file === 'docs/THIRD_PARTY_NOTICES.md' && r.id === 'email') {
      const credits = [...text.matchAll(r.re)].filter((m) => !r.skip?.(m)).map((m) => m[0]).sort()
      if (createHash('sha256').update(credits.join('\n')).digest('hex') === '1fa0b533d4ffcc0f6ab99295d1c04ff498919f7db9dad30c52e293801157a6ef') continue
    }
    for (const m of text.matchAll(r.re)) if (!r.skip?.(m)) add(r.id, m, r.secret)
  }
  for (const { re } of words) for (const m of text.matchAll(re)) add('private word', m)
  return out
}

export function checkTree(root, lists) {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1e8 }).split('\0').filter(Boolean)
  const found = []
  for (const f of files) {
    const p = join(root, f)
    if (!existsSync(p) && !lstatSync(p, { throwIfNoEntry: false })) continue
    const stat = lstatSync(p)
    if (stat.isDirectory()) continue
    found.push(...checkFile(f, stat.isSymbolicLink() ? Buffer.from(readlinkSync(p)) : readFileSync(p), lists))
  }
  return { files: files.length, found }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const given = process.argv.find((a) => a.startsWith('--root='))?.slice(7)
  const root = given ? resolve(given) : join(dirname(fileURLToPath(import.meta.url)), '..')
  const file = process.env.HELM_PRIVATE_WORDS_FILE
  // A named list that cannot be read stops the check: a silent miss would look clean.
  const lists = file ? parseWords(readFileSync(file, 'utf8')) : { words: [], allow: [] }
  const { files, found } = checkTree(root, lists)
  for (const h of found) console.log(`${h.file}${h.line ? `:${h.line}` : ''}  ${h.rule}${h.text ? `: ${h.text}` : ''}`)
  console.log(`${files} files, ${lists.words.length} private words, ${found.length} finding${found.length === 1 ? '' : 's'}`)
  if (!file) console.log('No private word list: set HELM_PRIVATE_WORDS_FILE to check your own names too.')
  process.exit(found.length ? 1 : 0)
}
