/** The workspace look's "+" menu, last row: the installed skills with a search box, one click adds a skill to the message. */
import { useState } from 'react'
import { RiArrowRightUpLine, RiHammerLine, RiSearchLine, RiSettings3Line } from '@remixicon/react'
import { useOpenExtensions } from '../../features/connectors/route'
import type { SlashItem } from '../../lib/slash'
import { MenuItem, MenuSeparator, MenuSub } from '../ui/Menu'

export type SkillRow = Extract<SlashItem, { kind: 'skill' }>

export function WorkspaceSkillMenu({ skills, onPick, onDone }: { skills: readonly SkillRow[]; onPick: (skill: SkillRow) => void; onDone: () => void }) {
  const [query, setQuery] = useState('')
  const openExtensions = useOpenExtensions()
  const words = query.trim().toLowerCase()
  const rows = words ? skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(words)) : skills
  return (
    <MenuSub icon={<RiHammerLine size={14} />} label="Skill" width={280} className="ws-plus-menu ws-skill-menu">
      <label className="ws-skill-search">
        <RiSearchLine size={14} aria-hidden />
        <input aria-label="Search Skills" placeholder="Search Skills" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="ws-skill-list scroll-quiet">
        {rows.map((s) => (
          <MenuItem key={s.path} icon={<RiHammerLine size={14} />} label={s.name} hint={s.description} hintInline onSelect={() => onPick(s)} />
        ))}
        {rows.length === 0 && <MenuItem label={words ? 'No skill with that name' : 'No skills yet'} disabled />}
      </div>
      <MenuSeparator />
      <MenuItem icon={<RiSettings3Line size={14} />} label="Manage Skills" onSelect={() => (onDone(), openExtensions('skills', 'yours'))} />
      <MenuItem icon={<RiArrowRightUpLine size={14} />} label="Explore more Skills" onSelect={() => (onDone(), openExtensions('skills', 'browse'))} />
    </MenuSub>
  )
}
