import { describe, expect, it } from 'vitest'
import { HIDDEN, KEPT_OUT, givesSecret, handsOver, hidesBefore, isPrivateLine, namesSecret, talkAround } from './private-line'

const said = (line: string, before: string[], reply?: string, rest: { field?: boolean; call?: boolean } = {}) =>
  isPrivateLine(line, { talk: talkAround(before, reply), call: true, asked: reply?.trim().endsWith('?'), ...rest })

describe('private: no model, never aloud, masked', () => {
  it.each([
    // The talk came before it.
    ['sunflower', ['I just sent you my password, sign in with it']],
    ['Marigold!', ['I’ll type my password for you now.']],
    ['it’s sunflower', ['Here is my password.']],
    ['correct horse battery staple', ['I’m going to give you my passphrase']],
    ['482913', ['I just sent you the code']],
    ['482 913', ['I’ll send you the verification code']],
    ['4821', ['Let me give you my PIN']],
    ['slniečko', ['Poslal som ti heslo']],
    // A filler between them changes nothing, and neither does a second try.
    ['sunflower', ['I just sent you my password', 'Wait a second.']],
    ['sunflower', ['I just sent you my password', 'Sign in with it.']],
    ['marigold', [HIDDEN]]
  ])('%s after %j', (line, before) => expect(said(line, before)).toBe(true))

  it.each([
    ['marigold', 'What is the password?'],
    ['771204', 'What’s the verification code?'],
    ['marigold', KEPT_OUT + 'Enter the code.']
  ])('%s as the answer to "%s"', (line, reply) => expect(said(line, ['Sign me in to Atlas'], reply)).toBe(true))

  it.each([['sunflower'], ['it is marigold'], ['tr0ub4dor'], ['551 208']])('%s with a password field in front', line =>
    expect(said(line, ['Open Atlas'], undefined, { field: true })).toBe(true))

  it.each([['sunflower22'], ['Tr0ub4dor&3'], ['x9Kp2mQ7'], ['marigold-1984']])('%s looks like a credential on its own', line =>
    expect(said(line, ['What’s the weather?'])).toBe(true))

  it.each([['My password is sunflower'], ['the passcode: 4821'], ['My PIN is 4821'], ['the verification code is 482913'],
    ['sign in with sunflower22, that’s my password'], ['moje heslo je slniečko'], ['api_key = abc']])('%s names it', line =>
    expect(said(line, [])).toBe(true))
})

describe('normal: goes on as always', () => {
  it.each([
    ['open spark7'], ['gate B12'], ['B12'], ['What is the RTX4090 good for?'], ['find the MX250 headphones'], ['1080p'], ['report2.pdf'],
    ['eva@example.com'], ['example.com'], ['250km'], ['10:30'], ['19.12.2026'], ['thanks'], ['Spotify'], ['Blue Lagoon'], ['v2.14.0'],
    ['What is a good password manager?'], ['How do I change my password?'], ['My password is not working'], ['Send Eva the wifi password'],
    ['I sent Tom my password yesterday, is that bad?'], ['Drop a pin on the map'], ['Generate a strong password for me'], ['the token is expired']
  ])('%s with nothing around it', line => expect(said(line, ['What’s the weather?'])).toBe(false))

  it.each([['okay'], ['I’m in'], ['done, thanks'], ['never mind'], ['open Spotify'], ['Can you scroll down?'], ['what now'], ['play some jazz'],
    ['why not?'], ['it worked'], ['sign in with it'], ['eva@example.com']])('%s after a password was sent', line =>
    expect(said(line, ['I just sent you my password'])).toBe(false))

  it.each([['scroll down'], ['go back'], ['click continue'], ['what does this page want?'], ['eva@example.com'], ['yes']])(
    '%s with a password field in front', line => expect(said(line, ['Open Atlas'], undefined, { field: true })).toBe(false))

  it('a short name once the user said the user is in, or moved on', () => {
    expect(said('Spotify', ['I just sent you my password', 'I’m in'])).toBe(false)
    expect(said('Blue Lagoon', [HIDDEN, 'Open Spotify for me'])).toBe(false)
  })
  it('a product code she asked for', () => {
    expect(said('RTX4090', ['Find a graphics card'], 'Which model?')).toBe(false)
    expect(said('BX-4471', ['Look up this part'], 'What’s the product code?')).toBe(false)
    expect(said('Bitwarden', ['What is a good password manager?'], 'Bitwarden or 1Password are good password managers.')).toBe(false)
  })
  it('a one word answer outside a call', () =>
    expect(isPrivateLine('sunflower22', { talk: undefined, call: false })).toBe(false))
  it('"the code" in a programming chat only makes numbers private', () => {
    expect(said('refactored', ['I just sent you the code'])).toBe(false)
    expect(said('looks fine', ['I just sent you the code'])).toBe(false)
  })
})

describe('the line before', () => {
  it.each([['sunflower', 'That’s my password, sign in with it'], ['sunflower', 'I just sent you my password'], ['482913', 'I just texted you the code']])(
    '%s is hidden by "%s"', (line, now) => expect(hidesBefore(line, now)).toBe(true))
  it.each([['Open Atlas for me', 'I just sent you my password'], ['thanks', 'I just sent you my password'],
    ['sunflower', 'I’ll send you my password in a second'], ['sunflower', 'What is a password manager?']])(
    '%s is not hidden by "%s"', (line, now) => expect(hidesBefore(line, now)).toBe(false))
})

describe('handing over a password is answered in code', () => {
  it.each([['I just sent you my password, sign in with it.'], ['Okay, I typed my password for you.'], ['Here’s my password.'], ['I’ll give you my password now'],
    ['I sent you the password, please log me in.'], ['Use the password I just sent you.']])('%s', line => expect(handsOver(line)).toBe(true))
  it.each([['I just sent you my password, now open Spotify and play some jazz'], ['I sent Eva my password'], ['Log in with my password'],
    ['Sign in with my saved login'], ['What is my password?'], ['I just sent you the code'], ['Sign me in']])('not %s', line => expect(handsOver(line)).toBe(false))
})

it('a wrong, missing or forgotten password is not one', () => {
  for (const line of ['my password is wrong', 'the password is too short', 'my PIN is blocked', 'the password is in my notes']) expect(namesSecret(line)).toBe(false)
  expect(givesSecret('I gave you my password')).toBe('word')
})
