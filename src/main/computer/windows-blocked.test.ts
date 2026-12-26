import { describe, expect, it } from 'vitest'
import { toolGuideNote } from '@shared/tool-guide'
import { aiReason, MSG_MISSING, MSG_WIN_BLOCKED, MSG_WIN_CHECKING, MSG_WIN_MISSING, MSG_WINDOWS, windowsToolsReason } from './service'

describe('Windows: helm-tools.exe blocked, missing or still being checked', () => {
  it('each state has its own plain reason for Settings (never the Mac helper app text)', () => {
    expect(windowsToolsReason('failed')).toBe(MSG_WIN_BLOCKED)
    expect(windowsToolsReason('missing')).toBe(MSG_WIN_MISSING)
    expect(windowsToolsReason('checking')).toBe(MSG_WIN_CHECKING)
    expect(windowsToolsReason('none')).toBe(MSG_WIN_CHECKING)
    expect(MSG_WIN_BLOCKED).toBe("Windows blocked Tinihero's helper (tinihero-tools.exe). Allow it in Windows Security, then press Try again.")
    for (const m of [MSG_WIN_BLOCKED, MSG_WIN_MISSING, MSG_WIN_CHECKING]) expect(m).not.toMatch(/(Helm|Tinihero) Computer|Mac/)
  })

  it('the AI is told what the user can do, not only "not available"', () => {
    const note = toolGuideNote({ brain: 'pi', edit: true, shell: true, web: false, browser: false, computer: false, computerOff: aiReason(MSG_WIN_BLOCKED) })
    const line = note.split('\n').find((l) => l.startsWith('- Computer use'))!
    expect(line).toMatch(/off, Windows blocked Tinihero's helper \(tinihero-tools\.exe\)/)
    expect(line).toMatch(/Windows Security/)
    expect(line).toMatch(/Try again in Tinihero's Settings > Computer use/)
    expect(line).toMatch(/send the message again/)
    expect(aiReason(MSG_WIN_CHECKING)).toMatch(/send the message again in a minute/)
    expect(aiReason(MSG_WIN_MISSING)).toMatch(/restore it in Windows Security/)
  })

  it('other reasons keep the short line', () => {
    expect(aiReason(MSG_WINDOWS)).toBe('not available on this computer')
    expect(aiReason(MSG_MISSING)).toBe('not available on this computer')
  })
})
