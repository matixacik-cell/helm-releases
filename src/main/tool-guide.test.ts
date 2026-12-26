import { describe, expect, it } from 'vitest'
import { LISTEN_NOTE, toolGuideNote, type ToolGuideInput } from '../shared/tool-guide'
import { BROWSER_NOTE_CLAUDE, BROWSER_NOTE_PI, WEB_NOTE_CLAUDE, WEB_NOTE_PI } from './browser/engine-glue'
import { SITES_NOTE_CLAUDE, SITES_NOTE_PI } from './sites/engine-glue'
import { TOOL } from './computer/bin/lib.mjs'
import { COMPUTER_NOTE_PI_MAC } from './computer/engine-glue'

const base: ToolGuideInput = { brain: 'claude', shell: true, edit: true, web: true, browser: true, computer: true }

describe('toolGuideNote', () => {
  it('starts with the listen rule on both brains', () => {
    for (const brain of ['claude', 'pi'] as const) {
      const note = toolGuideNote({ ...base, brain })
      expect(note.startsWith(LISTEN_NOTE)).toBe(true)
      expect(note).toContain('method the user names')
      expect(note).toContain('Never substitute without asking')
    }
  })

  it('names each tool on, with what it is for and not for', () => {
    const c = toolGuideNote(base)
    expect(c).toContain('Built-in browser (mcp__helm-browser__*): websites')
    expect(c).toContain('Not desktop apps')
    expect(c).toContain('Computer use (mcp__helm-computer__computer): desktop apps')
    expect(c).toContain('"Open Roblox / Notes / Discord" = that app (open_app), not its website')
    const p = toolGuideNote({ ...base, brain: 'pi' })
    expect(p).toContain('Built-in browser (helm-browser)')
    expect(p).toContain('Computer use (helm-computer)')
    expect(p).toContain('helm-web')
  })

  it('offers overlay look to the chat model when Mac computer use is on', () => {
    for (const brain of ['claude', 'pi', 'codex'] as const) {
      const flags = { ...base, brain, piComputerTool: true, overlays: true }
      const guide = toolGuideNote(flags)
      expect(guide).toContain('{"action":"overlay","overlay":{"op":"look"}}')
      expect(guide).toContain('Never inspect or control apps via shell, AppleScript or cliclick.')
      expect(guide).toContain('For requested screen annotations')
      expect(guide).toContain(brain === 'pi' ? 'Batch with act, across apps too. Draw only in a paint app or page (jspaint.app in the user\'s browser: type it in the address bar). One act with app opens it and draws, without area' : 'Batch with act. Draw')
      // Where one can draw; how (SVG paths) is in the tool's own text.
      expect(guide).toContain('Draw only in a paint app or page')
      if (process.platform !== 'win32') expect(JSON.stringify(TOOL)).toContain('strokes:[SVG paths')
      expect(toolGuideNote({ ...flags, computer: false })).not.toContain('overlay')
      expect(toolGuideNote({ ...flags, overlays: false })).not.toContain('overlay')
    }
    expect(toolGuideNote({ ...base, brain: 'pi', overlays: true })).toContain('helm-computer overlay')
  })

  it('says why computer use is off instead of leaving it out', () => {
    const note = toolGuideNote({ ...base, computer: false, computerOff: 'switched off: the user turns it on in Settings > Computer use, then starts a new chat' })
    expect(note).toContain('Computer use (desktop apps, the screen): off, switched off')
    expect(note).toContain('never use the browser instead')
    expect(note).not.toContain('mcp__helm-computer__computer')
  })

  it('lists only what this chat has', () => {
    const lean = toolGuideNote(base)
    for (const w of ['Sites', 'Knowledge', 'Automations', 'Skills', 'Connectors']) expect(lean).not.toContain(`- ${w}`)
    const full = toolGuideNote({ ...base, sites: true, knowledge: true, automation: true, skills: true, connectors: true })
    for (const w of ['Sites', 'Knowledge', 'Automations', 'Skills', 'Connectors']) expect(full).toContain(`- ${w}`)
    expect(toolGuideNote({ ...base, shell: false, edit: false })).toContain('Files: read only')
    const noShell = toolGuideNote({ ...base, brain: 'pi', shell: false, shellOff: 'Git for Windows is missing (see below)', piTools: true })
    expect(noShell).toContain('Terminal: off, Git for Windows is missing')
    expect(noShell).toContain('mcp__helm_computer__computer')
  })

  it('a Pi chat with connectors: only their tools are searched for, never the ones named here', () => {
    const line = (brain: 'pi' | 'claude') => toolGuideNote({ ...base, brain, connectors: true }).split('\n').find((l) => l.startsWith('- Connectors'))!
    expect(line('pi')).toContain('loaded with tool_search')
    expect(line('pi')).toContain('Every tool named above is already loaded')
    expect(line('claude')).not.toContain('tool_search')
    // Its paint page opens in the user's browser, which the computer tool drives; the others keep their words.
    const paint = (extra: object) => /\([^()]*jspaint\.app[^()]*\)/.exec(toolGuideNote({ ...base, computer: true, ...extra }))![0]
    expect(paint({ brain: 'pi', piComputerTool: true })).toContain("in the user's browser")
    for (const other of [{ brain: 'claude' }, { brain: 'codex' }, { brain: 'pi', piComputerTool: true, chrome: true }]) expect(paint(other)).toBe('(browser: jspaint.app; opening it gives the canvas ID)')
  })

  it('stays lean', () => {
    const full = toolGuideNote({ ...base, sites: true, knowledge: true, automation: true, skills: true, connectors: true })
    expect(full.length).toBeLessThan(2100)
  })
})

describe('no Tinihero note ranks a tool over what the user names', () => {
  const notes = { WEB_NOTE_CLAUDE, WEB_NOTE_PI, BROWSER_NOTE_CLAUDE, BROWSER_NOTE_PI, SITES_NOTE_CLAUDE, SITES_NOTE_PI, COMPUTER_NOTE_PI_MAC }
  it.each(Object.entries(notes))('%s', (_name, text) => {
    expect(text).not.toMatch(/\bprefer\b/i)
    expect(text).not.toMatch(/use the browser panel only/i)
    expect(text).not.toMatch(/always use the (built-in )?browser/i)
  })
  it('web notes say they are defaults for when the user did not say how', () => {
    expect(WEB_NOTE_CLAUDE).toContain('When the user did not say how')
    expect(WEB_NOTE_PI).toContain('When the user did not say how')
  })
})
