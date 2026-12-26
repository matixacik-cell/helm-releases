import { describe, expect, it } from 'vitest'
import { FLOOD_MAX_BYTES, FLOOD_MAX_FILES, heldButtons, heldSentence, sizeWords } from '@shared/together'
import { excludeLine, isJunk, mergeFloods, profileRoots, pushLimitMs, splitFlood, under, whereWords, type NewFile } from './flood'
import { heldBack } from './git'

const files = (dir: string, n: number, size = 1000): NewFile[] => Array.from({ length: n }, (_, i) => ({ path: `${dir}f${i}.bin`, size }))

describe('tool leftovers never get shared', () => {
  it("the taste skill's scratch folder, caches and Chrome's own folders are junk wherever they are", () => {
    for (const f of [
      '.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/Cache_Data/f_0001',
      '.taste-skill/chrome-cons/run-3302-mwawtgws/optimization_guide_model_store/13/model.tflite',
      '.taste-skill/consistency/report.json',
      'site/.taste-skill/chrome-shoot/Local State',
      'tools/__pycache__/gen.cpython-314.pyc',
      '.cache/puppeteer/chrome/mac/x',
      'tmp/profile-7/GrShaderCache/data_1',
      'out/prof/component_crx_cache/abc',
      'out/prof/Safe Browsing/UrlSoceng.store',
      '.eslintcache'
    ])
      expect(isJunk(f), f).toBe(true)
    for (const f of ['.taste-skill/waivers.json', '.taste-skill/build.json', 'src/app.ts', 'assets/logo.png', 'src/default/index.ts', 'docs/cache.md', 'app/cache/route.ts']) expect(isJunk(f), f).toBe(false)
    // `heldBack` is what a sync and "Put it on GitHub" both ask: secrets and junk alike.
    expect(heldBack('.taste-skill/chrome-cons/run-1/Default/Preferences')).toBe(true)
    expect(heldBack('.env')).toBe(true)
    expect(heldBack('src/app.ts')).toBe(false)
  })

  it('a whole Chrome profile is found by its shape, whatever the folder is called', () => {
    const list = ['shots/browser-data/Local State', 'shots/browser-data/Default/Preferences', 'shots/browser-data/Default/History', 'shots/browser-data/First Run', 'shots/home.png', 'src/Local State', 'src/app.ts']
    const roots = profileRoots(list)
    expect(roots).toEqual(['shots/browser-data/'])
    expect(isJunk('shots/browser-data/Default/History', roots)).toBe(true)
    expect(isJunk('shots/browser-data/anything/else.bin', roots)).toBe(true)
    expect(isJunk('shots/home.png', roots)).toBe(false)
    // `Local State` alone proves nothing, and the project's own top folder is never a profile.
    expect(isJunk('src/Local State', roots)).toBe(false)
    expect(profileRoots(['Local State', 'Default/Preferences', 'First Run'])).toEqual([])
  })
})

