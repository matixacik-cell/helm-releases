import type { Detail, VaultView } from '@shared/logins'
import { localFakeBackend } from '../lib/backend'
import type { Scenario } from './index'
import type { AppState } from '../state/store'
import type { TimelineItem } from '../types'

export const LOGIN_SCENARIOS = ['logins-empty', 'logins-six', 'logins-add', 'logins-import', 'logins-off', 'logins-unreadable', 'my-details', 'logins-chat']

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function buildLogins(name: string, sidebar: (selected?: string) => Promise<AppState>): Promise<Scenario | null> {
  if (!LOGIN_SCENARIOS.includes(name)) return null
  const backend = localFakeBackend()
  if (name === 'logins-chat') {
    const base = await sidebar('c_dark')
    const timeline: TimelineItem[] = []
    function turn(id: string, text: string, title: string, line: string) {
      timeline.push({ kind: 'user', id, text },
        { kind: 'tools', id: id + 't', steps: [{ id: id + 's', kind: 'computer', title, status: 'ok', tool: 'computer' }] },
        { kind: 'text', id: id + 'r', text: line, done: true })
    }
    turn('1', 'Sign me in with my work account.', 'Sign in', 'Signed in to atlas.example as jo…')
    turn('2', 'Fill this form with my details.', 'Fill form', 'Filled 10 fields. I didn’t send it.')
    base.chats.c_dark = { ...base.chats.c_dark!, title: 'Sign in to Atlas', timeline }
    return { backend, initialState: base, run: async () => {
      await wait(250)
      document.querySelectorAll<HTMLButtonElement>('[data-steps-toggle], [data-computer-group] > button').forEach(button => button.click())
      await wait(350)
    } }
  }
  const details: [Detail['kind'], string, string][] = [
    ['Full name', '', 'Jo Ellis'], ['Email', 'Personal', 'jo@ellis.example'], ['Email', 'Work', 'jo@studio.example'],
    ['Phone', 'Mobile', '+1 202 555 0142'], ['Street address', '', '18 Lantern Lane'], ['City', '', 'Brookfield'],
    ['Postal code', '', '01506'], ['Company', '', 'Lantern Studio'], ['Birthday', '', '16 April 1992'], ['Other', 'Job title', 'Designer']
  ]
  const vault: VaultView = {
    storage: name === 'logins-off' ? 'off' : name === 'logins-unreadable' ? 'unreadable' : undefined,
    logins: /empty|off|unreadable/.test(name) ? [] : ['atlas.example', 'atlas.example', 'bookcase.example', 'com.example.Canvas', 'orbit.example', 'rail.example']
      .map((place, i) => ({ place, kind: i === 3 ? 'app' : 'site', id: String(i), label: ['Work', 'Personal', '', 'Work', '', ''][i]!,
        username: i === 0 || i === 3 ? 'jo@studio.example' : 'jo@ellis.example' })),
    details: details.map(([kind, label, value], i) => ({ id: String(i), kind, label, value })),
    imported: name === 'logins-import' ? { added: 4, existing: 2, skipped: 0 } : undefined
  }
  return { backend, flags: { vault }, initialState: { ...await sidebar(), settingsPage: name === 'my-details' ? name : 'logins' },
    run: async () => {
      await wait(200)
      if (name === 'logins-add') {
        document.querySelector<HTMLButtonElement>('[data-settings-head] button:last-child')?.click()
        await wait(400)
      }
    } }
}
