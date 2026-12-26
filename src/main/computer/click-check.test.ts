import { describe, expect, it } from 'vitest'
import { judgeChanges, looksLikeAddress } from './click-check'

/**
 * The four results Helm gave the AI in a real Chrome window, as they were, with the ids in the
 * addresses and the names of the user's class and file replaced.
 * None of those clicks followed a link; each result said "What changed:" and "If this shows the job worked, answer now".
 */
const PLANETS = 'Reading list Planéty Shelf 4 Open until Sunday 23:59'
const CLICK_1 = [
  'Changed:',
  '  e137 text "https://library.example.com/c/Q291cnNlMTIzNDU2/a/VGFzazEyMzQ1Njc4/details"   (was: text "https://library.example.com/a/not-turned-in/all")',
  'New (1):',
  '  e141 text "Planéty"'
].join('\n')
const CLICK_2 = ['Changed:', '  e137 text "https://library.example.com/h"   (was: text "https://library.example.com/c/Q291cnNlMTIzNDU2/a/VGFzazEyMzQ1Njc4/details")', 'Gone (1): e141 text "Planéty"'].join('\n')
const CLICK_3 = [
  'New (1):',
  '  e198 text "https://library.example.com/calendar/this-week/course/all"',
  'Changed:',
  '  e135 tab "Planéty - Library - Memory usage - 238 MB" on selected   (was: tab "Planéty - Library" on selected)',
  'Changed:',
  '  e135 tab "Planéty - Library - Memory usage - 228 MB" on selected   (was: tab "Planéty - Library - Memory usage - 238 MB" on selected)'
].join('\n')
const CLICK_4 = ['Changed:', '  e198 text "https://drive.google.com/file/d/1AbC_dEfGhIjKlMnOpQrStUvWxYz01234/view?usp=clas…"   (was: text "https://library.example.com/calendar/this-week/course/all")'].join('\n')

describe('the user\'s four clicks: each was only a hover', () => {
  it('click 1 (the "Planéty" row by id): the link preview changed and the page showed its tooltip', () => {
    const j = judgeChanges([CLICK_1], { labels: [PLANETS] })
    expect(j.verdict).toBe('hover')
    expect(j.linkPreview).toBe(true)
    expect(j.hoverIds.sort()).toEqual(['e137', 'e141'])
  })
  it('click 2 (x,y, landed on "Home"): the preview moved on and the old tooltip went away', () => {
    const j = judgeChanges([CLICK_2], { labels: ['Home'], known: new Set(['e137', 'e141']) })
    expect(j).toMatchObject({ verdict: 'hover', linkPreview: true })
  })
  it('click 3 (x,y, landed on "Events"): a preview, and the tab name ticking over its memory use', () => {
    expect(judgeChanges([CLICK_3], { labels: ['Events'] })).toMatchObject({ verdict: 'hover', linkPreview: true })
  })
  it('click 4 (the Word attachment by id): the preview alone, cut short with an ellipsis', () => {
    expect(judgeChanges([CLICK_4], { labels: ['Attachment: Microsoft Word: Worksheet.docx'] })).toMatchObject({ verdict: 'hover', linkPreview: true })
  })
})

describe('what the same run showed when things really happened', () => {
  it('typing an address: the page changed (the user\'s third call)', () => {
    const text = [
      'New (3):',
      '    e143 button "AI Mode button, press Enter to ask AI Mode"',
      '  e144 web "Omnibox Popup" focused',
      '    e145 button "Enhance your search with tabs, files, or an AI tool"',
      'Changed:',
      '  e7 image "Search icon"   (was: popup "View site information")',
      '  e8 textfield "Address and search bar" = "https://library.example.com/h/st" focused   (was: textfield "Address and search bar" = "library.example.com/h/st")',
      'Gone (3): e9 button "Translate"; e10 button "Install Library"; e11 button "Bookmark this tab"',
      'Focus: e144 web "Omnibox Popup" focused'
    ].join('\n')
    expect(judgeChanges([text]).verdict).toBe('real')
  })
  it('a followed link: a new window title is a real change even next to a preview line', () => {
    const text = ['Now in Google Chrome · window "Planéty - Library - Google Chrome - Morgan"', 'Changed:', '  e137 text "https://library.example.com/h"   (was: text "https://library.example.com/a")'].join('\n')
    expect(judgeChanges([text])).toMatchObject({ verdict: 'real', linkPreview: false, hoverIds: [] })
  })
  it('a download: new elements that are not hover feedback', () => {
    const text = ['New (5):', '    e217 checkbox "New download available" off', '  e218 group "Recent Download History"', '    e219 button "Worksheet.docx 32.3 KB • Done"'].join('\n')
    expect(judgeChanges([text]).verdict).toBe('real')
  })
})

