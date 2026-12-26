/**
 * Pick a character's colour and shape (the Your character dialog): one tile per colour and
 * one per head shape, each the same Hero, the picked one ringed. The colour tiles draw the
 * picked shape and the shape tiles the picked colour, so both rows always show what Save gives.
 */
import { BLOB_COLOR_IDS, BLOB_COLOR_LABEL, BOT_SHAPES, BOT_SHAPE_LABEL, blobColorId, botShapeId, type BlobColorId, type BotShapeId } from '@shared/blob'
import { cx } from '../ui/cx'
import { Blob } from './Blob'

const tileClass = (on: boolean) =>
  cx('grid aspect-square w-full place-items-center rounded-[14px] bg-ink/[0.06]', on && 'ring-2 ring-link')

export function ColorGrid({ value, onChange, shape, tile = 72 }: { value: string; onChange: (c: BlobColorId) => void; shape?: string; tile?: number }) {
  const on = blobColorId(value)
  return (
    <div role="radiogroup" aria-label="Colour" className="grid grid-cols-6 gap-[8px]" data-color-grid>
      {BLOB_COLOR_IDS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={c === on}
          aria-label={BLOB_COLOR_LABEL[c]}
          title={BLOB_COLOR_LABEL[c]}
          onClick={() => onChange(c)}
          className={tileClass(c === on)}
          style={{ maxWidth: tile }}
          data-color-option={c}
        >
          <Blob color={c} shape={shape} size={Math.round(tile * 0.56)} seed={c} live={c === on} />
        </button>
      ))}
    </div>
  )
}

/** The 13 heads in the same tiles, seven to a row (the last row centred), in the picked colour. */
export function ShapeTiles({ value, onChange, color }: { value: string | undefined; onChange: (s: BotShapeId) => void; color: string }) {
  const on = botShapeId(value)
  return (
    <div role="radiogroup" aria-label="Shape" className="flex flex-wrap justify-center gap-[8px]" data-shape-grid>
      {BOT_SHAPES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === on}
          aria-label={BOT_SHAPE_LABEL[s]}
          title={BOT_SHAPE_LABEL[s]}
          onClick={() => onChange(s)}
          className={cx(tileClass(s === on), 'shrink-0')}
          style={{ width: 'calc((100% - 48px) / 7)' }}
          data-shape-option={s}
        >
          <Blob color={color} shape={s} size={30} seed={s} live={s === on} />
        </button>
      ))}
    </div>
  )
}
