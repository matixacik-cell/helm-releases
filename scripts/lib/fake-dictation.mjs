#!/usr/bin/env node
/**
 * FakeDictation: the Tinihero Dictation protocol with no audio and no native code (hidden e2e, permission paths).
 * Env: HELM_DICTATION_FAKE_MIC (granted|denied|undetermined), _GRANT_AFTER_MS / _GRANT_FILE (flips to granted),
 * _SMART (available|off), _SCRIPT = JSON [{ms, finalized?, volatile?}], _FINAL = JSON [segments], _SMART_REPLY = text or "!" + error code.
 */
import { existsSync } from 'node:fs'
const env = process.env
const t0 = Date.now()
const grantAfter = Number(env.HELM_DICTATION_FAKE_GRANT_AFTER_MS || 0)
let mic = env.HELM_DICTATION_FAKE_MIC || 'granted'
const currentMic = () => ((grantAfter && Date.now() - t0 > grantAfter) || (env.HELM_DICTATION_FAKE_GRANT_FILE && existsSync(env.HELM_DICTATION_FAKE_GRANT_FILE)) ? 'granted' : mic)
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
const event = (name, f) => out({ event: name, ...f })
const script = JSON.parse(env.HELM_DICTATION_FAKE_SCRIPT || '[{"ms":200,"volatile":"Hello"},{"ms":500,"volatile":"Hello from"},{"ms":800,"finalized":["Hello from Tinihero."],"volatile":""}]')
const finalSegs = JSON.parse(env.HELM_DICTATION_FAKE_FINAL || '["Hello from Tinihero."]')
let timers = []
let levelTimer = null
function halt() {
  timers.forEach(clearTimeout)
  timers = []
  clearInterval(levelTimer)
}
let buf = ''
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d
  for (let i; (i = buf.indexOf('\n')) >= 0; ) {
    const req = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    handle(req)
  }
})
process.stdin.on('end', () => process.exit(0))
function ok(id, result = {}) { out({ id, ok: true, result, ms: 1 }) }
function fail(id, error) { out({ id, ok: false, error, ms: 1 }) }
function handle(req) {
  const { id, cmd, session } = req
  if (cmd === 'perms') return ok(id, { mic: currentMic(), speech: 'not-needed', engine: 'speechanalyzer', smart: env.HELM_DICTATION_FAKE_SMART || 'off', responsible: 'self', version: 1 })
  if (cmd === 'request') return ok(id, {})
  if (cmd === 'warm' || cmd === 'smart-warm') return ok(id, {})
  if (cmd === 'format') {
    const reply = env.HELM_DICTATION_FAKE_SMART_REPLY || req.prompt.split('\n')[1]
    if (reply.startsWith('!')) return fail(id, reply.slice(1))
    return setTimeout(() => ok(id, { text: reply, modelMs: 40 }), 40)
  }
  if (cmd === 'start') {
    if (currentMic() !== 'granted') return fail(id, 'mic-denied')
    event('started', { id: session, t: 3 })
    ok(id, { locale: 'en-US', readyMs: 4 })
    levelTimer = setInterval(() => event('level', { id: session, v: env.HELM_DICTATION_FAKE_QUIET ? 0 : 0.3 + Math.random() * 0.5 }), 60)
    let finalized = []
    for (const s of script) {
      timers.push(setTimeout(() => {
        if (s.finalized) finalized = s.finalized
        event('partial', { id: session, finalized, volatile: s.volatile ?? '', fedMs: s.ms })
      }, s.ms))
    }
    return
  }
  if (cmd === 'stop') {
    halt()
    setTimeout(() => { event('final', { id: session, segments: finalSegs, stopMs: 11 }); ok(id, { stopMs: 11 }) }, 15)
    return
  }
  if (cmd === 'cancel') { halt(); return ok(id, {}) }
  fail(id, 'unknown')
}
