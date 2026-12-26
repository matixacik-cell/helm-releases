import { describe, expect, it } from 'vitest'
import { appKeyterms, SpeechTargets } from './spoken-target'

const apps = new SpeechTargets({
  names: ['Safari', 'Google Chrome', 'Notes', 'TextEdit', 'Discord', 'Spotify', 'My', 'Helm'],
  browser: 'Safari'
})

describe('written computer requests', () => {
  it('reads installed names only, and never opens an app just mentioned or dictated', () => {
    expect(apps.resolve('Open my Spotify app and').open).toBe('o Spotify')
    expect(apps.resolve('Open Chrome').open).toBe('o Google Chrome')
    expect(apps.resolve('OpenTextEdit').open).toBe('o TextEdit')
    for (const text of ['Open my, uh', 'Open Spot', 'Open Tinihero', 'Open Fireworks', 'I mentioned Spotify', 'Please type open Chrome']) {
      expect(apps.resolve(text).open).toBeUndefined()
    }
  })
  it('follows the browser preference, explicit browser and spoken corrections', () => {
    expect(apps.resolve('and look up the weather').app).toBe('Safari')
    expect(apps.resolve('find the latest video of Tom Scott').app).toBe('Safari')
    expect(apps.resolve('search up the weather in Chrome').app).toBe('Google Chrome')
    expect(apps.resolve('Open Notes, no, I meant Discord').app).toBe('Discord')
    expect(apps.resolve('Open Notes and type Chrome').app).toBe('Notes')
    expect(apps.resolve('Open Notes and type Notes').appOnly).toBe(false)
  })
})

it('keeps an app mentioned inside a web query out of the target', () => {
  expect(apps.resolve('Search up how to open Notes').app).toBe('Safari')
  expect(apps.resolve('Look up tips for using Spotify in Chrome').app).toBe('Google Chrome')
  expect(apps.resolve('In Chrome search for how to use Spotify').app).toBe('Google Chrome')
})

it('matches an installed alias for written requests', () => {
  const t = new SpeechTargets({ names: ['Visual Studio Code'] })
  expect(t.resolve('Open VS Code').open).toBe('o Visual Studio Code')
})
it('passes only bounded plain app names to the transcriber', () => {
  const terms = appKeyterms(['Bambu Studio', 'Bambu Studio', 'App Helper', 'bad\nname', '/Users/foo', ...Array.from({ length: 200 }, (_, i) => 'App ' + i)])
  expect(terms.slice(0, 2)).toEqual(['Bambu Studio', 'App 0'])
  expect(terms.length).toBeLessThanOrEqual(100)
  expect(Buffer.byteLength(terms.join(' '))).toBeLessThan(481)
})

it('keeps installed targets and the spoken Chrome alias when other apps fill the vocabulary', () => {
  const names = Array.from({ length: 150 }, (_, i) => 'Application ' + i)
  const terms = appKeyterms([...names, 'Notes', 'Weather', 'Google Chrome', 'TextEdit'])
  expect(terms).toEqual(expect.arrayContaining(['Notes', 'Weather', 'Google Chrome', 'Chrome', 'TextEdit']))
  expect(terms).not.toContain('Spotify')
  expect(Buffer.byteLength(terms.join(' '))).toBeLessThan(481)
})

it('knows when half a sentence already says where something goes', () => {
  const at = (kind: string, app: string, words: string) => apps.placed({ kind, app, value: '' }, words)
  for (const words of ['Write that', 'Put this', 'Make a list of', 'Okay, note that', 'Please note this down', 'Jot down'])
    expect([words, at('blank', 'Notes', words), at('open', 'Notes', words)]).toEqual([words, false, false])
  for (const words of ['Take a note', 'Write this in a new note', 'In my notes', 'Start a document', 'Open Notes and write', 'A note that says'])
    expect([words, at('blank', 'Notes', words), at('open', 'Notes', words)]).toEqual([words, true, true])
  expect(at('blank', 'TextEdit', 'In text edit write')).toBe(true)
  expect(at('tab', 'Safari', 'Open a')).toBe(false)
  expect(at('tab', 'Safari', 'Open a new tab')).toBe(true)
  expect(at('open', 'Spotify', 'Play some')).toBe(true)
})
