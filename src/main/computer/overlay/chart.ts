import type { Chart } from './items'

// The same pure function runs in the sandboxed drawing page and in unit tests.
export function chartLayout(chart: Chart) {
  const values = chart.series.flatMap(s => s.values)
  const n = chart.labels.length
  const bar = chart.style === 'bar'
  let lo = Math.min(...values), hi = Math.max(...values)
  if (bar) { lo = Math.min(0, lo); hi = Math.max(0, hi) }
  if (hi === lo) { hi++; lo-- }
  const span = 390
  const slot = span / n
  const x = (i: number) => 32 + (bar || n === 1 ? (i + .5) * slot : i * span / (n - 1))
  const y = (v: number) => 145 - 112 * ((v - lo) / (hi - lo))
  const every = Math.ceil((n - 1) / 4) || 1
  const ticks = chart.labels.flatMap((label, i) =>
    (i === n - 1 || (i % every === 0 && n - 1 - i >= every * .6)) ? [{ label, x: x(i) }] : [])
  return { ticks, zero: bar ? y(0) : 150, slot, lines: chart.series.map(s => s.values.map((v, i) => ({ x: x(i), y: y(v), v }))) }
}
