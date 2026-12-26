#!/usr/bin/env node
/**
 * Runs the dictation fixtures through both stages: stage 1 (the instant rules) and the REAL smart pass on Apple's on-device
 * model through Tinihero Dictation.app (text only: no mic, no sound). Fresh temp HOME; never reads his files.
 *   node scripts/dictation-bench.mjs [--label=x] [--runs=2]     writes docs/dictation-bench-<label>.json
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatStage1 } from '../src/shared/dictation-text.ts'
import { EXAMPLES, SYSTEM_PROMPT, guardSmart, smartMaxTokens, smartWorthIt, wrapTranscript } from '../src/shared/dictation-smart.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d
const runs = Number(arg('runs', '2'))
const label = arg('label', 'run')
const read = (f) => JSON.parse(readFileSync(join(root, 'src/shared/fixtures', f), 'utf8'))
const extra = read('dictation-extra.json')
const cases = [
  ...read('dictation-section13.json').filter((c) => c.id !== 'A10').map((c) => ({ ...c, set: 'section13' })),
  ...extra.adversarial.map((c) => ({ ...c, set: 'adversarial' })),
  ...extra.plain.map((c) => ({ ...c, set: 'plain' })),
  ...extra.spoken.map((c) => ({ ...c, set: 'spoken' }))
]
const home = mkdtempSync(join(tmpdir(), 'helm-dict-bench-'))
const exe = join(root, 'build/dictation/Tinihero Dictation.app/Contents/MacOS/tinihero-dictation')
const child = spawn(exe, [], { env: { HOME: home, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, stdio: ['pipe', 'pipe', 'ignore'] })
let buf = ''
let n = 1
const pending = new Map()
child.stdout.setEncoding('utf8').on('data', (d) => {
  buf += d
  for (let i; (i = buf.indexOf('\n')) >= 0; ) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    try {
      const m = JSON.parse(line)
      if (m.id && pending.has(m.id) && typeof m.ok === 'boolean') pending.get(m.id)(m), pending.delete(m.id)
    } catch {}
  }
})
const call = (cmd, args = {}) => new Promise((res) => { const id = n++; pending.set(id, res); child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n') })

const perms = await call('perms')
console.log('helper', JSON.stringify(perms.result))
if (perms.result.smart !== 'available') console.log('Apple model unavailable: smart runs will fail')
const prefix = { system: SYSTEM_PROMPT, examples: EXAMPLES }
await call('smart-warm', prefix)
await new Promise((r) => setTimeout(r, 1500))
const out = []
for (const c of cases) {
  const t0 = performance.now()
  const stage1 = formatStage1(c.text)
  const stage1Ms = performance.now() - t0
  const rec = { id: c.id, set: c.set, title: c.title, words: c.text.split(/\s+/).length, input: c.text, stage1, stage1Ms, smart: [] }
  if (smartWorthIt(stage1)) {
    for (let i = 0; i < runs; i++) {
      const r = await call('format', { ...prefix, prompt: wrapTranscript(stage1), maxTokens: smartMaxTokens(stage1) })
      if (r.ok) {
        const g = guardSmart(stage1, r.result.text)
        rec.smart.push({ text: r.result.text, ms: r.result.modelMs, guard: g })
      } else rec.smart.push({ error: r.error, ms: r.ms })
    }
  }
  out.push(rec)
  const s = rec.smart[0]
  console.log(`${c.id.padEnd(4)} ${String(rec.words).padStart(4)}w s1 ${stage1Ms.toFixed(2)}ms  smart ${rec.smart.map((x) => (x.error ? x.error : `${Math.round(x.ms)}ms${x.guard.ok ? '' : `(${x.guard.reason})`}`)).join(', ') || 'skip'}`)
  void s
}
child.stdin.end()
writeFileSync(join(root, `docs/dictation-bench-${label}.json`), JSON.stringify(out, null, 1))
