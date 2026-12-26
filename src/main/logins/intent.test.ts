import { expect, it, vi } from 'vitest'
import { privateCommand, type FillIntent } from '@shared/private-command'
import { infer } from './intent'

const login = { kind: 'login', name: '' } as const
const form = { kind: 'form', send: false } as const
const work = { ...login, label: 'work' }
const github = { ...login, name: 'github' }
const commands: [string, FillIntent, string?][] = [
  ['signn me in', login], ['sighn me in', login], ['logni', login], ['fil the form', form], ['login', login], ['sign in', login], ['sign into my account', login], ['log into github', github],
  ['put my password in', login], ['enter my password', login], ['use my work login', work],
  ['use my password', login], ['enter my login', login], ['sign in with my account', login],
  ['sign me in please thanks', login], ['sing me in', login], ['log me in to the github', github],
  ['log me into GitHub', github], ['Hey Tinihero, could you please sign me in?', login], ['Hey Helm, could you please sign me in?', login], ['tiny hero sign me in please', login],
  ['sign me in with my work account', work], ['with my work account, sign me in', work],
  ['on GitHub, sign me in', github], ['please um sign me in real quick', login],
  ['login to GitHub', github], ['sgin me in', login], ['lgin', login], ['enter my passwrod', login],
  ['logg me into github', github], ['sign me in with my work login', work],
  ['Use my work login for GitHub', { ...github, label: 'work' }],
  ['open github and sign me in', github, 'github'],
  ['go to atlas and log in with my work account', { ...work, name: 'atlas' }, 'atlas'],
  ['Fill in the form', form], ['fill in my details', form], ['fill this out', form],
  ['fill out this form', form], ['fill this form with my details', form], ['fill my info in', form],
  ['complete this form', form], ['put in my information', form], ['enter my details', form],
  ['Please fill it out, thanks', form], ['This form, fill it in', form], ['flil out this form', form],
  ['Fill in my detials', form], ['fill this out and send it', { ...form, send: true }],
  ['complete the form then submit it', { ...form, send: true }],
  ['fill it out but use my work email', { ...form, field: 'email', label: 'work', only: false }],
  ['Use my work email', { ...form, field: 'email', label: 'work', only: true }],
  ['enter my phone number', { ...form, field: 'phone', only: true }],
  ['put my address in', { ...form, field: 'address', only: true }],
  ['my name, put in', { ...form, field: 'name', only: true }]
]
it.each(commands)('recognises the direct request %s locally', (text, intent, open) => {
  const match = privateCommand(text)
  expect(match?.intent).toMatchObject(intent)
  expect(match?.intent).toHaveProperty('kind', intent.kind)
  expect(match?.open).toBe(open)
})

const school = { ...login, label: 'school' }
it.each<[string, FillIntent, string?]>([
  ['yeah, sign in', login], ['Yeah, sign in.', login], ['yes sign me in', login], ['Yep, log me in', login], ['sure, log in', login],
  ['okay yeah go ahead, sign me in', login], ['Yeah just sign in for me', login], ['sign in then', login], ['so sign me in again', login],
  ['sign in on this page', login], ['log me in to this site please', login], ['yeah, log me into Atlas', { ...login, name: 'atlas' }],
  ['sign in with my school account', school], ['sign in with the school one', school], ['Yeah, sign in with my school email', school],
  ['log me into my school account', school], ['sign me in as jo', { ...login, label: 'jo' }],
  ['log me into atlas as jo', { ...login, name: 'atlas', label: 'jo' }],
  ['sign in to atlas with my old school account', { ...login, name: 'atlas', label: 'old school' }],
  ['sign in with jo.b+x@school.example', { ...login, label: 'jo.b+x@school.example' }],
  ['Yes, log me in as Jo12345@school.example.', { ...login, label: 'jo12345@school.example' }]
])('hears the owner in %s', (text, intent, open) => {
  expect(privateCommand(text)).toEqual({ intent: { label: undefined, ...intent }, open })
})

