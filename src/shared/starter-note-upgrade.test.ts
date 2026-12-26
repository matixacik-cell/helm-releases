import { describe, expect, it } from 'vitest'
import noteV1 from './starter-note-v1.md?raw'
import { STARTER_NOTE, currentAppName, renderStarterNote, upgradeStarterNote } from './starter-note'

const v1 = (name?: string, about: string[] = []) =>
  noteV1
    .trim()
    .replaceAll('Tinihero', 'Helm')
    .replaceAll('{about}', about.length ? about.join('\n') : '- They build things with Helm. Ask what they are working on when it matters.')
    .replaceAll("{name}'s", name ? `${name}'s` : "the user's")
    .replaceAll('{name}', name ?? 'the user')

describe('the old default instructions become the lean ones, edited ones stay', () => {
  it('an untouched old default with a name and "about" lines keeps both', () => {
    const up = upgradeStarterNote(v1('Sam', ['- Runs a bakery', '- Builds the shop site']))
    expect(up).toBe(renderStarterNote('Sam', 'Runs a bakery\nBuilds the shop site'))
    expect(up!.length).toBeLessThan(v1('Sam').length * 0.7)
    expect(up).toContain("Never deploy, push, publish, or send emails or messages without Sam's yes.")
    expect(up).toContain('Never print secret keys, tokens or passwords.')
  })

  it('the old default with no name becomes the new default', () => {
    expect(upgradeStarterNote(v1())).toBe(STARTER_NOTE)
    expect(upgradeStarterNote(`${v1()}\r\n`.replace(/\n/g, '\r\n'))).toBe(STARTER_NOTE)
  })

  it('the default from before the new name says Tinihero, with the same name and lines', () => {
    const before = (note: string) => note.replaceAll('Tinihero', 'Helm')
    expect(upgradeStarterNote(before(STARTER_NOTE))).toBe(STARTER_NOTE)
    expect(upgradeStarterNote(before(renderStarterNote('Sam', 'Runs a bakery')))).toBe(renderStarterNote('Sam', 'Runs a bakery'))
    expect(upgradeStarterNote(`${before(STARTER_NOTE)}\n- Always answer in Polish.`)).toBeNull()
  })

  it('anything the user changed is theirs: no upgrade', () => {
    expect(upgradeStarterNote(`${v1('Sam')}\n- Always answer in Polish.`)).toBeNull()
    expect(upgradeStarterNote(v1('Sam').replace('Plain English, short.', 'Plain English.'))).toBeNull()
    expect(upgradeStarterNote('Be brief.')).toBeNull()
  })

  it('the new default is left alone', () => {
    expect(upgradeStarterNote(STARTER_NOTE)).toBeNull()
    expect(upgradeStarterNote(renderStarterNote('Sam', 'Runs a bakery'))).toBeNull()
  })
})

describe('the app name the AI reads', () => {
  it('lines of an old default in edited instructions say Tinihero; the user\'s own lines stay', () => {
    const edited = `${v1('Sam')}\n- My helper apps are Helm Computer and Helm Dictation.\n- I build Helm.`
    const told = currentAppName(edited)
    expect(told).toContain("You are Tinihero, Sam's coding helper on their computer.")
    expect(told.split('\n').filter((l) => /\bHelm\b/.test(l))).toEqual(['- My helper apps are Helm Computer and Helm Dictation.', '- I build Helm.'])
    expect(currentAppName(renderStarterNote('Sam').replaceAll('Tinihero', 'Helm') + '\n- Mine')).toBe(renderStarterNote('Sam') + '\n- Mine')
    expect(currentAppName('Be brief.')).toBe('Be brief.')
  })
})
