import { describe, expect, it } from 'vitest'
import { helperCommand } from './helper'
import { classify, isSystemSettings, pageAsTextBox } from './safety'
import { pageOf } from './page-ready'

const base = { packaged: true, resourcesPath: 'R', appPath: 'A', nodeRunner: 'N', helmTools: 'C:/h/helm-tools.exe', platform: 'win32' as const }

describe('computer use on Windows', () => {
  it('is on, and HELM_COMPUTER_WINDOWS=0 switches it off', () => {
    expect(helperCommand({ ...base, env: {} })?.args).toEqual(['computer'])
    expect(helperCommand({ ...base, env: { HELM_COMPUTER_WINDOWS: '0' } })).toBeNull()
  })
  it('then runs helm-tools, with what Windows needs to start a program', () => {
    const c = helperCommand({ ...base, env: { HELM_COMPUTER_WINDOWS: '1', SystemRoot: 'C:/Windows', PATH: 'x' } })!
    expect(c.command).toBe('C:/h/helm-tools.exe')
    expect(c.args).toEqual(['computer'])
    expect(c.env.SystemRoot).toBe('C:/Windows')
  })
  it('without the binary there is no helper', () => {
    expect(helperCommand({ ...base, helmTools: undefined, env: { HELM_COMPUTER_WINDOWS: '1' } })).toBeNull()
  })
  it('the test knob still wins', () => {
    expect(helperCommand({ ...base, env: { HELM_COMPUTER_HELPER: 'fake.exe' } })?.command).toBe('fake.exe')
  })
})

describe('the safety rules know Windows apps', () => {
  const app = (bundleId: string, name: string) => ({ bundleId, name })
  it('Settings and Control Panel count as system settings', () => {
    expect(isSystemSettings(app('systemsettings', 'Settings'))).toBe(true)
    expect(isSystemSettings(app('control', 'Control Panel'))).toBe(true)
    expect(isSystemSettings(app('applicationframehost', 'Settings'))).toBe(true)
    expect(isSystemSettings(app('applicationframehost', 'Calculator'))).toBe(false)
  })
  it('a web page with the keyboard is still asked about like the text box Windows called it before', () => {
    const page = { role: 'AXWebArea', label: 'Team chat' }
    expect(pageAsTextBox(page, 'win32')).toEqual({ ...page, role: 'AXTextArea' })
    expect(pageAsTextBox(page, 'darwin')).toBe(page)
    const field = { role: 'AXTextField', label: 'Search' }
    expect(pageAsTextBox(field, 'win32')).toBe(field)
  })
  it('a page as the Windows helper writes it is found as the page', () => {
    const tree = ['Microsoft Edge · window "Garden plan - Edge"', '  e2 textfield "Address and search bar" = "127.0.0.1/plants"', '  e3 web "Garden plan" url "http://127.0.0.1/plants"', '    e4 text "Water the beans"'].join('\n')
    expect(pageOf(tree)?.lines).toContain('Water the beans')
    expect(pageOf(tree.replace(/e3 web/, 'e3 textarea'))).toBeNull()
  })
  it('Ctrl+Enter in Outlook or a browser is a send', () => {
    for (const a of [app('outlook', 'Outlook'), app('chrome', 'Google Chrome')]) expect(classify({ do: 'key', keys: 'ctrl+enter' }, { app: a })?.category).toBe('send')
  })
  it('the Delete key in File Explorer is a delete', () => {
    expect(classify({ do: 'key', keys: 'delete' }, { app: app('explorer', 'Windows Explorer') })?.category).toBe('delete')
    expect(classify({ do: 'key', keys: 'delete' }, { app: app('notepad', 'Notepad') })).toBeNull()
  })
})
