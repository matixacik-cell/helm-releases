/**
 * A dot's computer, live, inside its "needs you" message: the small
 * picture the Dots computer page streams (one low-fps thumbnail socket in main, `thumbsOpen`), drawn
 * on a canvas while the message is on screen. Pressing it takes control (the full screen, TakeControl).
 */
import { useEffect, useRef, useState } from 'react'
import { Moon } from 'lucide-react'
import { cx } from '../../components/ui/cx'
import { Shimmer } from '../../components/ui/Shimmer'
import { dotsRemoteApi } from './remote'

export function LiveScreen({ dot, label, onOpen }: { dot: string; label: string; onOpen: () => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [shown, setShown] = useState(false)
  const [asleep, setAsleep] = useState(false)
  const api = dotsRemoteApi()
  useEffect(() => {
    if (!api) return
    let drawing = false
    let next: Uint8Array | null = null
    let live = true
    const draw = async (jpeg: Uint8Array): Promise<void> => {
      drawing = true
      try {
        const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }))
        const el = canvas.current
        if (el && live) {
          if (el.width !== bmp.width || el.height !== bmp.height) {
            el.width = bmp.width
            el.height = bmp.height
          }
          el.getContext('2d')?.drawImage(bmp, 0, 0)
          setShown(true)
          setAsleep(false)
        }
        bmp.close()
      } catch {
        // a broken picture: the next one comes
      }
      drawing = false
      if (next) {
        const n = next
        next = null
        void draw(n)
      }
    }
    const off = api.onThumb((t) => {
      if (t.dot !== dot) return
      if ('jpeg' in t) {
        // Behind? Only the newest picture matters.
        if (drawing) next = t.jpeg
        else void draw(t.jpeg)
      } else if ('asleep' in t) setAsleep(true)
    })
    void api.thumbsOpen([dot]).catch(() => undefined)
    return () => {
      live = false
      off()
      api.thumbsClose()
    }
  }, [api, dot])
  if (!api) return null
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Take control of ${label}`}
      className="dot-live-screen group relative block aspect-[16/10] w-full overflow-hidden rounded-[9px] bg-shade text-left"
      data-dot-live-screen={dot}
    >
      <canvas ref={canvas} className={cx('h-full w-full object-cover', !shown && 'invisible')} />
      {!shown && (
        <span className="absolute inset-0 grid place-items-center text-[12px] text-fg3">
          {asleep ? <span className="flex items-center gap-[6px]"><Moon size={13} strokeWidth={1.6} />Asleep</span> : <Shimmer text="Opening its screen…" />}
        </span>
      )}
      {shown && <span className="dot-live-badge absolute top-[8px] left-[8px] rounded-[6px] px-[7px] py-[1px] text-[11.5px] leading-[18px] font-medium" data-dot-live-badge>Live</span>}
    </button>
  )
}
