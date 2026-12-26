// @vitest-environment jsdom
/**
 * Over a chat, a workspace, the top rows and the rail the pointer is a hand, as in
 * the design; a chat pressed to be dragged shows the closed hand. Read from the real stylesheet
 * (it lives beside design-rules.test.ts because a renderer test cannot read a file).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../renderer/src/workspace.css'), 'utf8')

interface El { matches(selector: string): boolean }
interface Doc { documentElement: { setAttribute(name: string, value: string): void }; body: { innerHTML: string }; querySelector(selector: string): El | null }
const doc = (globalThis as unknown as { document: Doc }).document

/** Every rule of the stylesheet that sets a cursor, as [selector, value]. */
function cursorRules(): [string, string][] {
  const rules: [string, string][] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const cursor = /(?:^|;)\s*cursor:\s*([^;]+)/.exec(m[2]!)
    if (cursor) rules.push([m[1]!.trim(), cursor[1]!.trim()])
  }
  return rules
}

/** The cursor the stylesheet gives an element at rest: the last matching rule (they are written in rising weight). */
function cursorOf(selector: string): string | null {
  const el = doc.querySelector(selector)
  if (!el) throw new Error(`no ${selector}`)
  let found: string | null = null
  for (const [rule, value] of cursorRules()) {
    try { if (el.matches(rule)) found = value } catch { /* a selector this DOM cannot read */ }
  }
  return found
}

beforeAll(() => {
  doc.documentElement.setAttribute('data-workspace-look', '')
  doc.body.innerHTML = `
    <nav data-workspace-rail><button class="workspace-rail-item" data-rail-item="skills"></button><button class="workspace-rail-item" disabled data-rail-item="soon"></button></nav>
    <div data-code-sidebar>
      <div data-sidebar-actions><button class="sidebar-action sidebar-hover-row" data-code-new></button></div>
      <section data-workspace><div class="sidebar-hover-row"><button data-section-toggle></button><button id="ws-more"></button></div></section>
      <div class="dots-row sidebar-hover-row" data-chat-row="a" data-reorder><button id="row-open"></button><span data-row-more></span></div>
      <div class="dots-row sidebar-hover-row" data-chat-row="b"><button></button></div>
      <p id="plain"></p>
    </div>`
})

describe('pointer shapes in the workspace look', () => {
  it('finds the stylesheet\'s cursor rules', () => {
    expect(cursorRules().length).toBeGreaterThan(3)
  })

  it('is a hand on chats, workspaces, the top rows and the rail', () => {
    for (const sel of ['[data-chat-row="a"]', '#row-open', '[data-chat-row="b"]', '[data-code-new]', 'section[data-workspace] > div', '[data-section-toggle]', '#ws-more', '[data-rail-item="skills"]']) {
      expect(cursorOf(sel), sel).toBe('pointer')
    }
  })

  it('stays the arrow on plain text and on a rail area that is not there yet', () => {
    expect(cursorOf('#plain')).toBeNull()
    expect(cursorOf('[data-rail-item="soon"]')).toBeNull()
  })

  it('is the closed hand while a chat of Recent tasks is pressed, never on its three dots', () => {
    const pressed = cursorRules().filter(([, value]) => value === 'grabbing').map(([selector]) => selector)
    expect(pressed.length).toBe(1)
    const parts = pressed[0]!.split(/,\s*\n?/)
    // Only rows that take part in the reorder, and not while the press is on the row's own menu button.
    for (const part of parts) {
      expect(part).toContain('.dots-row[data-reorder]:active')
      expect(part).toContain(':not(:has([data-row-more]:active))')
    }
  })
})
