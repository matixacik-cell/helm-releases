const DAY = 86_400_000
const MINUTE = 60_000
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const controls = /^(?:button|row|link|cell|menuitem)$/
const current = /(?:,\s*current|\s*\(current\))$/i
const clock = /(?:\s+(?:at\s+)?)?(\d{1,2}):(\d{2})(?:\s*([ap]m))?$/i

interface Row { id: string; kind: string; label: string }
// "e4 button: Garden" as the front window has it, "e4 button "Garden"" as a read window has it.
export const rowsIn = (text: string, screenText = false) => [...text.matchAll(/^\s*([ep]\d+) (\w+)(?:: | ")([^"\n]*)/gm)]
  .filter(([, id]) => screenText || id!.startsWith('e'))
  .map(([, id, kind, label]) => ({ id: id!, kind: kind!, label: label! }))

interface DatedRow extends Row { subject: string; from: number; until: number; current: boolean }

const localDay = (now: Date) => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())

// Encode local calendar time on a UTC scale so DST cannot change a date comparison.
function dayAt(year: number, month: number, day: number) {
  const from = Date.UTC(year, month, day)
  const check = new Date(from)
  return check.getUTCFullYear() === year && check.getUTCMonth() === month && check.getUTCDate() === day ? from : NaN
}

function namedIndex(list: string[], name: string) {
  const word = name.toLowerCase()
  return list.findIndex(value => value === word || value.slice(0, 3) === word)
}

function labelDay(label: string, today: number) {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})$/u.exec(label)
  if (iso) return { day: dayAt(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])), start: iso.index }
  const relative = /\b([a-z]+)$/i.exec(label)
  if (relative) {
    const word = relative[1]!.toLowerCase()
    if (word === 'today') return { day: today, start: relative.index }
    if (word === 'yesterday') return { day: today - DAY, start: relative.index }
    const weekday = namedIndex(weekdays, word)
    if (weekday !== -1) {
      const dow = new Date(today).getUTCDay()
      return { day: today - (dow + 7 - weekday) % 7 * DAY, start: relative.index }
    }
  }
  const dayFirst = /\b(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/i.exec(label)
  const monthFirst = /\b([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(label)
  const match = dayFirst ?? monthFirst
  if (!match) return
  const month = namedIndex(months, (dayFirst ? match[2] : match[1])!)
  if (month < 0) return
  const day = Number(dayFirst ? match[1] : match[2])
  const year = match[3]
  if (year) return { day: dayAt(Number(year), month, day), start: match.index }
  // When the view omits the year, use the closest occurrence to the current date.
  const thisYear = new Date(today).getUTCFullYear()
  const nearest = [thisYear - 1, thisYear, thisYear + 1].map(y => dayAt(y, month, day)).filter(Number.isFinite)
    .sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0]
  if (nearest !== undefined) return { day: nearest, start: match.index }
}

export function datedRows(rows: Row[], now: Date) {
  const today = localDay(now)
  return rows.flatMap(row => {
    if (!controls.test(row.kind)) return []
    const label = row.label.replace(current, '').trim()
    const time = clock.exec(label)
    const dayLabel = (time ? label.slice(0, time.index) : label).replace(/[, T]+$/, '')
    const date = dayLabel ? labelDay(dayLabel, today) : { day: today, start: 0 }
    if (!date || !Number.isFinite(date.day)) return []
    const hour = Number(time?.[1] ?? 0), minute = Number(time?.[2] ?? 0), period = time?.[3]?.toLowerCase()
    if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return []
    const hours = period ? hour % 12 + (period === 'pm' ? 12 : 0) : hour
    const from = date.day + (hours * 60 + minute) * MINUTE
    const subject = label.slice(0, date.start).replace(/[,·\s]+$/, '')
    return [{ ...row, subject, from, until: from + (time ? MINUTE : DAY), current: current.test(row.label) }]
  })
}

function boundary(value: unknown, rows: DatedRow[], now: Date, edge: 'after' | 'before') {
  if (value === undefined || value === '') return edge === 'before' ? Infinity : -Infinity
  if (typeof value !== 'string') return NaN
  if (value === 'current' || /^e\d+$/.test(value)) {
    const matches = rows.filter(row => value === 'current' ? row.current : row.id === value)
    if (matches.length !== 1) return NaN
    return edge === 'before' ? matches[0]!.from : matches[0]!.until
  }
  if (!/^(?:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?|\d{2}:\d{2}|[a-z]{3,9})$/i.test(value)) return NaN
  const stamp = datedRows([{ id: '', kind: 'row', label: value }], now)[0]
  return stamp ? edge === 'before' ? stamp.from : stamp.until : NaN
}

export function chooseDatedRow(rows: DatedRow[], choice: Record<string, unknown>, now: Date) {
  const { ids, order, after, before, period } = choice
  if (!Array.isArray(ids) || !ids.length || (order !== 'newest' && order !== 'oldest') ||
      (period !== undefined && period !== '' && period !== 'last-week') ||
      ids.some(id => !rows.some(row => row.id === id))) return null
  let lower = boundary(after, rows, now, 'after'), upper = boundary(before, rows, now, 'before')
  if (period === 'last-week') {
    const today = localDay(now)
    const monday = today - (new Date(today).getUTCDay() + 6) % 7 * DAY
    lower = Math.max(lower, monday - 7 * DAY)
    upper = Math.min(upper, monday)
  }
  if (Number.isNaN(lower) || Number.isNaN(upper)) return null
  if (lower >= upper) return
  const comparable = rows.filter(row => ids.includes(row.id) && row.from < upper && row.until > lower)
  const [picked, ...others] = comparable.sort((a, b) => order === 'newest' ? b.from - a.from : a.from - b.from)
  if (!picked || picked.from < lower || picked.until > upper || others.some(row => row.until > picked.from && row.from < picked.until)) return
  return picked
}
