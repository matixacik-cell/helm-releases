/**
 * The Dots computer, its own view behind the computer button in the Dots rail (the same as the
 * phone's Chats tab chip): the always-on
 * machine's name, Online and its CPU and memory, then one small live picture per dot's own screen
 * (each dot has its own private desktop there; an asleep one is never woken for a
 * picture), the dot's character and name under each. A click opens the full view (TakeControl.tsx):
 * Watch only first, then Take over (a working dot asks first). The machine has no desktop of its
 * own besides the dots' screens. Not paired: the setup itself (ComputerSetup.tsx), never an empty page.
 */
import { useEffect, useRef, useState } from 'react'
import { Moon, Server } from 'lucide-react'
import { Button } from '../../components/settings/ui'
import { hostLine, type ScreenComputer, type ScreenHost } from '@shared/dot-screen'
import type { DotsThumb } from '@shared/dots-link'
import { Shimmer } from '../../components/ui/Shimmer'
import { useController } from '../../state/controller'
import { HeroComputerSetup } from './ComputerSetup'
import { heroComputerAct, useHeroComputer } from './computer-setup'
import type { Dot } from './data'
import { DotAvatar } from './parts'
import { dotsRemoteApi, useRemoteStatus } from './remote'
import { openDotsView, useDots } from './store'
import { openDotScreen } from './TakeControl'
import { DOT_NAME } from '@shared/edition'

/** Small pictures, by dot: whoever draws one listens here (one IPC listener for the whole grid). */
const thumbListeners = new Map<string, (t: DotsThumb) => void>()

/** The rail's computer button opens this in the main area: a slim title, then the live grid. */
export function DotsComputerView() {
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-dots-computer-view>
      <div className="drag h-[45px] shrink-0" />
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[32px] pb-[32px]">
        <div className="mx-auto w-full max-w-[980px]">
          <h1 className="mb-[16px] text-[20px] font-semibold text-fg">{DOT_NAME.Dots} computer</h1>
          <DotsComputerSection />
        </div>
      </div>
    </div>
  )
}

export function DotsComputerSection() {
  const remote = useRemoteStatus()
  const ctl = useController()
  const s = useDots()
  const api = dotsRemoteApi()
  const setup = useHeroComputer()
  const paired = !!remote && remote.state !== 'off' && remote.state !== 'not-paired'
  const [host, setHost] = useState<ScreenHost | null>(null)
  const [computers, setComputers] = useState<ScreenComputer[] | null>(null)
  const [why, setWhy] = useState<string | null>(null)

  // Who is awake and the machine's numbers change: ask every few seconds while it is shown.
  useEffect(() => {
    if (!paired || !api) return
    let live = true
    let timer: number
    const ask = (): void =>
      void api
        .computers()
        .then((r) => {
          if (!live) return
          setHost(r.host)
          setComputers(r.dots)
          setWhy(null)
        })
        .catch((e: unknown) => live && setWhy(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : `Your ${DOT_NAME.dots} computer did not answer.`))
        .finally(() => { if (live) timer = window.setTimeout(ask, 5_000) })
    ask()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [paired, api])

  // The small pictures: one socket per dot in main, while this is on screen.
  const ids = (computers ?? []).map((c) => c.dot).join(',')
  const awake = (computers ?? []).filter((c) => c.awake).map((c) => c.dot).join(',')
  useEffect(() => {
    if (!api || !ids) return
    const off = api.onThumb((t) => thumbListeners.get(t.dot)?.(t))
    // A dot that woke up: open its picture again (an asleep one got no socket of its own).
    api.thumbsClose()
    void api.thumbsOpen(ids.split(',')).catch(() => undefined)
    return () => {
      off()
      api.thumbsClose()
    }
  }, [api, ids, awake])

  // The setup's last screens (subscriptions, moving in) come after the computer is paired.
  if (!paired || (setup && setup.phase !== 'start')) {
    return (
      <div className="pt-[8px]" data-dots-computer="not-connected">
        <HeroComputerSetup onDone={() => undefined} onSkip={() => openDotsView({ kind: 'home' })} />
        {(!setup || setup.phase === 'start') && <p className="mt-[28px] text-[12.5px] text-fg4">
          Already runs {DOT_NAME.dots} on your Tailscale network?{' '}
          <button type="button" className="text-link hover:underline" onClick={() => ctl.dispatch({ type: 'settings/open', page: 'dots' })} data-dots-computer-pair>Pair it in Settings</button>
        </p>}
      </div>
    )
  }

  const online = remote.state === 'online'
  return (
    <section aria-label={`${DOT_NAME.Dots} computer`} className="mb-[24px]" data-dots-computer="connected">
      <div className="mb-[12px] flex items-center gap-[12px] rounded-[12px] bg-raised px-[16px] py-[12px]">
        <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] bg-tile text-fg2">
          <Server size={16} strokeWidth={1.5} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium text-fg">{remote.name ?? host?.name ?? `${DOT_NAME.Dots} computer`}</div>
          <div className="truncate text-[12.5px] text-fg3 tabular-nums" data-dots-computer-load>
            {why ?? (host ? hostLine(host) : online ? 'Online' : 'Offline')}
          </div>
        </div>
        <span className="rounded-[6px] bg-ink/[0.08] px-[7px] py-[1px] text-[12px] leading-[18px] text-fg2">{online ? 'Online' : 'Offline'}</span>
      </div>
      {setup?.update && (
        <div className="mb-[12px] flex items-center gap-[12px] px-[4px] text-[13px] text-fg2" data-dots-computer-update>
          <span className="min-w-0 flex-1">This Tinihero brings a newer version for that computer. {DOT_NAME.Dots} pause for a few minutes while it installs.</span>
          <Button onClick={() => void heroComputerAct({ do: 'update' })}>Update it</Button>
        </div>
      )}
      {computers && computers.length === 0 && <p className="px-[4px] text-[13px] text-fg3">No {DOT_NAME.dot} has its own computer yet.</p>}
      {computers && computers.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-[14px]" data-dots-screens>
          {computers.map((c) => (
            <Thumb key={c.dot} c={c} dot={s.dots.find((d) => d.id === c.dot)} />
          ))}
        </div>
      )}
    </section>
  )
}

