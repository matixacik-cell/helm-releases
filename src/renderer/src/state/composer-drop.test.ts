import { describe, expect, it, vi } from 'vitest'
import { dropIntoComposer, registerComposerDrop } from './composer-drop'

const file = new File(['x'], 'a.txt')

describe('files dropped on a pane', () => {
  it('go to that pane only', () => {
    const left = vi.fn()
    const right = vi.fn()
    const offL = registerComposerDrop('l', left)
    const offR = registerComposerDrop('r', right)
    expect(dropIntoComposer('r', [file])).toBe(true)
    expect(right).toHaveBeenCalledWith([file])
    expect(left).not.toHaveBeenCalled()
    offL()
    offR()
  })

  it('have nowhere to go without a composer', () => {
    expect(dropIntoComposer('nobody', [file])).toBe(false)
  })

  it('a composer replaced in its pane is not unregistered by the old one', () => {
    const old = vi.fn()
    const next = vi.fn()
    const offOld = registerComposerDrop('p', old)
    const offNext = registerComposerDrop('p', next)
    offOld()
    expect(dropIntoComposer('p', [file])).toBe(true)
    expect(next).toHaveBeenCalled()
    offNext()
  })
})
