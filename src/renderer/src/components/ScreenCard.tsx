/**
 * The latest screenshot computer use took, in the task monitor's Screen. The picture comes
 * from main by id (the renderer may not load files); its box is sized from the shot's own
 * width/height before it arrives, so nothing jumps, and it fades in. In a chat a picture is
 * not a card: it opens from the step that took it (lib/step-pictures.ts).
 */
import { useEffect, useState } from 'react'
import { MousePointer2 } from 'lucide-react'
import type { ComputerShot } from '@shared/computer'
import { cx } from './ui/cx'

const cache = new Map<string, Promise<string | null>>()

export function shotImage(id: string): Promise<string | null> {
  let p = cache.get(id)
  if (!p) {
    const api = typeof window !== 'undefined' ? window.helm?.computer : undefined
    p = api ? api.shotImage(id).catch(() => null) : Promise.resolve(null)
    cache.set(id, p)
  }
  return p
}

/** A picture that is already in the app (the dots preview's fake computer): drawn without asking main. */
export function primeShotImage(id: string, src: string): void {
  if (!cache.has(id)) cache.set(id, Promise.resolve(src))
}

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function ScreenCard({ shot }: { shot: ComputerShot }) {
  const [src, setSrc] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [natural, setNatural] = useState<{ id: string; width: number; height: number }>()
  useEffect(() => {
    let alive = true
    void shotImage(shot.id).then((s) => alive && setSrc(s))
    return () => {
      alive = false
    }
  }, [shot.id])
  const size = natural?.id === shot.id ? natural : shot
  const ratio = size.width > 0 && size.height > 0 ? size.width + ' / ' + size.height : '16 / 10'
  return (
    <div data-screen-card={shot.id} role="img" aria-label={`Screenshot of ${shot.app}`} className="w-full overflow-hidden rounded-[10px] border border-line2 bg-raised">
      <div className="relative w-full bg-tile" style={{ aspectRatio: ratio }}>
        {src && (
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={({ currentTarget: image }) => {
              setNatural({ id: shot.id, width: image.naturalWidth, height: image.naturalHeight })
              setShown(true)
            }}
            className={cx('absolute inset-0 h-full w-full object-cover transition-opacity duration-150', shown ? 'opacity-100' : 'opacity-0')}
          />
        )}
      </div>
      <div className="flex h-[28px] items-center gap-[6px] border-t border-line2 px-[9px] text-[12px] text-fg3">
        <MousePointer2 size={12} strokeWidth={1.6} className="shrink-0" />
        <span className="truncate text-fg2">{shot.app}</span>
        <span className="ml-auto shrink-0 tabular-nums text-fg4">{time(shot.at)}</span>
      </div>
    </div>
  )
}
