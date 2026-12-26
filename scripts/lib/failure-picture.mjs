/**
 * What a hidden test Helm looked like when its test stopped: a picture and the text on screen.
 * Only with --failure-pictures=<folder> (the Windows check: nobody can look at that machine).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv.find((a) => a.startsWith('--failure-pictures='))?.slice('--failure-pictures='.length)

/** The same picture for a moment that went well. */
export async function proofPicture(app, name) {
  if (!dir) return
  try {
    mkdirSync(dir, { recursive: true })
    // A hidden window draws a few times a second: let it draw what the page already says.
    await new Promise((r) => setTimeout(r, 1_000))
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(dir, `${name}.png`), Buffer.from(b64, 'base64'))
  } catch (e) {
    console.log('no picture of', name, e?.message ?? e)
  }
}

export async function failurePicture(app, page, name) {
  if (!dir) return
  try {
    mkdirSync(dir, { recursive: true })
    console.log('on screen:', (await page.locator('body').innerText({ timeout: 5_000 })).replace(/\s*\n\s*/g, ' | ').slice(0, 3000))
    console.log('message boxes:', JSON.stringify(await page.locator('textarea').evaluateAll((els) => els.map((e) => ({ words: e.value.slice(0, 200), focused: e === document.activeElement })))))
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(dir, `FAILED-${name}.png`), Buffer.from(b64, 'base64'))
  } catch (e) {
    console.log('no picture of the failure:', e?.message ?? e)
  }
}
