// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { Sparkles } from 'lucide-react'
import type { ConnectorInfo } from '@shared/connectors'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { connectorIcons } from './icons'

vi.mock('../../state/controller', () => ({ useController: () => ({ showToast: vi.fn(), dispatch: vi.fn(), state: { projects: [], chats: {} }, ui: {}, setUi: vi.fn() }) }))
vi.mock('../../components/settings/SettingsView', () => ({ useSettings: () => [DEFAULT_SETTINGS, vi.fn()] }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const { ConnectorsMenu } = await import('./ComposerMenu')

describe('the + menu on DeepSeek', () => {
  it('offers the connectors like on Claude (Pi has MCP since the 1.x upgrade)', () => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    act(() => root.render(<ConnectorsMenu chatId={null} dir={undefined} brain="deepseek" onDone={() => undefined} />))
    expect(host.textContent).not.toContain('Claude only')
    expect(host.textContent).toContain('Connectors')
    act(() => root.unmount())
  })
})

describe('connector icons', () => {
  const row = (name: string, brand: ConnectorInfo['brand'] = null): ConnectorInfo => ({ scope: 'user', name, kind: 'local', detail: '', hiddenValues: 0, brand, missingVars: [], check: null })
  it('never repeat among siblings, or match what sits beside them', () => {
    const rows = ['ai sparkle magic', 'wand magic', 'notes', 'tool', 'other tool', 'more'].map((n) => row(n))
    const icons = [...connectorIcons(rows, [Sparkles]).values()]
    expect(new Set(icons).size).toBe(rows.length)
    expect(icons).not.toContain(Sparkles)
  })
  it('leave a branded one to its mark', () => {
    expect(connectorIcons([row('figma', 'figma')]).size).toBe(0)
  })
})