describe('the flood guard', () => {
  it('the limits: 200 new files or 25 MB in one sync', () => {
    expect([FLOOD_MAX_FILES, FLOOD_MAX_BYTES]).toEqual([200, 25 * 1024 * 1024])
    expect(splitFlood(files('src/', 200))).toMatchObject({ flood: null })
    expect(splitFlood(files('src/', 201)).flood).toMatchObject({ count: 201 })
    expect(splitFlood([{ path: 'video/intro.mp4', size: FLOOD_MAX_BYTES + 1 }]).flood).toMatchObject({ count: 1, prefixes: ['video/intro.mp4'] })
  })

  it("the user's flood: 2,263 files in one folder are held as that folder; the user's own new files still go out", () => {
    const profile = files('.shots/chrome/run-3302/Default/Cache/', 1500, 40_000).concat(files('.shots/chrome/run-3302/GrCache/', 700, 60_000), files('.shots/chrome/run-3302/', 63, 500_000))
    const mine: NewFile[] = [
      { path: 'src/hero.tsx', size: 2_000 },
      { path: 'src/hero.css', size: 900 },
      { path: '.shots/readme.md', size: 100 }
    ]
    const { share, flood } = splitFlood([...profile, ...mine])
    expect(share.sort()).toEqual(['.shots/readme.md', 'src/hero.css', 'src/hero.tsx'])
    expect(flood).toMatchObject({ count: 2263, prefixes: ['.shots/chrome/run-3302/'] })
    expect(flood!.bytes).toBe(1500 * 40_000 + 700 * 60_000 + 63 * 500_000)
  })

  it('two heavy folders are held one after the other until the rest fits', () => {
    const { share, flood } = splitFlood([...files('a/', 150), ...files('b/', 120), ...files('c/', 30)])
    expect(flood!.prefixes).toEqual(['a/'])
    expect(share.length).toBe(150)
    const three = splitFlood([...files('a/', 300), ...files('b/', 250), ...files('c/', 30)])
    expect(three.flood!.prefixes).toEqual(['a/', 'b/'])
    expect(three.share.length).toBe(30)
  })

  it('hundreds of loose files in one folder are one thing to hold, not hundreds', () => {
    const loose = splitFlood([...files('', 300), { path: 'src/app.ts', size: 10 }])
    expect(loose.flood).toMatchObject({ count: 300, prefixes: ['*'] })
    expect(loose.share).toEqual(['src/app.ts'])
    expect(whereWords('*')).toBe('the top folder')
    expect(under('f1.bin', '*')).toBe(true)
    expect(under('src/app.ts', '*')).toBe(false)
    // Inside a folder they are held as that folder.
    const inFolder = splitFlood([...files('photos/', 300), ...files('photos/raw/', 5)])
    expect(inFolder.flood).toMatchObject({ count: 305, prefixes: ['photos/'] })
  })

  it('a folder the user said yes to is shared however much is in it, and does not count', () => {
    const { share, flood } = splitFlood([...files('assets/icons/', 900), ...files('src/', 50)], ['assets/icons/'])
    expect(flood).toBeNull()
    expect(share.length).toBe(950)
  })

  it('floods add up, and the words say how much and where', () => {
    const a = splitFlood(files('a/', 300, 1024 * 1024)).flood
    const b = splitFlood(files('b/', 250)).flood
    expect(mergeFloods(a, b)).toMatchObject({ count: 550, prefixes: ['a/', 'b/'] })
    expect(mergeFloods(a, null)).toBe(a)
    expect(sizeWords(130 * 1024 * 1024)).toBe('130 MB')
    expect(sizeWords(2.4 * 1024 * 1024)).toBe('2.4 MB')
    expect(sizeWords(300)).toBe('1 KB')
    expect(sizeWords(1.5 * 1024 * 1024 * 1024)).toBe('1.5 GB')
    const held = { count: 2263, bytes: 130 * 1024 * 1024, where: ['.shots/chrome/run-3302/'] }
    expect(heldSentence({ ...held, committed: false })).toBe('2,263 new files (130 MB) in .shots/chrome/run-3302/ stayed on this computer. That is a lot for one share, so Tinihero is asking first.')
    expect(heldSentence({ ...held, committed: true })).toBe('Not sent: your saved changes add 2,263 new files (130 MB), mostly in .shots/chrome/run-3302/. That is a lot for one share, so Tinihero is asking first.')
    expect(heldSentence({ count: 1, bytes: 150 * 1024 * 1024, where: ['clip.mov'], committed: true, tooBig: true })).toBe('Not sent: clip.mov is over 100 MB, and GitHub refuses a file that big.')
    expect(heldButtons({ committed: false })).toEqual({ share: 'Share them', keep: 'Keep private' })
    expect(heldButtons({ committed: true })).toEqual({ share: 'Send anyway', keep: 'Leave them out' })
    expect(heldButtons({ committed: true, tooBig: true })).toEqual({ share: null, keep: 'Leave them out' })
  })

  it("Keep private writes exact lines for git's local ignore file", () => {
    expect(excludeLine('.shots/chrome/run-3302/')).toBe('/.shots/chrome/run-3302/')
    expect(excludeLine('big file [1].zip')).toBe('/big file \\[1\\].zip')
    expect(excludeLine('a*b?.bin')).toBe('/a\\*b\\?.bin')
  })

  it('a push gets a minute plus its size at a slow upload speed, half an hour at most', () => {
    expect(pushLimitMs(0)).toBe(60_000)
    expect(pushLimitMs(25 * 1024 * 1024)).toBe(60_000 + 256_000)
    // The user's 130 MB: 60 s was never going to be enough.
    expect(pushLimitMs(130 * 1024 * 1024)).toBeGreaterThan(20 * 60_000)
    expect(pushLimitMs(10 * 1024 * 1024 * 1024)).toBe(30 * 60_000)
  })
})