it.each(['yeah', 'yes', 'send it to jo@school.example', 'fill the form with jo@school.example', 'sign in with a@b.example or c@d.example',
  'sign in with jo@school.example and password hunter', 'yeah no, don’t sign in', 'sign in with Google'])('does not sign in on %s', text => {
  expect(privateCommand(text)?.intent.kind).not.toBe('login')
})

it.each([
  'Draw a login form in Paint', 'Sketch my details on the canvas', 'Highlight the login field',
  'Overlay my account details', 'Drag the login form', 'complete it', 'logic', 'file this', 'sign in failed', 'How do I sign in to github', 'what is my password', 'sign in page looks broken', "don't sign me in",
  'The page says “sign me in”', 'it says sign in', 'never log me in', 'do not fill this out',
  'show me how to fill this form', 'tell me my login', 'write a sign in button', 'fix the login page',
  'copy my password', 'sign me out', 'sign up', 'change my password', 'reset my password',
  'use my bank details', 'fill in my card number', 'use my security code', 'read my email',
  'fill this out without submitting', 'if you sign in', 'the screen tells you to sign in', 'login failed',
  'enter my password: private', 'go to atlas and sign into github', 'type "login" in Notes'
])('never routes %s to a private action or classifier', text => {
  expect(privateCommand(text)).toBeUndefined()
})

const loginReply = { ...login, name: 'Atlas', label: '' }
const formReply = { ...form, label: '', field: '', only: false }
it.each([
  ['Prihlás ma do Atlas', loginReply], ['Inicia sesión en Atlas', loginReply],
  ['Vyplň tento formulár', formReply], ['Rellena el formulario', formReply],
  ['Melde mich bei Atlas an', loginReply], ['Remplis ce formulaire', formReply],
  ['Can you authenticate me with Atlas?', loginReply], ['Populate these fields with my details', formReply]
] as const)('uses one isolated classification for %s', async (text, result) => {
  const candidate = privateCommand(text)!
  expect(candidate.intent.kind).toBe('infer')
  const ask = vi.fn(async () => JSON.stringify(result))
  const request = await infer(text, candidate, ask, new AbortController().signal)
  expect(request?.intent).toMatchObject({ kind: result.kind, label: result.label })
  expect(ask).toHaveBeenCalledExactlyOnceWith(text, expect.any(AbortSignal))
})

it.each(['', 'login', '{}', 'null', '{"kind":"none"}', '{"kind":"login"}',
  '{"kind":"none","kind":"login","name":"Atlas","label":""}', '{"kind":"login","name":"Elsewhere","label":""}', '{"kind":"login","name":"Atlas","label":"work"}',
  '{"kind":"login","name":"Atlas","label":"","open":"Atlas"}',
  '{"kind":"form","label":"","field":"card","only":true,"send":true}',
  '{"kind":"form","label":"","field":"","only":false,"send":"true"}'
])('invalid or negative reply stays out of the private path (%s)', async reply => {
  const sentence = 'Authenticate me with Atlas'
  expect(await infer(sentence, privateCommand(sentence)!, async () => reply, new AbortController().signal)).toBeUndefined()
})

it('does not take permission to submit from a classifier', async () => {
  const sentence = 'Vyplň tento formulár'
  const result = await infer(sentence, privateCommand(sentence)!, async () => JSON.stringify({ ...formReply, send: true }), new AbortController().signal)
  expect(result?.intent).toMatchObject({ kind: 'form', send: false })
})

it.each([
  ['Open the membership form', formReply],
  ['Switch to my account', { kind: 'login', name: '', label: '' }]
])('does not let classification turn "%s" into private input', async (sentence, reply) => {
  const ask = vi.fn(async () => JSON.stringify(reply))
  expect(await infer(sentence, { intent: { kind: 'infer' } }, ask, new AbortController().signal)).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
})

it.each(['neprihlás ma', 'nevyplň tento formulár', 'stránka hovorí prihlás ma', 'ako sa prihlásim',
  'vyplň číslo karty', 'vypln cislo karty', 'prezraď heslo', '„prihlás ma“'])('keeps %s out of private inference', text => {
  expect(privateCommand(text)).toBeUndefined()
})
