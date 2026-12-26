import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyPicture, dataUrlBytes, loadPicture, pictureRef, saveName, savePicture, type PictureImages } from './pictures'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function fakeImages(empty = false): PictureImages & { made: string[] } {
  const made: string[] = []
  const img = (from: string) => {
    made.push(from)
    return { isEmpty: () => empty, getSize: () => ({ width: 1200, height: 800 }), toDataURL: () => 'data:image/png;base64,UkVFTkNPREVE', toPNG: () => PNG }
  }
  return { made, createFromPath: (p) => img(p), createFromDataURL: () => img('data') }
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pictures-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('loadPicture', () => {
  it('sends a PNG or JPEG as its own bytes, with its real size', () => {
    const p = join(dir, 'boat.png')
    writeFileSync(p, PNG)
    expect(loadPicture(fakeImages(), p)).toEqual({ url: `data:image/png;base64,${PNG.toString('base64')}`, width: 1200, height: 800 })
  })

  it('turns a format the page cannot draw (HEIC) into a PNG', () => {
    const p = join(dir, 'photo.heic')
    writeFileSync(p, 'heic bytes')
    expect(loadPicture(fakeImages(), p)?.url).toBe('data:image/png;base64,UkVFTkNPREVE')
  })

  it('gives null for a missing file, a non-picture or an empty image', () => {
    expect(loadPicture(fakeImages(), join(dir, 'gone.png'))).toBeNull()
    const txt = join(dir, 'notes.txt')
    writeFileSync(txt, 'hi')
    expect(loadPicture(fakeImages(), txt)).toBeNull()
    const p = join(dir, 'broken.png')
    writeFileSync(p, 'x')
    expect(loadPicture(fakeImages(true), p)).toBeNull()
  })
})

describe('pictureRef + saveName', () => {
  it('accepts a real picture file or an image data URL, nothing else', () => {
    const p = join(dir, 'a.png')
    writeFileSync(p, PNG)
    expect(pictureRef({ path: p })).toEqual({ path: p })
    expect(pictureRef({ path: join(dir, 'missing.png') })).toBeNull()
    expect(pictureRef({ path: '/etc/passwd' })).toBeNull()
    expect(pictureRef({ dataUrl: 'data:image/jpeg;base64,AAAA', name: 'Shot' })).toEqual({ dataUrl: 'data:image/jpeg;base64,AAAA', name: 'Shot' })
    expect(pictureRef({ dataUrl: 'data:text/html;base64,AAAA' })).toBeNull()
    expect(pictureRef('nope')).toBeNull()
  })

  it('names a save after the file, or a clean name with the right extension', () => {
    expect(saveName({ path: '/x/y/boat.png' })).toBe('boat.png')
    expect(saveName({ dataUrl: 'data:image/jpeg;base64,AAAA', name: 'Screenshot Safari: 09.05.png' })).toBe('Screenshot Safari 09.05.jpg')
    expect(saveName({ dataUrl: 'data:image/png;base64,AAAA', name: '' })).toBe('Picture.png')
  })

  it('reads a data URL back to bytes', () => {
    expect(dataUrlBytes(`data:image/png;base64,${PNG.toString('base64')}`)?.bytes.equals(PNG)).toBe(true)
    expect(dataUrlBytes('data:image/png;base64,')).toBeNull()
  })
})

describe('copyPicture', () => {
  it('puts the picture itself (PNG bytes) on the clipboard', async () => {
    const got: Buffer[] = []
    expect(await copyPicture(fakeImages(), { path: '/x/boat.png' }, async (png) => void got.push(png))).toBe(true)
    expect(got).toEqual([PNG])
  })

  it('says no for an empty image or a clipboard that fails', async () => {
    expect(await copyPicture(fakeImages(true), { path: '/x/boat.png' }, async () => undefined)).toBe(false)
    expect(
      await copyPicture(fakeImages(), { path: '/x/boat.png' }, async () => {
        throw new Error('busy')
      })
    ).toBe(false)
  })
})

describe('savePicture', () => {
  it('starts in Downloads with the file name and copies the bytes to where the user chose', async () => {
    const src = join(dir, 'boat.png')
    writeFileSync(src, PNG)
    const dest = join(dir, 'chosen.png')
    let asked = ''
    const out = await savePicture({ path: src }, '/Users/me/Downloads', async (d) => ((asked = d), dest))
    expect(asked).toBe(join('/Users/me/Downloads', 'boat.png'))
    expect(out).toBe(dest)
    expect(readFileSync(dest).equals(PNG)).toBe(true)
  })

  it('writes a screenshot that only exists as a data URL', async () => {
    const dest = join(dir, 'shot.png')
    await savePicture({ dataUrl: `data:image/png;base64,${PNG.toString('base64')}`, name: 'Shot' }, dir, async () => dest)
    expect(readFileSync(dest).equals(PNG)).toBe(true)
  })

  it('does nothing when the user cancels', async () => {
    expect(await savePicture({ path: join(dir, 'boat.png') }, dir, async () => null)).toBeNull()
  })
})
