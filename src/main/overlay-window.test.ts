import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { showOnAllDesktops } from './overlay-window'

const SRC = join(__dirname, '..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : files(p)
    return /\.(ts|tsx|mjs|js)$/.test(n) && !/\.test\./.test(n) ? [p] : []
  })
}

describe('windows on every desktop keep Tinihero in the Dock', () => {
  it('the helper passes skipTransformProcessType (else Electron hides the Dock icon)', () => {
    const calls: unknown[][] = []
    showOnAllDesktops({ setVisibleOnAllWorkspaces: (...a) => void calls.push(a) }, 'darwin')
    expect(calls).toEqual([[true, { visibleOnFullScreen: true, skipTransformProcessType: true }]])
    showOnAllDesktops({ setVisibleOnAllWorkspaces: (...a) => void calls.push(a) }, 'win32')
    expect(calls).toHaveLength(1)
  })

  it('no setVisibleOnAllWorkspaces call in src leaves skipTransformProcessType out', () => {
    const bad: string[] = []
    for (const f of files(SRC)) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/\.setVisibleOnAllWorkspaces\(([^)]*)\)/g)) {
        if (!/skipTransformProcessType:\s*true/.test(m[1]!)) bad.push(`${relative(SRC, f)}: ${m[0]}`)
      }
    }
    expect(bad).toEqual([])
  })
})
