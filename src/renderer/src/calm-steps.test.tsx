// @vitest-environment jsdom
/**
 * The running view (finished steps rolled into one line, the running step with its
 * command), plain-English rows that open to the exact command, and source chips under an answer. Rendered with React in jsdom; no Electron.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CALM_KEEP, ToolGroup, calmSteps } from './components/ToolGroup'
import { SourcesRow } from './components/SourceChip'
import { extractSources } from './lib/sources'
import type { ToolStep } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const step = (i: number, status: ToolStep['status'] = 'ok', extra: Partial<ToolStep> = {}): ToolStep => ({
  id: `s${i}`,
  kind: 'bash',
  title: `Checked GitHub (step ${i})`,
  detail: `curl -s https://api.github.com/repos/a/b/${i} | head -60`,
  status,
  summary: '{',
  ...extra
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  // jsdom: no rAF timing worries; run frames right away.
  window.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const flush = () => act(() => new Promise((r) => setTimeout(r, 20)))

describe('calmSteps', () => {
  it('keeps every running step and the last 2 finished ones', () => {
    const steps = [step(1), step(2), step(3), step(4), step(5, 'running')]
    const r = calmSteps(steps)
    expect(CALM_KEEP).toBe(2)
    expect(r.visible.map((s) => s.id)).toEqual(['s3', 's4', 's5'])
    expect(r.hidden).toBe(2)
    // Two lookups in parallel: both running stay.
    const par = calmSteps([step(1), step(2), step(3), step(4, 'running'), step(5, 'running')])
    expect(par.visible.map((s) => s.id)).toEqual(['s2', 's3', 's4', 's5'])
    expect(calmSteps([step(1, 'running')])).toEqual({ visible: [step(1, 'running')], hidden: 0 })
  })
})

describe('ToolGroup while a turn runs', () => {
  const twelve = () => [...Array.from({ length: 11 }, (_, i) => step(i + 1)), step(12, 'running')]

  it('rolls finished steps into one line, the running step shows its command dim under it', async () => {
    act(() => root.render(<ToolGroup steps={twelve()} isLast chatRunning live chatId="c1" startedAt={Date.now() - 48_000} />))
    await flush()
    const roll = host.querySelector('[data-rollup]') as HTMLElement
    expect(roll.textContent).toBe('Ran 11 commands')
    expect(host.querySelectorAll('[data-step]')).toHaveLength(1)
    expect(host.querySelector('[data-step="running"] [data-step-title]')!.textContent).toContain('Checking GitHub (step 12)')
    expect(host.querySelector('[data-live-command]')!.textContent).toBe('$ curl -s https://api.github.com/repos/a/b/12 | head -60')
    expect(host.textContent).not.toMatch(/Running ·/)
    expect(host.textContent).not.toContain('Details')
    // Clicking the quiet line opens the list.
    act(() => (roll.querySelector('button') as HTMLButtonElement).click())
    await flush()
    expect(host.querySelectorAll('[data-step]')).toHaveLength(12)
  })

  it('a row opens to the exact command (dim monospace) and keeps it in its tooltip', async () => {
    act(() => root.render(<ToolGroup steps={[step(1), step(2, 'running')]} isLast chatRunning live chatId="c1" startedAt={Date.now()} />))
    await flush()
    act(() => (host.querySelector('[data-rollup] button') as HTMLButtonElement).click())
    await flush()
    const row = host.querySelector('[data-step="ok"] button') as HTMLButtonElement
    expect(row.title).toBe('curl -s https://api.github.com/repos/a/b/1 | head -60')
    expect(row.textContent).toBe('Checked GitHub (step 1)')
    act(() => row.click())
    await flush()
    const exact = host.querySelector('[data-step-exact] pre')!
    expect(exact.textContent).toBe('curl -s https://api.github.com/repos/a/b/1 | head -60')
    expect(exact.className).toContain('font-mono')
  })

  it('file steps keep their short result on the row ("42 lines")', async () => {
    act(() => root.render(<ToolGroup steps={[step(1, 'ok', { kind: 'read', title: 'Read Cargo.toml', detail: '/w/Cargo.toml', summary: '42 lines' })]} isLast chatRunning={false} defaultOpen />))
    await flush()
    expect(host.querySelector('[data-step]')!.textContent).toBe('Read Cargo.toml·42 lines')
  })
})

describe('ToolGroup after the turn', () => {
  it('folds to one line; opening shows every step', async () => {
    const steps = Array.from({ length: 12 }, (_, i) => step(i + 1))
    act(() => root.render(<ToolGroup steps={steps} isLast chatRunning={false} startedAt={1000} endedAt={56_000} />))
    await flush()
    expect(host.querySelector('[data-tool-group="done"] > div > button')!.textContent).toBe('Ran 12 tools')
    expect(host.querySelector('[data-open-monitor]')).toBeNull()
    act(() => (host.querySelector('[data-tool-group] > div > button') as HTMLButtonElement).click())
    await flush()
    expect(host.querySelectorAll('[data-step]')).toHaveLength(12)
  })
})

describe('Sources row', () => {
  it('chips with the GitHub mark for github.com, a globe for others until the icon arrives', async () => {
    const md = 'Per the [README](https://github.com/yapfast/yapfast), no Mac build. Site: https://yapfast.com/'
    act(() => root.render(<SourcesRow sources={extractSources(md)} />))
    await flush()
    const chips = [...host.querySelectorAll('[data-source-chip]')]
    expect(chips.map((c) => c.textContent)).toEqual(['README', 'yapfast.com'])
    expect(chips[0]!.querySelector('[data-site-icon]')!.getAttribute('data-site-icon')).toBe('github')
    expect(chips[1]!.querySelector('[data-site-icon]')!.getAttribute('data-site-icon')).toBe('globe')
    expect(host.querySelector('[data-sources]')!.textContent).toMatch(/^Sources/)
  })
})
