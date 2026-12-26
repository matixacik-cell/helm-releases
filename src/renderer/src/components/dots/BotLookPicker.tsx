/**
 * The look picker of New Hero and Customize: the 13 heads in rows of 5, 5 and 3,
 * every one drawn in the picked colour, the picked one ringed along its own outline; under them his
 * 12 colours as dots in two rows of six, the picked one ringed with a gap. Only the picked shape moves.
 */
import { BLOB_COLORS, BLOB_COLOR_IDS, BLOB_COLOR_LABEL, BOT_SHAPES, BOT_SHAPE_LABEL, blobColorId, botShapeId, type BlobColorId, type BotShapeId } from '@shared/blob'
import { cx } from '../ui/cx'
import { Blob } from './Blob'

const SHAPE_ROWS = [BOT_SHAPES.slice(0, 5), BOT_SHAPES.slice(5, 10), BOT_SHAPES.slice(10)]
const COLOR_ROWS = [BLOB_COLOR_IDS.slice(0, 6), BLOB_COLOR_IDS.slice(6)]

/** `wide`: five even columns, edge to edge, every row from the left (the welcome); `cell` is then a row's height. */
export function BotShapeGrid({ color, value, onChange, size = 34, cell: cellSize, gap = 14, wide = false }: { color: string; value: string | undefined; onChange: (s: BotShapeId) => void; size?: number; cell?: number; gap?: number; wide?: boolean }) {
  const on = botShapeId(value)
  const cell = cellSize ?? Math.round(size * 1.53)
  return (
    <div role="radiogroup" aria-label="Shape" className={wide ? 'flex w-full flex-col' : 'flex flex-col items-center'} style={{ gap: Math.max(4, gap - 4) }} data-shape-grid>
      {SHAPE_ROWS.map((row, i) => (
        <div key={i} className={wide ? 'grid justify-between' : 'flex'} style={wide ? { gridTemplateColumns: `repeat(5, ${size}px)` } : { gap }}>
          {row.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={s === on}
              aria-label={BOT_SHAPE_LABEL[s]}
              title={BOT_SHAPE_LABEL[s]}
              onClick={() => onChange(s)}
              className="relative grid place-items-center rounded-[14px]"
              style={{ width: wide ? undefined : cell, height: cell }}
              data-shape-option={s}
            >
              <Blob color={color} shape={s} size={size} seed={s} live={s === on} selected={s === on} />
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

/** `wide`: all twelve in one row over the full width (the welcome). */
export function BotColorDots({ value, onChange, size = 30, gap = 14, wide = false }: { value: string; onChange: (c: BlobColorId) => void; size?: number; gap?: number; wide?: boolean }) {
  const on = blobColorId(value)
  return (
    <div role="radiogroup" aria-label="Colour" className={wide ? 'w-full' : 'flex flex-col items-center'} style={{ gap: Math.max(4, gap - 2) }} data-color-grid>
      {(wide ? [BLOB_COLOR_IDS] : COLOR_ROWS).map((row, i) => (
        <div key={i} className={wide ? '-mx-[3px] flex justify-between' : 'flex'} style={{ gap: wide ? 0 : gap }}>
          {row.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === on}
              aria-label={BLOB_COLOR_LABEL[c]}
              title={BLOB_COLOR_LABEL[c]}
              onClick={() => onChange(c)}
              className={cx(
                'rounded-full p-[3px] transition-[box-shadow] duration-150',
                c === on && 'ring-2 ring-fg4'
              )}
              data-color-option={c}
            >
              <span className={cx('block rounded-full', c === 'white' && 'border border-line2')} style={{ width: size, height: size, backgroundColor: BLOB_COLORS[c] }} />
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
