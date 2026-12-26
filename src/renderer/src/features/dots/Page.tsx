/**
 * The Classic layout shows a dot's chat or its schedules in the main area. There is no roster
 * page: "Dots" opens the dot he opened last (or his pinned one); with none, NoDots.
 */
import { BotMarket } from './BotMarket'
import { DotChatView } from './DotChat'
import { DotsComputerView } from './DotsComputer'
import { NoDots } from './NoDots'
import { DotSchedule } from './Schedule'
import { DotScreen } from './TakeControl'
import { homeDot, useDots } from './store'

export default function DotsPage() {
  const { view, dots } = useDots()
  const home = view.kind === 'home' ? homeDot(dots) : undefined
  const shown = view.kind === 'home' ? (home ? { kind: 'chat' as const, id: home.id, panel: null } : null) : view
  return (
    <div key={!shown ? 'empty' : shown.kind === 'computer' || shown.kind === 'market' ? shown.kind : `${shown.kind}:${shown.id}`} className="flex h-full min-w-0 flex-1 flex-col" data-dots-view={shown?.kind ?? 'empty'}>
      {!shown ? <NoDots /> : shown.kind === 'computer' ? <DotsComputerView /> : shown.kind === 'market' ? <BotMarket /> : shown.kind === 'chat' ? <DotChatView view={shown} /> : <DotSchedule id={shown.id} />}
      <DotScreen />
    </div>
  )
}