function Thumb({ c, dot }: { c: ScreenComputer; dot: Dot | undefined }) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [shown, setShown] = useState(false)
  const [asleep, setAsleep] = useState(!c.awake)

  useEffect(() => {
    let drawing = false
    let next: Uint8Array | null = null
    const draw = async (jpeg: Uint8Array): Promise<void> => {
      drawing = true
      try {
        const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }))
        const el = canvas.current
        if (el) {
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
    thumbListeners.set(c.dot, (t) => {
      if ('jpeg' in t) {
        if (drawing) next = t.jpeg
        else void draw(t.jpeg)
      } else if ('asleep' in t) setAsleep(true)
    })
    return () => {
      thumbListeners.delete(c.dot)
    }
  }, [c.dot])

  const name = dot?.name ?? DOT_NAME.Dot
  const status = c.asks || dot?.status === 'waiting' ? 'Needs you' : c.taken ? 'You’re in control' : dot?.status === 'working' ? 'Working' : asleep ? 'Asleep' : 'Idle'
  return (
    <button
      type="button"
      onClick={() => openDotScreen({ dot: c.dot, control: false })}
      className="group flex flex-col gap-[8px] rounded-[14px] p-[6px] text-left"
      aria-label={`${name}, ${status}`}
      data-dots-screen={c.dot}
    >
      <span className="relative block aspect-[16/10] w-full overflow-hidden rounded-[8px] bg-shade">
        <canvas ref={canvas} className={shown ? 'h-full w-full object-cover' : 'invisible'} />
        {!shown && (
          <span className="absolute inset-0 grid place-items-center text-[12px] text-fg3">
            {asleep ? (
              <span className="flex items-center gap-[6px]">
                <Moon size={13} strokeWidth={1.6} />
                Asleep · click to wake
              </span>
            ) : (
              <Shimmer text="Opening…" />
            )}
          </span>
        )}
      </span>
      <span className="flex items-center gap-[8px] px-[2px]">
        {dot && <DotAvatar dot={dot} size={22} live={false} />}
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-fg">{name}</span>
          <span className={status === 'Needs you' ? 'block text-[12px] text-amber' : 'block text-[12px] text-fg3'}>{status}</span>
        </span>
      </span>
    </button>
  )
}
