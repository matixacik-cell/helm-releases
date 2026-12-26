/** A connector's tile: its brand mark where that is obvious, else one icon no sibling repeats. */
import type { ConnectorBrand, ConnectorInfo } from '@shared/connectors'
import { distinctIcons } from '../../lib/distinct-icons'
import { CONNECTOR_MARKS } from './marks'

type Icon = ReturnType<typeof distinctIcons>[number]

/** Name -> icon for every connector without a brand, unique within the list and against the icons beside it (`reserved`). */
export function connectorIcons(rows: readonly ConnectorInfo[], reserved: readonly Icon[] = []): Map<string, Icon> {
  const plain = rows.filter((c) => !c.brand)
  const icons = distinctIcons(plain.map((c) => c.name), reserved)
  return new Map(plain.map((c, i) => [`${c.scope}:${c.name}`, icons[i] as Icon]))
}

export function ConnectorMark({ brand, size }: { brand: ConnectorBrand; size: number }) {
  // 21st.dev has no public mark to copy: its name is the mark.
  if (brand === '21st') return <span style={{ fontSize: size * 0.72, lineHeight: 1 }} className="font-semibold tracking-[-0.03em]">21</span>
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={CONNECTOR_MARKS[brand]} />
    </svg>
  )
}

export function ConnectorGlyph({ connector, icons, size }: { connector: ConnectorInfo; icons: Map<string, Icon>; size: number }) {
  if (connector.brand) return <ConnectorMark brand={connector.brand} size={size} />
  const Generic = icons.get(`${connector.scope}:${connector.name}`)
  return Generic ? <Generic size={size} strokeWidth={1.5} /> : null
}
