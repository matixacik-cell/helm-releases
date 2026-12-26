import { describe, expect, it } from 'vitest'
import { STARTER_NOTE, renderStarterNote } from './starter-note'
import {
  INSTRUCTIONS_MARKER,
  instructionsReply,
  joinInstructions,
  lineDiff,
  parseInstructionsReply,
  splitInstructions,
  validateInstructionsProposal
} from './instructions'

/** A whole instructions file, as the app reads it. */
const HIS = "You are Tinihero, Morgan's coding helper on their Mac.\n\nAbout Morgan\n- Runs a small bakery. New to code.\n- Usual stack: Next.js, React and Postgres.\n\nHow to talk\n- Short sentences. Explain a technical word the first time.\n- Say why, not only what.\n\nHow to work\n- Before a big or hard-to-undo change, make a git save (commit).\n- Say what changed and where to look.\n\nSafety\n- Never print secret keys.\n- Never publish without a yes.\n- The GitHub account is acme-dev only.\n\nDesign (any website or UI work)\n- Check pages at desktop and phone width before saying done.\n\nHelpers\n- You can start helper chats that work in parallel with you.\n- Give each one task that stands on its own, wait for the reports, then answer Morgan with the combined result."

describe('instructions: split into groups and join back', () => {
  it('a current file round-trips byte for byte when nothing is edited', () => {
    const s = splitInstructions(HIS)
    expect(joinInstructions(HIS, s)).toBe(HIS)
    expect(joinInstructions(HIS, {})).toBe(HIS)
    expect(s.about).toBe('- Runs a small bakery. New to code.\n- Usual stack: Next.js, React and Postgres.')
    expect(s.talk.split('\n')[0]).toBe('- Short sentences. Explain a technical word the first time.')
    expect(s.work).toContain('make a git save')
    expect(s.safety).toContain('acme-dev')
    // The opening line, Design and Helpers stay together in Anything else.
    expect(s.other.startsWith("You are Tinihero, Morgan's coding helper on their Mac.")).toBe(true)
    expect(s.other).toContain('Design (any website or UI work)')
    expect(s.other).toContain('Helpers\n- You can start helper chats')
  })

  it("Tinihero's default (and a rendered one) round-trip too", () => {
    for (const t of [STARTER_NOTE, renderStarterNote('Sam', 'Runs a bakery\nUses Squarespace')]) {
      expect(joinInstructions(t, splitInstructions(t))).toBe(t)
      expect(splitInstructions(t).about).toMatch(/^- /)
    }
  })

  it('an edited card changes only its own text; the headings and order stay; same words for the brains', () => {
    const out = joinInstructions(HIS, { about: '- Runs two bakeries.\n- Stack: Next.js and Supabase.' })
    expect(out).toContain('About Morgan\n- Runs two bakeries.\n- Stack: Next.js and Supabase.\n\nHow to talk\n')
    expect(out.startsWith("You are Tinihero, Morgan's coding helper on their Mac.\n\nAbout Morgan")).toBe(true)
    expect(out.endsWith('then answer Morgan with the combined result.')).toBe(true)
    // Everything else is the same text as before.
    expect(out.replace(/About Morgan\n[\s\S]*?\n\nHow to talk/, '')).toBe(HIS.replace(/About Morgan\n[\s\S]*?\n\nHow to talk/, ''))
    expect(splitInstructions(out).about).toBe('- Runs two bakeries.\n- Stack: Next.js and Supabase.')
  })

  it('a missing group gets a plain heading; an emptied one drops its section', () => {
    const t = 'You are Tinihero.\n\nAbout me\n- I sell cakes.'
    const added = joinInstructions(t, { safety: '- Never deploy without asking.' })
    expect(added).toBe('You are Tinihero.\n\nAbout me\n- I sell cakes.\n\nSafety\n- Never deploy without asking.')
    expect(joinInstructions(added, { about: '' })).toBe('You are Tinihero.\n\nSafety\n- Never deploy without asking.')
  })

  it('markdown headings work too, and a file with no headings is all Anything else', () => {
    const md = '# About me\nI build sites.\n\n# How to talk\nShort answers.'
    expect(splitInstructions(md)).toMatchObject({ about: 'I build sites.', talk: 'Short answers.' })
    expect(joinInstructions(md, splitInstructions(md))).toBe(md)
    expect(splitInstructions('Be brief. Use plain English.')).toMatchObject({ about: '', other: 'Be brief. Use plain English.' })
  })
})

describe('instructions card diff', () => {
  it('marks added and removed lines, keeps the rest', () => {
    expect(lineDiff('- a\n- b\n- c', '- a\n- B\n- c\n- d')).toEqual([
      { op: 'same', text: '- a' },
      { op: 'del', text: '- b' },
      { op: 'add', text: '- B' },
      { op: 'same', text: '- c' },
      { op: 'add', text: '- d' }
    ])
    expect(lineDiff('', '- new')).toEqual([{ op: 'add', text: '- new' }])
  })
})

describe('propose_instructions arguments', () => {
  it('accepts any of the five sections as text', () => {
    expect(validateInstructionsProposal({ sections: { about: ' - I run a bakery. ', safety: '- Ask before deploying.' } })).toEqual({ sections: { about: '- I run a bakery.', safety: '- Ask before deploying.' } })
  })
  it('refuses what the AI can fix, with a message it can act on', () => {
    expect(() => validateInstructionsProposal({})).toThrow(/sections/)
    expect(() => validateInstructionsProposal({ sections: { mood: 'x' } })).toThrow(/Unknown section "mood"/)
    expect(() => validateInstructionsProposal({ sections: { about: 5 } })).toThrow(/must be text/)
    expect(() => validateInstructionsProposal({ sections: { about: '  ' } })).toThrow(/at least one/)
    expect(() => validateInstructionsProposal({ sections: { other: 'word '.repeat(700) } })).toThrow(/under about 400 words/)
  })
  it('the reply carries the proposal back on its marker line', () => {
    const p = { sections: { about: '- I run a bakery.' } }
    const reply = instructionsReply(p)
    expect(reply.split('\n').at(-1)!.startsWith(INSTRUCTIONS_MARKER)).toBe(true)
    expect(reply).toMatch(/Nothing is saved yet/)
    expect(parseInstructionsReply(reply)).toEqual(p)
    expect(parseInstructionsReply('no marker')).toBeUndefined()
  })
})
