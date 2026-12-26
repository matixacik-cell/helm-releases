import { parse } from 'tldts'

// Letters that pass for others at a glance.
const flat = (s: string) => s.toLowerCase().replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1i|]/g, 'l').replace(/5/g, 's').replace(/-/g, '')

function near(a: string, b: string) {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}

/** A saved site this one resembles without being it. The entry box warns before anything is typed. */
export function resembles(host: string, saved: string[]) {
  const here = parse(host, { allowPrivateDomains: true })
  for (const place of saved) {
    const known = parse(place, { allowPrivateDomains: true })
    const name = known.domainWithoutSuffix, domain = here.domain
    if (!name || !domain || known.domain === domain) continue
    const other = here.domainWithoutSuffix ?? ''
    if (near(flat(other), flat(name)) || (name.length > 3 && host.split(/[.-]/).some(part => flat(part) === flat(name)))) return place
  }
}
