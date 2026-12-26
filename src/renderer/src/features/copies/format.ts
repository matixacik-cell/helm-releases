/** Words for the Copies list. */

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n
  let u = -1
  do {
    v /= 1024
    u++
  } while (v >= 1024 && u < units.length - 1)
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`
}

export function formatAge(at: number, now = Date.now()): string {
  const mins = Math.floor((now - at) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min old`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} hr old`
  const days = Math.floor(hours / 24)
  return days === 1 ? '1 day old' : `${days} days old`
}
