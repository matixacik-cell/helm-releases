// @ts-check
/** helm-browser CLI (for DeepSeek/Pi's bash tool). Run `helm-browser help`. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { CLI_HELP, ToolError, batchSteps, callBrowser, connection, formatPageText, needsYou, parseCli, runBatch, toolsFor } from './lib.mjs'

/**
 * A picture in a result (a screenshot, or a scroll with --shot) goes to a file; the model reads it
 * only if it needs to. Returns the result without its image data.
 * @param {any} result @param {string} [path]
 */
function savePicture(result, path) {
  const data = result.imageBase64 ?? result.pngBase64
  if (!data) return result
  // Helm's panel answers a PNG, the dots computer and the user's Chrome a small JPEG.
  const ext = result.mimeType === 'image/jpeg' ? 'jpg' : 'png'
  const file = resolve(path ?? join(tmpdir(), 'helm-browser', `shot-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, Buffer.from(data, 'base64'))
  const { imageBase64: _i, pngBase64: _p, mimeType: _m, ...rest } = result
  return { path: file, ...rest }
}

/**
 * One result as the model reads it.
 * @param {string} command @param {any} result @param {{json?: boolean, screenshotPath?: string}} [o]
 */
function show(command, result, o = {}) {
  if (command === 'snapshot' && !o.json) return result.formatted
  if (command === 'page_text' && !o.json) return formatPageText(result, true)
  if (command === 'snapshot') delete result.formatted
  if (command === 'screenshot') {
    const { path, width, height, url, phone } = savePicture(result, o.screenshotPath)
    return JSON.stringify({ path, width, height, url, ...(phone ? { phone: true } : {}) }, null, 2)
  }
  return JSON.stringify(savePicture(result), null, 2)
}

async function main() {
  const parsed = parseCli(process.argv.slice(2))
  if ('help' in parsed) {
    process.stdout.write(CLI_HELP + '\n')
    return
  }
  const conn = connection(process.env)
  if (parsed.command === 'needs_you') {
    const w = await needsYou(conn, /** @type {{what: string}} */ (parsed.args).what)
    process.stdout.write(w.say + '\n')
    return
  }
  if (parsed.command === 'batch') {
    const steps = batchSteps(parsed.args.steps, toolsFor(process.env))
    const done = await runBatch(conn, steps)
    const lines = done.map((d, i) => `== ${i + 1}. ${d.tool}${d.ok ? '' : ' FAILED'}\n${d.ok ? show(d.command, d.result) : d.error}`)
    if (done.length < steps.length) lines.push(`(steps ${done.length + 1}-${steps.length} did not run)`)
    process.stdout.write(lines.join('\n\n') + '\n')
    if (done.some((d) => !d.ok)) process.exitCode = 1
    return
  }
  const result = await callBrowser(conn, parsed.command, parsed.args)

  if (parsed.command === 'dot_desktop' && result?.mimeType === 'image/jpeg') {
    const file = join(tmpdir(), 'helm-browser', `desktop-${Date.now()}.jpg`)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, Buffer.from(result.image, 'base64'), { mode: 0o600 })
    process.stdout.write(JSON.stringify({ path: file, width: result.width, height: result.height }) + '\n')
    return
  }
  process.stdout.write(show(parsed.command, result, parsed) + '\n')
}

main().catch((err) => {
  const msg = err instanceof ToolError ? err.message : err instanceof Error ? err.stack || err.message : String(err)
  process.stderr.write(`Error: ${msg}\n`)
  process.exit(1)
})
