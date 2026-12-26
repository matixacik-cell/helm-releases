/**
 * Settings > Dynamic Island (src/shared/island.ts): its own page so the switch is
 * easy to find. A still preview of the pill (the island's real component, scaled
 * down, in the state it would show right now), the big switch, then the options
 * (dimmed while it is off). Every change applies at once.
 */
import { useMemo } from 'react'
import { PanelTop } from 'lucide-react'
import { INITIAL_MACHINE, islandGeometry, islandStep, type IslandSettings, type IslandSize, type IslandView } from '@shared/island'
import { useController } from '../../state/controller'
import { islandSnapshot } from '../../features/island/snapshot'
import { Island, type IslandApi } from '../../island/Island'
import '../../island/shape.css'

import { isWin } from '../../lib/platform'
import { cx } from '../ui/cx'
import { useSettings } from './SettingsView'
import { Group, Page, Row, Segmented, Switch } from './ui'

const SIZE_OPTIONS: { id: IslandSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Large' }
]

/** The preview draws at this share of its real size. */
const SCALE = 0.85
/** A MacBook-like screen for the preview (the notch as the user's Mac reports it: 185 x 32 pt). */
const PREVIEW_SCREEN = { id: 0, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 32, width: 1512, height: 950 } }
const NOOP: IslandApi = { act: () => undefined, layout: () => undefined }

const WORDS: Record<string, string> = {
  idle: 'Nothing is running: it says hi.',
  hidden: 'Nothing is running: it hides until a task starts.',
  working: 'A task is running.',
  'needs-you': 'A task is waiting for your OK.',
  done: 'A task just finished.'
}

const place = () => (isWin() ? 'at the top of your screen' : 'around the notch at the top of your screen')

function useIsland(): [IslandSettings, (patch: Partial<IslandSettings>) => void] {
  const [s, update] = useSettings()
  return [s.island, (patch) => update((x) => ({ ...x, island: { ...x.island, ...patch } }))]
}

export function IslandOnRow() {
  const [i, set] = useIsland()
  return (
    <Row id="island-on" label="Show Dynamic Island" hint={`Follow task progress, answer questions and approval requests ${place()}.`}>
      <Switch label="Show Dynamic Island" checked={i.enabled} onChange={(v) => set({ enabled: v })} />
    </Row>
  )
}

export function IslandIdleRow() {
  const [i, set] = useIsland()
  return (
    <Row id="island-idle" label="Show when idle" hint="Keep a greeting visible when no tasks are active. Click it to open Tinihero.">
      <Switch label="Show when idle" disabled={!i.enabled} checked={i.showIdle} onChange={(v) => set({ showIdle: v })} />
    </Row>
  )
}

export function IslandPage() {
  const [i, set] = useIsland()
  const top = place()
  return (
    <Page title="Dynamic Island" description={`A small black pill ${top} that follows your tasks. Answer approvals right there, without opening Tinihero.`}>
      <Group>
        <div className="settings-row py-[15px]">
          <Preview />
        </div>
        <IslandOnRow />
      </Group>
      <Group title="Options" footer="Hover over it to see your tasks; click one to jump to it in Tinihero.">
        <div className={cx('transition-opacity duration-200', !i.enabled && 'opacity-50')} data-island-options={i.enabled ? 'on' : 'off'}>
          <IslandIdleRow />
          <Row id="island-displays" label="Show on other displays" hint="One island at the top of every display, not only the main one.">
            <Switch label="Show on other displays" disabled={!i.enabled} checked={i.otherDisplays} onChange={(v) => set({ otherDisplays: v })} />
          </Row>
          <Row id="island-size" label="Dynamic Island size">
            <Segmented label="Dynamic Island size" value={i.size} options={SIZE_OPTIONS} disabled={!i.enabled} onChange={(v) => set({ size: v })} />
          </Row>
        </div>
      </Group>
    </Page>
  )
}

/** A still picture of the pill over a little menu bar, in the state it would show right now. */
function Preview() {
  const { state } = useController()
  const i = state.settings.island
  const { chats, projects } = state
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const machine = useMemo(() => islandStep(INITIAL_MACHINE, islandSnapshot(state), Date.now(), i.showIdle), [chats, projects, i.showIdle])
  const g = islandGeometry({ ...PREVIEW_SCREEN, notch: isWin() ? null : { width: 185, height: 32 } }, i.size)
  const view: IslandView = {
    // Hidden while idle: the preview still shows the pill, so the user sees what it looks like.
    mode: machine.mode === 'hidden' ? 'idle' : machine.mode,
    working: machine.working,
    rows: [],
    size: i.size,
    geometry: g,
    expandSeq: 0,
    colorway: state.settings.appearance.colorway,
    reduceMotion: true
  }
  const h = g.pill.height
  return (
    <div className="flex flex-col gap-[10px]">
      <div className="relative overflow-hidden rounded-[10px] border border-line2 bg-app" style={{ height: Math.round(h * SCALE) + 44 }} data-island-preview-frame aria-hidden>
        {/* The menu bar, and the camera notch the pill wraps. */}
        <div className="absolute inset-x-0 top-0 bg-ink/[0.07]" style={{ height: Math.round(h * SCALE) }} />
        {g.notch && <div className="absolute top-0 left-1/2 -translate-x-1/2 bg-island" style={{ width: g.notch.width * SCALE, height: g.notch.height * SCALE }} />}
        <div
          // Always solid black, like the notch it wraps (a dimmed pill read as broken); the line below says when it is off.
          className="absolute top-0 left-1/2"
          style={{ width: g.window.width, height: h + 8, transform: `translateX(-50%) scale(${SCALE})`, transformOrigin: 'top center' }}
        >
          <Island view={view} api={NOOP} preview />
        </div>
      </div>
      <div className="text-[12.5px] leading-[18px] text-fg3" data-island-preview-note>
        {i.enabled ? `Now: ${WORDS[machine.mode]}` : 'Off. Turn it on to see it at the top of your screen.'}
      </div>
    </div>
  )
}
