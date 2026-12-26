import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { saveGeneratedImage } from './generated-image'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('saveGeneratedImage', () => {
  it('writes a png Codex sent as base64 and refuses anything else', () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-img-'))
    const path = saveGeneratedImage(dir, 'call/img 1', PNG.toString('base64'))
    expect(path).toBe(join(dir, 'generated_images', 'callimg1.png'))
    expect(readFileSync(path!)).toEqual(PNG)
    expect(saveGeneratedImage(dir, 'x', 'not-an-image')).toBeUndefined()
    expect(saveGeneratedImage(dir, 'x', '')).toBeUndefined()
  })
})
