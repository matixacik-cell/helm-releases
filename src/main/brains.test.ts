import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type HelmSettings } from '@shared/settings'
import { Brains } from './brains'

describe('Brains.setup', () => {
  it('a slow Claude check started before a save reports the settings as they are when it ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-brains-race-'))
    try {
      writeFileSync(join(dir, '.env'), '')
      let settings: HelmSettings = DEFAULT_SETTINGS
      const b = new Brains({ envFiles: () => [join(dir, '.env')], writeFile: join(dir, '.env'), settings: () => settings, nodePath: '', env: {} })
      let release: () => void = () => undefined
      const gate = new Promise<void>((r) => (release = r))
      b.claudeStatus = async () => {
        await gate
        return { at: Date.now(), launcher: null, version: null, loggedIn: false, authMethod: null }
      }
      const early = b.setup()
      // The user saves their own server while the check is still running.
      settings = { ...settings, brains: { ...settings.brains, custom: { baseUrl: 'http://127.0.0.1:9/v1', model: 'fake-coder' } } }
      release()
      expect((await early).custom).toEqual({ baseUrl: 'http://127.0.0.1:9/v1', model: 'fake-coder' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
