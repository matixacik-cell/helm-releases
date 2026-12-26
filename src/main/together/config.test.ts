import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBakedTogetherConfig, resolveTogetherConfig } from './config'

const baked = { url: 'https://baked.supabase.co', key: 'sb_publishable_baked' }

describe('where the live channel comes from', () => {
  it('the .env (loaded into the environment) wins over the baked config', () => {
    expect(resolveTogetherConfig({ HELM_TOGETHER_URL: 'https://mine.supabase.co', HELM_TOGETHER_KEY: 'sb_publishable_mine' }, baked)).toEqual({ url: 'https://mine.supabase.co', key: 'sb_publishable_mine' })
  })
  it('no .env: the baked config', () => {
    expect(resolveTogetherConfig({}, baked)).toEqual(baked)
  })
  it('a half-filled .env never mixes with the baked pair', () => {
    expect(resolveTogetherConfig({ HELM_TOGETHER_URL: 'https://mine.supabase.co' }, baked)).toEqual(baked)
    expect(resolveTogetherConfig({ HELM_TOGETHER_KEY: 'sb_publishable_mine' }, null)).toBeNull()
  })
  it('neither: not set up', () => {
    expect(resolveTogetherConfig({}, null)).toBeNull()
  })
})

describe('the baked file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-baked-'))
  it('reads the pair; empty or missing means not set up', () => {
    expect(readBakedTogetherConfig(dir)).toBeNull()
    writeFileSync(join(dir, 'public-client-config.json'), JSON.stringify({ url: '', key: '' }))
    expect(readBakedTogetherConfig(dir)).toBeNull()
    writeFileSync(join(dir, 'public-client-config.json'), JSON.stringify(baked))
    expect(readBakedTogetherConfig(dir)).toEqual(baked)
  })
})
