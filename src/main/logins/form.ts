import type { FormIntent } from '@shared/private-command'
import type { Detail } from '@shared/logins'
import type { ReflexBrain } from '../computer/live/provider'
import { restricted } from './store'

export const normal = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
export const code = /\b(?:otp|one time|verification code|authentication code|overovací kód|jednorazový kód|authenticator|2fa|two factor)\b/
// A field for a code on a sign-in page. A card's "security code" never counts.
export const signInCode = new RegExp(code.source + /|\b(?:enter|type) (?:the |your )?(?:\w+ )?code\b|^code$|\b(?:sms|text|login|log in|sign in|confirmation|access|\d digit|six digit|2 step|two step) code\b|\btotp\b|\b(?:zadajte|overovací) kód\b/.source)
const aliases: [RegExp, Detail['kind']][] = [
  [/\b(?:first|given) name\b/, 'First name'], [/\b(?:last name|family name|surname)\b/, 'Last name'],
  [/\b(?:e ?mail)\b/, 'Email'], [/\b(?:phone|mobile|telephone|tel)\b/, 'Phone'],
  [/\b(?:company|organization|organisation|employer)\b/, 'Company'],
  [/\b(?:birthday|date of birth|dob|birth date)\b/, 'Birthday'],
  [/\b(?:zip|postcode|postal code|post code)\b/, 'Postal code'],
  [/\b(?:city|town|locality)\b/, 'City'], [/\b(?:state|province|region)\b/, 'State'],
  [/\bcountry\b/, 'Country'], [/\b(?:address (?:line )?2|suite|apartment)\b/, 'Address line 2'],
  [/\b(?:street|address|address1)\b/, 'Street address'], [/^(?:(?:your|full|legal) )?name$/, 'Full name']
]

export interface Field { id: string; role?: string; disabled?: boolean; words: string[]; value?: string; secure?: boolean }

function match(field: Field, details: Detail[], intent: FormIntent) {
  const names = field.words.map(normal)
  const all = names.join(' ')
  if (field.disabled || field.secure || field.value || restricted(all) || code.test(all) || /\b(?:user ?name|password|heslo|passphrase|passcode|secret|token|key|search)\b/.test(all)) return
  const custom = details.filter(d => d.kind === 'Other' && names.includes(normal(d.label)))
  if (!intent.only && custom.length === 1) return custom[0]
  const kind = aliases.find(([re]) => names.some(s => re.test(s)))?.[1]
  if (!kind) return
  const requested = intent.field && kind.toLowerCase().endsWith(intent.field)
  if (intent.only && !requested) return
  const available = details.filter(d => d.kind === kind)
  if (intent.label && requested) {
    const wanted = normal(intent.label)
    return available.find(d => normal(d.label) === wanted || normal(d.label) === wanted + ' ' + intent.field)
  }
  if (available.length === 1) return available[0]
  return available.find(d => d.label && names.some(s => s.startsWith(normal(d.label) + ' '))) ?? available.find(d => !d.label)
}

// One constrained reply. Only standard field names and opaque indices cross
// this boundary. Never relay page text, values, custom labels or model prose.
export async function plan(fields: Field[], details: Detail[], intent: FormIntent, model: ReflexBrain | undefined, signal: AbortSignal) {
  const entries = fields.map(field => ({ field, detail: match(field, details, intent) }))
  const names = entries.map(e => e.detail?.kind ?? null)
  const hints = entries.map(({ field, detail }) => {
    if (!detail || detail.kind === 'Other') return null
    const re = aliases.find(([, kind]) => kind === detail.kind)?.[0]
    return field.words.map(s => re?.exec(normal(s))?.[0]).find(Boolean) ?? null
  })
  if (model?.think && names.some(Boolean)) {
    const prompt = 'Match these fields to saved detail types. Return only a JSON array of types in field order, null for blanks or unknowns. ' +
      JSON.stringify({ fields: hints, available: [...new Set(names.filter(Boolean))] })
    try {
      const result = JSON.parse(await model.think(prompt, signal))
      if (Array.isArray(result) && result.length === names.length)
        return entries.map((entry, i) => entry.detail?.kind === 'Other' || result[i] === names[i] ? entry : { ...entry, detail: undefined })
    } catch { /* Local matches also work offline. */ }
  }
  return entries
}
