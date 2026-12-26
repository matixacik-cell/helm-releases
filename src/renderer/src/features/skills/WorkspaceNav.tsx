/** The Extensions sidebar in the workspace look: Discover, what the user has (with counts), and the skills added
* last. */
import { RiArticleFill, RiBookOpenLine, RiBookmarkLine, RiCalendarScheduleLine, RiCompass3Line, RiHammerLine, RiPuzzle2Line, RiRouteLine, RiTerminalBoxLine } from '@remixicon/react'
import { useEffect, type ReactNode } from 'react'
import { DOTS_ENABLED, DOT_NAME } from '@shared/edition'
import type { InstalledSkill } from '@shared/skill-market'
import { AreaRow, AreaSection } from '../../components/codex/AreaSidebar'
import { useDesktopMode } from '../../components/codex/mode'
import { DotFace } from '../../components/ui/DotFace'
import { useController } from '../../state/controller'
import { isArchived, isDotChat } from '../../state/store'
import { automationsApi, setAutomationsSnapshot, useAutomations } from '../automations/state'
import { useConnectors } from '../connectors/api'
import { useKnowledgeBases } from '../knowledge/api'
import { useOpenPage } from '../open'
import type { SkillCard } from './groups'
import type { SkillLook } from './icons'
import { SkillTile } from './SkillTile'

export type Mine = 'plugins' | 'skills' | 'connectors' | 'commands'

const Count = ({ n }: { n: number | undefined }) => <span className="area-count" data-area-count>{n ?? '–'}</span>

export function WorkspaceNav({ cards, installed, looks, chosen, openKey, onDiscover, onMine, onSkill }: {
  cards: SkillCard[]
  installed: InstalledSkill[]
  looks: ReadonlyMap<string, SkillLook>
  chosen: Mine | null
  openKey: string | null
  onDiscover: () => void
  onMine: (what: Mine) => void
  onSkill: (key: string) => void
}) {
  const ctl = useController()
  const { state } = ctl
  const openPage = useOpenPage()
  const { setMode } = useDesktopMode()
  // The same folder as the Connectors tab: both read one shared list.
  const chat = ctl.selectedChat
  const connectors = useConnectors(chat ? ctl.dirOf(chat) : (ctl.activeProject?.path ?? undefined)).list
  const bases = useKnowledgeBases()
  const automations = useAutomations()
  useEffect(() => {
    if (!automations) void automationsApi()?.list().then(setAutomationsSnapshot, () => undefined)
  }, [])
  const skills = cards.filter((c) => c.kind === 'skill')
  const dots = Object.values(state.chats).filter((c) => isDotChat(c) && !isArchived(c)).length
  const recent = [...installed].sort((a, b) => b.installedAt.localeCompare(a.installedAt)).slice(0, 5)
  const mine = (what: Mine, label: string, icon: ReactNode, n: number | undefined) => (
    <AreaRow icon={icon} label={label} selected={chosen === what} trailing={<Count n={n} />} onClick={() => onMine(what)} />
  )
  return (
    <>
      <AreaRow icon={<RiCompass3Line />} label="Discover" selected={chosen === null} onClick={onDiscover} />
      <AreaSection title="My extensions">
        {mine('plugins', 'Plugins', <RiPuzzle2Line />, new Set(skills.map((c) => c.source).filter(Boolean)).size)}
        {mine('skills', 'Skills', <RiHammerLine />, skills.length)}
        {mine('connectors', 'Connectors', <RiRouteLine />, connectors ? connectors.helm.length + connectors.user.length + connectors.project.length : undefined)}
        <AreaRow icon={<RiBookOpenLine />} label="Knowledge" trailing={<Count n={bases?.length} />} onClick={() => openPage('knowledge')} />
        <AreaRow icon={<RiBookmarkLine />} label="Memory" onClick={() => openPage('memory')} />
        {DOTS_ENABLED && <AreaRow icon={<DotFace />} label={DOT_NAME.Dots} trailing={<Count n={dots} />} onClick={() => setMode('dots')} />}
        {mine('commands', 'Commands', <RiTerminalBoxLine />, cards.filter((c) => c.kind === 'command').length)}
        <AreaRow icon={<RiCalendarScheduleLine />} label="Automations" trailing={<Count n={automations?.automations.length} />} onClick={() => openPage('automations')} />
      </AreaSection>
      {recent.length > 0 && (
        <AreaSection title="Recently installed">
          {recent.map((s) => {
            const key = `market:${s.name}`
            const look = looks.get(key)
            return <AreaRow key={key} icon={look ? <SkillTile look={look} size={20} radius={5} /> : <span className="grid size-[20px] place-items-center"><RiArticleFill size={16} /></span>} label={s.name} selected={openKey === key} onClick={() => onSkill(key)} />
          })}
        </AreaSection>
      )}
    </>
  )
}
