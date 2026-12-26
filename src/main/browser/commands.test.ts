import { describe, expect, it } from 'vitest'
import { BadCommandError, parseCommand } from './commands'
import { parseKey } from './keys'
import { RingBuffer } from './ring-buffer'
import { BadUrlError, normalizeAddress, SEARCH_URL } from './url'

describe('parseCommand', () => {
  it('accepts every valid command shape', () => {
    expect(parseCommand('navigate', { url: 'localhost:3000' })).toEqual({ name: 'navigate', url: 'localhost:3000' })
    expect(parseCommand('snapshot', undefined)).toEqual({ name: 'snapshot' })
    expect(parseCommand('click', { ref: 'e12' })).toEqual({ name: 'click', target: { ref: 'e12' } })
    expect(parseCommand('click', { element: 'Sign in' })).toEqual({ name: 'click', target: { text: 'Sign in' } })
    expect(parseCommand('type', { ref: 'e1', text: 'hi', submit: true })).toEqual({ name: 'type', target: { ref: 'e1' }, text: 'hi', submit: true })
    expect(parseCommand('type', { ref: 'e1', text: '' })).toMatchObject({ text: '', submit: false })
    expect(parseCommand('scroll', { direction: 'down', amount: '300' })).toEqual({ name: 'scroll', direction: 'down', amount: 300 })
    expect(parseCommand('scroll', { ref: 'e4' })).toEqual({ name: 'scroll', target: { ref: 'e4' } })
    expect(parseCommand('wait_for', { text: 'Saved' })).toEqual({ name: 'wait_for', text: 'Saved', timeoutMs: 5000 })
    expect(parseCommand('console', { limit: 5 })).toEqual({ name: 'console', limit: 5 })
    expect(parseCommand('network_errors', {})).toEqual({ name: 'network_errors' })
    expect(parseCommand('screenshot', {})).toEqual({ name: 'screenshot' })
    expect(parseCommand('screenshot', { phone: true })).toEqual({ name: 'screenshot', phone: true })
    expect(parseCommand('screenshot', { phone: 'false' })).toEqual({ name: 'screenshot' })
  })

  const bad: [unknown, unknown, RegExp][] = [
    ['launch_rockets', {}, /Unknown command/],
    [42, {}, /Unknown command/],
    ['navigate', {}, /"url" is required/],
    ['navigate', { url: 5 }, /must be text/],
    ['click', {}, /Say which element/],
    ['click', { ref: 'button-1' }, /looks like "e5"/],
    ['type', { ref: 'e1' }, /"text" is required/],
    ['type', { ref: 'e1', text: 'x', submit: 'yes' }, /true or false/],
    ['scroll', {}, /direction/],
    ['scroll', { direction: 'sideways' }, /must be one of/],
    ['wait_for', {}, /"text" or "selector"/],
    ['wait_for', { text: 'x', timeout_ms: 999999 }, /between/],
    ['console', { limit: 'lots' }, /must be a number/],
    ['screenshot', { phone: 'yes' }, /true or false/],
    ['snapshot', ['not', 'an', 'object'], /must be an object/],
    ['navigate', { url: 'x'.repeat(10_001) }, /too long/]
  ]
  it.each(bad)('rejects %s %j', (name, args, msg) => {
    expect(() => parseCommand(name, args)).toThrow(BadCommandError)
    expect(() => parseCommand(name, args)).toThrow(msg)
  })
})

describe('normalizeAddress', () => {
  it.each([
    ['localhost:3000', 'http://localhost:3000/'],
    ['localhost', 'http://localhost/'],
    ['3000', 'http://localhost:3000/'],
    [':5173', 'http://localhost:5173/'],
    ['127.0.0.1:8080/app?x=1', 'http://127.0.0.1:8080/app?x=1'],
    ['192.168.1.20:3000', 'http://192.168.1.20:3000/'],
    ['example.com', 'https://example.com/'],
    ['example.com:8443/path', 'https://example.com:8443/path'],
    ['https://studio.example/work', 'https://studio.example/work'],
    ['http://localhost:3000', 'http://localhost:3000/'],
    ['file:///tmp/a.html', 'file:///tmp/a.html'],
    ['about:blank', 'about:blank'],
    ['how to center a div', SEARCH_URL + 'how%20to%20center%20a%20div'],
    ['  example.com  ', 'https://example.com/']
  ])('%s -> %s', (input, url) => {
    expect(normalizeAddress(input)).toBe(url)
  })

  it.each(['', 'javascript:alert(1)', 'chrome://settings', 'mailto:a@b.c', '/Users/me/site/index.html'])('refuses %j', (input) => {
    expect(() => normalizeAddress(input)).toThrow(BadUrlError)
  })
})

describe('parseKey', () => {
  it('maps names, arrows and modifiers', () => {
    expect(parseKey('Enter')).toEqual({ keyCode: 'Enter', modifiers: [], char: '\r' })
    expect(parseKey('ArrowDown')).toEqual({ keyCode: 'Down', modifiers: [], char: null })
    expect(parseKey('Meta+A')).toEqual({ keyCode: 'A', modifiers: ['meta'], char: null })
    expect(parseKey('Shift+Tab')).toEqual({ keyCode: 'Tab', modifiers: ['shift'], char: null })
    expect(parseKey('a')).toEqual({ keyCode: 'A', modifiers: [], char: 'a' })
    expect(parseKey('Cmd++')).toEqual({ keyCode: '+', modifiers: ['meta'], char: null })
    expect(parseKey('F5')).toEqual({ keyCode: 'F5', modifiers: [], char: null })
  })
  it('rejects unknown keys', () => {
    expect(parseKey('Hyper+Q')).toBeNull()
    expect(parseKey('LaunchRocket')).toBeNull()
    expect(parseKey('')).toBeNull()
  })
})

describe('RingBuffer', () => {
  it('keeps only the newest items', () => {
    const r = new RingBuffer<number>(3)
    for (let i = 1; i <= 5; i++) r.push(i)
    expect(r.list()).toEqual([3, 4, 5])
    expect(r.list(2)).toEqual([4, 5])
    expect(r.size).toBe(3)
    r.clear()
    expect(r.list()).toEqual([])
  })
})
