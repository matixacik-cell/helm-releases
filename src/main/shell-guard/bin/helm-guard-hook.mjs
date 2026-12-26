// @ts-check
/**
 * Claude's PreToolUse hook: passes the question on stdin to Helm (shell guard or file locks) and prints the answer.
 * Exit 2 blocks the tool call, and that is what any failure here does: Helm unreachable, a timeout,
 * an HTTP error or an answer that is not a JSON object. Usage: helm-guard-hook.mjs <url>
 *
 * The request is plain http, never fetch: Helm may hold it open while its card waits for the user, and a
 * fetch gives up after 300 s without an answer (which used to end a waiting card in "could not check").
 * The texts match src/main/shell-guard/server.ts (GUARD_NO_CHECK, GUARD_ASKER_GAVE_UP; hook.test.ts checks).
 */
import { request } from 'node:http'

export const WAIT_MS = 3_600_000
const NO_ANSWER = 'Blocked: Tinihero could not check this.'
const GAVE_UP = 'Not run. Tinihero was still waiting, most likely for the user to allow this, and no answer came in an hour. Do other work, or tell the user what you need and run it again when they are back.'

async function readStdin() {
  const chunks = []
  for await (const c of process.stdin) chunks.push(c)
  return Buffer.concat(chunks)
}

/** @param {string} url @param {Buffer} body @returns {Promise<{ status: number, text: string }>} */
function post(url, body) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': body.length } }, (res) => {
      /** @type {Buffer[]} */
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('gave up'), { gaveUp: true })), WAIT_MS)
    req.on('error', reject)
    req.on('close', () => clearTimeout(timer))
    req.end(body)
  })
}

async function main() {
  const url = process.argv[2]
  if (!url) throw new Error('no guard address')
  const res = await post(url, await readStdin())
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
  const answer = JSON.parse(res.text)
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new Error('not an object')
  process.stdout.write(res.text)
}

main().catch((e) => {
  process.stderr.write(`${e && e.gaveUp ? GAVE_UP : NO_ANSWER}\n`)
  process.exit(2)
})
