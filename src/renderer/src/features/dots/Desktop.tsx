import { useEffect } from 'react'
import { DotGroupView } from './GroupChat'
import { BotMarket } from './BotMarket'
import { useNavShortcuts } from '../../components/sidebar/SidebarNav'
import { DotsSidebar } from './DotsSidebar'
import { DotChatView } from './DotChat'
import { DotsComputerView } from './DotsComputer'
import { NewDotSheet } from './NewDotSheet'
import { NoDots } from './NoDots'
import { DotSchedule } from './Schedule'
import { homeDot, lastDotId, openDotsView, setPinned, useDots, type DotsView } from './store'
import { DotScreen } from './TakeControl'
import { DOT_NAME } from '@shared/edition'

const PINS_KEY = 'helm.desktop-dots.pins'

function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // The preference still works for this session.
  }
}

/** Pins kept here before they moved onto the dot (main keeps them now, so the phone sees them too). */
function readPins(): string[] {
  try {
    const ids: unknown = JSON.parse(readPreference(PINS_KEY) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/**
 * Dots mode, the desktop app: its sidebar (DotsSidebar) on the left and always
 * one dot's chat beside it, the one the user opened last (or the user's pinned one). + makes a new dot, the grid
 * button holds the Dots computer, and with no dot yet NoDots stands in for the chat.
 */
export function DotsDesktop() {
  const { dots, real, creating, view } = useDots()
  useNavShortcuts()

  // Pins kept in this window before they moved onto the dot: hand them to main once.
  useEffect(() => {
    if (real === null) return
    const old = readPins()
    if (!old.length) return
    savePreference(PINS_KEY, '[]')
    for (const id of old) if (dots.some((d) => d.id === id && !d.pinned)) void setPinned(id, true)
  }, [real, dots])

  const market = view.kind === 'market'
  const selected = view.kind === 'home' || view.kind === 'computer' || view.kind === 'market' ? homeDot(dots) : dots.find((dot) => dot.id === view.id) ?? homeDot(dots)
  const showingComputer = view.kind === 'computer'
  const group = view.kind === 'group' ? view : null
  const active = selected && (view.kind === 'chat' || view.kind === 'schedule') && selected.id === view.id ? view : null
  const chatView: Extract<DotsView, { kind: 'chat' }> | null = selected
    ? active?.kind === 'chat' ? active : { kind: 'chat', id: selected.id, panel: null }
    : null

  // The dot shown is the one Dots opens with next time.
  const selectedId = selected?.id
  useEffect(() => {
    if (selectedId && selectedId !== lastDotId() && view.kind === 'home') openDotsView({ kind: 'chat', id: selectedId, panel: null })
  }, [selectedId, view.kind])

  return (
    <div className="flex h-full min-w-0 flex-1" data-dots-desktop>
      <DotsSidebar
        selectedId={group || market ? null : selected?.id ?? null}
        showingComputer={showingComputer}
        onActivity={selected ? () => openDotsView({ kind: 'chat', id: selected.id, panel: 'activity' }) : undefined}
      />
      <section className="relative flex h-full min-w-0 flex-1 flex-col" aria-label={showingComputer ? `${DOT_NAME.Dots} computer` : selected ? `Chat with ${selected.name}` : DOT_NAME.Dots} data-dots-view={showingComputer ? 'computer' : market ? 'market' : active?.kind ?? (chatView ? 'chat' : 'empty')}>
        {showingComputer ? <DotsComputerView />
          : market ? <BotMarket />
          : group ? <DotGroupView key={group.id} id={group.id} members={group.members} />
          : active?.kind === 'schedule' ? <DotSchedule id={active.id} desktop />
          : chatView ? <DotChatView key={chatView.id} view={chatView} desktop />
          : <NoDots />}
      </section>
      <DotScreen />
      {creating && <NewDotSheet chatOnly />}
    </div>
  )
}
