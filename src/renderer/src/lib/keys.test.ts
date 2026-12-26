import { afterEach, describe, expect, it } from 'vitest'
import { keyCaps, modHeld, modKey, shortcut } from './keys'
import { setPlatform } from './platform'

describe('shortcut labels', () => {
  afterEach(() => setPlatform('darwin'))
  it('Mac keeps the symbols', () => {
    setPlatform('darwin')
    expect(shortcut('⌘,')).toBe('⌘,')
    expect(modKey()).toBe('⌘')
    expect(keyCaps(['⌘', 'N'])).toEqual(['⌘', 'N'])
    expect(modHeld({ metaKey: true, ctrlKey: false })).toBe(true)
  })
  it('Windows spells them out', () => {
    setPlatform('win32')
    expect(shortcut('⌘,')).toBe('Ctrl+,')
    expect(shortcut('⌘N')).toBe('Ctrl+N')
    expect(shortcut('⌘Enter steers it in now')).toBe('Ctrl+Enter steers it in now')
    expect(shortcut('Or paste a screenshot (⌘V) or drop files')).toBe('Or paste a screenshot (Ctrl+V) or drop files')
    expect(shortcut('⇧Tab turns plan mode off')).toBe('Shift+Tab turns plan mode off')
    expect(shortcut('⌘⇧N')).toBe('Ctrl+Shift+N')
    expect(keyCaps(['⌘', ','])).toEqual(['Ctrl', ','])
    expect(modHeld({ metaKey: true, ctrlKey: false })).toBe(false)
    expect(modHeld({ metaKey: false, ctrlKey: true })).toBe(true)
  })
})
