import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findProjectIcon } from './project-icon'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-icon-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const put = (rel: string, bytes = 'x') => {
  mkdirSync(join(dir, rel, '..'), { recursive: true })
  writeFileSync(join(dir, rel), bytes)
}

describe('project icon detection', () => {
  it('nothing -> null', () => {
    expect(findProjectIcon(dir)).toBeNull()
    expect(findProjectIcon(join(dir, 'missing'))).toBeNull()
  })

  it('Next.js app icon beats the favicon; favicon.ico in public is found', () => {
    put('public/favicon.ico')
    expect(findProjectIcon(dir)).toEqual({ path: join(dir, 'public/favicon.ico'), type: 'ico' })
    put('app/icon.png')
    expect(findProjectIcon(dir)).toEqual({ path: join(dir, 'app/icon.png'), type: 'png' })
  })

  it('an iOS AppIcon set: the biggest PNG, one folder down', () => {
    put('MyApp/Assets.xcassets/AppIcon.appiconset/small.png', 'x')
    put('MyApp/Assets.xcassets/AppIcon.appiconset/big.png', 'xxxxxx')
    put('MyApp/Assets.xcassets/AppIcon.appiconset/Contents.json', '{}')
    expect(findProjectIcon(dir)).toEqual({ path: join(dir, 'MyApp/Assets.xcassets/AppIcon.appiconset/big.png'), type: 'png' })
  })

  it('empty or huge files are ignored', () => {
    put('public/favicon.ico', '')
    put('public/favicon.png', 'x'.repeat(3 * 1024 * 1024))
    expect(findProjectIcon(dir)).toBeNull()
  })
})
