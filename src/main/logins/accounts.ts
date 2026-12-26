import { parse } from 'tldts'
import { normal } from './form'
import type { SavedLogin } from './store'

type Row = Pick<SavedLogin, 'label' | 'username'>
const plain = (s: string) => normal(s.normalize('NFD').replace(/\p{M}/gu, ''))
// A label Helm made up itself says nothing to the owner.
const named = (row: Row) => /^(?:Account \d+)?$/.test(row.label) ? '' : row.label
const ending = (username: string) => {
  const host = /@([^@\s]+)$/.exec(username)?.[1]
  return host && (parse(host, { allowPrivateDomains: true }).domainWithoutSuffix ?? host.split('.')[0])
}

/** What to call each account in one short question: its label, else the end of its address, else the address. */
export function titles(rows: Row[]) {
  const ends = rows.map(r => ending(r.username))
  const starts = rows.map(r => r.username.split('@')[0]!)
  return rows.map((row, i) => named(row) || (ends[i] && ends.filter(e => e === ends[i]).length === 1 ? ends[i]!
    : starts.filter(s => s === starts[i]).length === 1 ? starts[i]! : row.username))
}

/** The accounts the user can mean: by label, address, or any part of it ("the school one" is jo@school.example). */
export function meant<T extends Row>(rows: T[], words: string): T[] {
  const said = words.trim().toLowerCase().replace(/[.!?]+$/, '')
  const exact = rows.filter(r => r.username.toLowerCase() === said)
  if (exact.length || /@/.test(said)) return exact
  const hint = plain(said).replace(/^(?:(?:the|my|use|with|yeah|yes|um|uh|please|its|it s) )+/, '').replace(/ (?:one|account|login|email|please)$/, '')
  if (!hint) return []
  const order = /^(?:(first)|(second)|(last))$/.exec(hint)
  const names = titles(rows).map(plain)
  for (const fits of [
    (r: T, i: number) => plain(r.label) === hint || names[i] === hint,
    (r: T) => [...plain(r.label).split(' '), ...plain(r.username).split(' ')].join(' ').split(' ').includes(hint) ||
      hint.split(' ').every(w => (plain(r.label) + ' ' + plain(r.username)).split(' ').includes(w)),
    (_: T, i: number) => !!order && i === (order[1] ? 0 : order[2] ? 1 : rows.length - 1)
  ]) {
    const found = rows.filter(fits)
    if (found.length) return found
  }
  return []
}

/** Whether a page shows exactly this account. "ajo@x.example" does not show "jo@x.example". */
export function shows(text: string, username: string) {
  const all = text.toLowerCase(), one = username.trim().toLowerCase()
  if (!one) return false
  for (let i = all.indexOf(one); i >= 0; i = all.indexOf(one, i + 1)) {
    if (!/[\p{L}\d_.+@-]$/u.test(all.slice(0, i)) && !/^(?:[\p{L}\d_@+-]|\.[\p{L}\d])/u.test(all.slice(i + one.length))) return true
  }
  return false
}

/** The first e-mail address in a text. */
export const address = (text: string) => /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0]