describe('narrow on purpose: what it does not know is a real change', () => {
  it('nothing at all', () => {
    expect(judgeChanges(['Nothing changed on screen.']).verdict).toBe('none')
    expect(judgeChanges([]).verdict).toBe('none')
  })
  it('a new text that is not part of what was clicked (a "Saved" note) is real', () => {
    expect(judgeChanges(['New (1):\n  e9 text "Saved"'], { labels: ['Save'] }).verdict).toBe('real')
    expect(judgeChanges(['New (1):\n  e9 text "Saved"']).verdict).toBe('real')
  })
  it('a tooltip must repeat the name of what was clicked', () => {
    expect(judgeChanges(['New (1):\n  e9 text "Planéty"'], { labels: [PLANETS] }).verdict).toBe('hover')
    expect(judgeChanges(['New (1):\n  e9 text "Planéty"'], { labels: ['Events'] }).verdict).toBe('real')
  })
  it('the preview bubble saying something else is the browser working ("Waiting for…")', () => {
    expect(judgeChanges(['Changed:\n  e137 text "Waiting for library.example.com…"   (was: text "https://library.example.com/h")'], { known: new Set(['e137']) }).verdict).toBe('real')
  })
  it('the focus moving, a value, a switch: real', () => {
    expect(judgeChanges(['Changed:\n  e5 link "Hash link" focused   (was: link "Hash link")\nFocus: e5 link "Hash link" focused']).verdict).toBe('real')
    expect(judgeChanges(['Changed:\n  e7 checkbox "Wi-Fi" off   (was: checkbox "Wi-Fi" on)']).verdict).toBe('real')
    expect(judgeChanges(['Changed:\n  e8 text "https://a.example/x" selected   (was: text "https://a.example/x")']).verdict).toBe('real')
  })
  it('something unknown going away is real; a cut-off list is real', () => {
    expect(judgeChanges(['Gone (1): e9 text "Draft"']).verdict).toBe('real')
    expect(judgeChanges(['Gone (9): e1 text "https://a.example"; e2 text "https://b.example"; …']).verdict).toBe('real')
    expect(judgeChanges(['New (30):\n  e1 text "https://a.example"\n  … 5 more (read the tree to see all)']).verdict).toBe('real')
  })
  it('a whole tree (the first look at an app) is real', () => {
    expect(judgeChanges(['Notes · window "Notes"\ne1 button "New Note"']).verdict).toBe('real')
  })
  it('tab memory noise alone is not a change of the click', () => {
    expect(judgeChanges(['Changed:\n  e135 tab "Docs - Memory usage - 1.2 GB" on selected   (was: tab "Docs - Memory usage - 980 MB" on selected)'])).toMatchObject({ verdict: 'hover', linkPreview: false })
  })
  it('a second hover makes a new tooltip and drops the first: still only a hover', () => {
    const again = ['New (1):', '  e43 text "Planéty"', 'Gone (1): e42 text "Planéty"'].join('\n')
    expect(judgeChanges(['New (2):\n  e42 text "Planéty"\n  e41 text "https://library.example.com/h"', again], { labels: [PLANETS] })).toMatchObject({ verdict: 'hover', linkPreview: true })
    // ...but not when that first tooltip was never seen as one.
    expect(judgeChanges([again], { labels: [PLANETS] }).verdict).toBe('real')
  })
  it('several segments are judged together', () => {
    expect(judgeChanges([CLICK_1, 'Nothing changed on screen.'], { labels: [PLANETS] }).verdict).toBe('hover')
    expect(judgeChanges([CLICK_1, 'New (1):\n  e300 button "Open"'], { labels: [PLANETS] }).verdict).toBe('real')
  })
})

describe('addresses as a preview bubble shows them', () => {
  it('knows them, cut short or not', () => {
    for (const t of ['https://library.example.com/h', 'http://localhost:3000/', 'https://drive.google.com/file/d/1vB…', 'mailto:someone@example.com', 'file:///Users/x/a.html', 'chrome://settings']) expect(looksLikeAddress(t)).toBe(true)
  })
  it('and plain words are not', () => {
    for (const t of ['Planéty', 'Open https://example.com now', 'https', '', 'Waiting for library.example.com…']) expect(looksLikeAddress(t)).toBe(false)
  })
})
