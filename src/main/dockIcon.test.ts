import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dockIconPath } from './dockIcon'

const root = join(__dirname, '..', '..')

describe('dockIconPath', () => {
  it('dev: the build/ PNGs', () => {
    expect(dockIconPath({ dark: true, packaged: false, resourcesPath: '/r', appPath: '/a' })).toBe('/a/build/icon-dark.png')
    expect(dockIconPath({ dark: false, packaged: false, resourcesPath: '/r', appPath: '/a' })).toBe('/a/build/icon.png')
  })
  it('packaged: Resources/dock, as config/electron-builder.yml copies them', () => {
    expect(dockIconPath({ dark: true, packaged: true, resourcesPath: '/r', appPath: '/a' })).toBe('/r/dock/icon-dark.png')
    expect(dockIconPath({ dark: false, packaged: true, resourcesPath: '/r', appPath: '/a' })).toBe('/r/dock/icon-light.png')
    const yml = readFileSync(join(root, 'config/electron-builder.yml'), 'utf8')
    expect(yml).toContain('to: dock/icon-light.png')
    expect(yml).toContain('to: dock/icon-dark.png')
    expect(yml).toContain('CFBundleIconName: Helm')
  })
  it('the generated icon files exist', () => {
    for (const f of ['icon.png', 'icon-dark.png', 'icon.icns', 'icon.ico', 'mac/Assets.car', 'Helm.icon/icon.json']) {
      expect(existsSync(join(root, 'build', f)), f).toBe(true)
    }
  })
})
