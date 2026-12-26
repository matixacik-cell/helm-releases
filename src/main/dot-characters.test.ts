import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { avatarLook } from '@shared/avatar'
import { defaultCharacter, isBuiltInCharacter, packOf, toCharacterId } from '@shared/dot-characters'
import { toDotLook } from '@shared/dots'

const ROOT = resolve(__dirname, '../..')

describe('dot characters', () => {
  it('reads ids: a built-in one or <pack>/<id>, nothing else', () => {
    expect(toCharacterId('owl')).toBe('owl')
    expect(toCharacterId('heroes/hero-one')).toBe('heroes/hero-one')
    for (const bad of ['', 'Owl', '../x', 'a/b/c', '/owl', 'owl/', 'a b', 42, null, 'x'.repeat(41)]) expect(toCharacterId(bad)).toBeNull()
    expect(packOf('heroes/hero-one')).toBe('heroes')
    expect(packOf('owl')).toBeNull()
  })

  it('gives everyone a built-in one from their id, the same every time', () => {
    for (const id of ['me', 'friend-1', 'abc', 'heroes/gone']) {
      expect(isBuiltInCharacter(defaultCharacter(id))).toBe(true)
      expect(defaultCharacter(id)).toBe(defaultCharacter(id))
    }
    expect(new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(defaultCharacter)).size).toBeGreaterThan(2)
    expect(avatarLook({ id: 'me' }).character).toBe(defaultCharacter('me'))
    expect(avatarLook({ id: 'me', character: 'ninja' }).character).toBe('ninja')
    expect(avatarLook({ id: 'me', character: '../evil' }).character).toBe(defaultCharacter('me'))
  })

  it('keeps a dot look’s character through cleaning, and drops a bad one', () => {
    expect(toDotLook({ color: 'teal', shape: 'circle', character: 'heroes/one' }).character).toBe('heroes/one')
    expect(toDotLook({ color: 'teal', shape: 'circle', character: 'A/B' }).character).toBeUndefined()
    expect(toDotLook({ color: 'teal', shape: 'circle' }, { color: 'red', shape: 'circle', character: 'owl' }).character).toBe('owl')
  })

  it('draws no pixel character any more: nothing in the app loads a sheet or a pack', () => {
    const code = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f)
        if (statSync(p).isDirectory()) return f === 'node_modules' ? [] : code(p)
        return /\.(tsx?|swift|mjs)$/.test(f) && !f.endsWith('.test.ts') ? [p] : []
      })
    const hits = code(join(ROOT, 'src')).filter((f) => /assets\/dots|dot-packs|DotPacks|PixelSheets|PixelDot|PixelCharacter/.test(readFileSync(f, 'utf8')))
    expect(hits.map((f) => f.slice(ROOT.length + 1))).toEqual([])
  })

  it('ships no retired sheets or personal packs', () => {
    expect(existsSync(join(ROOT, 'src/renderer/src/assets/dots'))).toBe(false)
    // No pack folder anywhere a build or a release picks files up from.
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        if (f === 'node_modules' || f.startsWith('.')) return []
        const p = join(d, f)
        // build/hero/pack.json is Helm's built-in hero, the one pack that ships.
        if (!statSync(p).isDirectory()) return f === 'pack.json' && p !== join(ROOT, 'build/hero/pack.json') ? [p] : []
        return f === 'dot-packs' || f === 'DotPacks' ? [p] : walk(p)
      })
    for (const top of ['src', 'build', 'skills', 'scripts']) expect(walk(join(ROOT, top))).toEqual([])
  })
})
