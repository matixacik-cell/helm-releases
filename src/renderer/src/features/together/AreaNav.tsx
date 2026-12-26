import { Folder, MessagesSquare, UsersRound } from 'lucide-react'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice } from '../../components/codex/AreaSidebar'
import { useController } from '../../state/controller'
import { DotBall } from '../../components/together/Avatars'
import { useOpenPage } from '../open'
import { FriendBlock } from '../friend-chat/SidebarFriends'
import { friendLook } from '../friend-chat/people'
import { listKey, useFriendChats } from '../friend-chat/store'
import { useTogether } from './api'
import { projectName } from './sync'

type View = 'projects' | 'friends'

export function useTogetherArea() {
  const [view, setView] = useAreaChoice<View>('together:view', 'projects')
  const [query, setQuery] = useAreaChoice('together:query', '')
  return { view, setView, query, setQuery }
}

export function TogetherAreaNav({ view, setView, query, setQuery }: ReturnType<typeof useTogetherArea>) {
  const { ui, state } = useController()
  const { links, friends, lists } = useFriendChats()
  const { projects } = useTogether()
  const open = useOpenPage()
  const chatOpen = ui.page === 'friend-chat'
  const q = query.trim().toLowerCase()
  const matches = links.filter((link) => !q || link.name.toLowerCase().includes(q) || lists[listKey(link.workspace, link.id)]?.chats.some((chat) => chat.title.toLowerCase().includes(q)))
  const people = [...new Map([...friends, ...links].map((person) => [person.id, person])).values()]
    .filter((person) => !q || person.name.toLowerCase().includes(q) || matches.some((link) => link.id === person.id))
  const show = (next: View) => {
    setView(next)
    if (chatOpen) open('together')
  }

  return (
    <AreaSidebar area="together" search={{ label: 'Search Together', value: query, onChange: setQuery }}>
      <AreaRow icon={<Folder size={16} />} label="Projects" selected={!chatOpen && view === 'projects'} onClick={() => show('projects')} />
      <AreaRow icon={<UsersRound size={16} />} label="Friends" selected={!chatOpen && view === 'friends'} onClick={() => show('friends')} />
      <AreaSection title="Shared chats">
        {matches.map((link) => (
          <section key={listKey(link.workspace, link.id)}>
            <div className="flex items-center gap-[7px] px-[9px] py-[5px] text-[13px] text-fg3">
              <MessagesSquare size={15} className="shrink-0" />
              <span className="truncate">{link.name} · {state.projects.find((project) => project.path === link.workspace)?.name ?? projectName(link.workspace)}</span>
            </div>
            <FriendBlock link={link} look={friendLook(projects, link.workspace, link.id)} query={q} />
          </section>
        ))}
        {matches.length === 0 && <AreaEmpty>{q ? 'No matching shared chats' : 'No shared chats yet'}</AreaEmpty>}
      </AreaSection>
      {view === 'friends' && people.length > 0 && (
        <AreaSection title="People">
          {people.map((person) => (
            <div key={person.id} className="flex min-h-[33px] items-center gap-[8px] px-[9px] text-[14px] text-fg2">
              <DotBall size={17} color={friendLook(projects, matches.find((link) => link.id === person.id)?.workspace ?? '', person.id).color} live={false} />
              <span className="truncate">{person.name}</span>
            </div>
          ))}
        </AreaSection>
      )}
    </AreaSidebar>
  )
}
