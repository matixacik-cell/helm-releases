import { useId, useState } from 'react'
import type { Chart } from './spec'

const COLORS = ['var(--reply-chart-blue)', 'var(--reply-chart-violet)', 'var(--reply-chart-orange)', 'var(--reply-chart-pink)', 'var(--reply-chart-amber)', 'var(--reply-chart-grey)']
const WIDTH = 610
const HEIGHT = 260
const margins = { top: 16, left: 62, bottom: 42, right: 16 }
const graphW = WIDTH - margins.left - margins.right
const graphH = HEIGHT - margins.top - margins.bottom
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 })
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 })
const color = (index: number) => COLORS[index % COLORS.length]
const labelFor = (label: string) => label.length > 14 ? label.slice(0, 13) + '…' : label

export function ReplyChart({ chart }: { chart: Chart }) {
  const [picked, setPicked] = useState<number | null>(null)
  const id = useId()
  const labels = chart.labels
  const pie = chart.type === 'pie'
  const title = picked === null ? '' : labels[picked]
  const values = picked === null ? '' : chart.series.map((series) => pie
    ? number.format(series.values[picked]!)
    : `${series.name} ${number.format(series.values[picked]!)}`).join(' · ')
  return (
    <div className="reply-chart">
      {pie
        ? <Pie chart={chart} picked={picked} pick={setPicked} id={id} />
        : <Plot chart={chart} picked={picked} pick={setPicked} id={id} />}
      <div className="reply-chart-legend">
        {(pie ? labels : chart.series.map((entry) => entry.name)).map((label, index) => (
          <span key={index}><i style={{ background: color(index) }} />{label}</span>
        ))}
      </div>
      <output className="reply-chart-value" aria-live="polite">
        {title && <strong>{title}</strong>} {values}
      </output>
    </div>
  )
}

interface PlotProps {
  chart: Chart
  picked: number | null
  pick: (index: number | null) => void
  id: string
}

function Plot({ chart, picked, pick, id }: PlotProps) {
  const { labels, series, type } = chart
  const values = series.flatMap((entry) => entry.values)
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  const range = max - min || 1
  const band = graphW / labels.length
  const x = (index: number) => margins.left + band * (index + 0.5)
  const y = (value: number) => margins.top + graphH * (1 - (value - min) / range)
  const bars = type === 'bar'
  const barW = Math.min(28, band * 0.76 / series.length)
  const labelStep = Math.ceil(labels.length / 7)
  const points = (values: number[]) => values.map((value, index) => `${x(index)},${y(value)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-labelledby={id} role="group" onPointerLeave={() => pick(null)}>
      <title id={id}>{chart.title}</title>
      {Array.from({ length: 5 }, (_, i) => {
        const value = min + range * i / 4
        const at = y(value)
        return (
          <g key={i}>
            <line x1={margins.left} x2={WIDTH - margins.right} y1={at} y2={at} className="reply-chart-guide" />
            <text x={margins.left - 10} y={at} textAnchor="end" dominantBaseline="middle">{compact.format(value)}</text>
          </g>
        )
      })}
      {picked !== null && <line x1={x(picked)} x2={x(picked)} y1={margins.top} y2={margins.top + graphH} className="reply-chart-active" />}
      {series.map((entry, seriesIndex) => (
        <g key={seriesIndex} style={{ color: color(seriesIndex) }}>
          {bars ? entry.values.map((value, i) => (
            <rect
              key={i} x={x(i) + barW * (seriesIndex - series.length / 2)} y={Math.min(y(0), y(value))}
              width={Math.max(1, barW - 1)} height={Math.max(1, Math.abs(y(0) - y(value)))} fill="currentColor"
              opacity={picked === null || picked === i ? 1 : 0.55}
            />
          )) : (
            <>
              {type === 'area' && <polygon points={`${x(0)},${y(0)} ${points(entry.values)} ${x(labels.length - 1)},${y(0)}`} fill="currentColor" opacity={0.19} />}
              <polyline points={points(entry.values)} fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinejoin="round" strokeLinecap="round" />
              {labels.length === 1 && <circle cx={x(0)} cy={y(entry.values[0]!)} r={3.5} fill="currentColor" />}
              {picked !== null && <circle cx={x(picked)} cy={y(entry.values[picked]!)} r={4.5} fill="currentColor" className="reply-chart-dot" />}
            </>
          )}
        </g>
      ))}
      {labels.map((label, index) => (
        <g key={index}>
          {index % labelStep === 0 && <text x={x(index)} y={HEIGHT - 19} textAnchor="middle">{labelFor(label)}</text>}
          <rect
            x={x(index) - band / 2} y={margins.top} width={band} height={graphH} className="reply-chart-hit"
            tabIndex={0} role="img" aria-label={`${label}: ${series.map((entry) => `${entry.name} ${number.format(entry.values[index]!)}`).join(', ')}`}
            onPointerEnter={() => pick(index)} onFocus={() => pick(index)} onBlur={() => pick(null)}
          />
        </g>
      ))}
    </svg>
  )
}

function Pie({ chart, picked, pick, id }: PlotProps) {
  const values = chart.series[0]!.values
  const sum = values.reduce((total, value) => total + value, 0)
  const circumference = 2 * Math.PI * 76
  let offset = 0
  return (
    <svg viewBox="0 0 310 210" className="reply-pie" role="group" aria-labelledby={id} onPointerLeave={() => pick(null)}>
      <title id={id}>{chart.title}</title>
      {values.map((value, index) => {
        if (!value) return null
        const share = value / sum * circumference
        const start = -offset
        offset += share
        return (
          <circle
            key={index} cx={155} cy={105} r={76} fill="none" stroke={color(index)} strokeWidth={34}
            strokeDasharray={`${share} ${circumference - share}`} strokeDashoffset={start} transform="rotate(-90 155 105)"
            opacity={picked === null || picked === index ? 1 : 0.55} tabIndex={0} role="img"
            aria-label={`${chart.labels[index]}: ${number.format(value)}`} onPointerEnter={() => pick(index)}
            onFocus={() => pick(index)} onBlur={() => pick(null)}
          />
        )
      })}
      <text x={155} y={105} textAnchor="middle" dominantBaseline="middle" className="reply-chart-total">{number.format(picked === null ? sum : values[picked]!)}</text>
    </svg>
  )
}
