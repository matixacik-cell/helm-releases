/**
 * Extensions > Skills > Installed: everything you have, as rows. Helm's skills, your own, the skill market's,
 * each plugin's, your commands and the built-in commands. Each skill or command has its on/off switch (off =
 * hidden from the / menu and, for Helm's and the market's, from what the AI is told).
 */
import { useMemo, useState } from 'react'
import { FolderOpen, SquareTerminal } from 'lucide-react'
import type { InstalledSkill } from '@shared/skill-market'
import { useController } from '../../state/controller'
import { Button } from '../../components/settings/ui'
import { hueOf } from '../../components/ui/HueTile'
import { BUILTIN_ICON } from '../../components/SlashMenu'
import type { BuiltinName } from '../../lib/slash'
import { filterCounts, groupCards, setEnabled, type SkillCard, type SkillFilter, type SkillGroup } from './groups'
import { skillLooks, type SkillLook } from './icons'
import { SkillTile } from './SkillTile'
import { ChipBar, EmptyRows, ExtensionRow, ROW_TILE, RowSwitch, SectionTitle } from './ExtensionRow'
import { ago, marketActions, useInstalledSkills } from './market-api'
import { InstalledActions } from './MarketList'
import { NewCommand } from './InstalledSheet'

const FILTERS: { id: SkillFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'My skills' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'commands', label: 'Commands' }
]

const EMPTY: Record<string, string> = {
  mine: 'No skills of your own yet. A folder with a SKILL.md in ~/.claude/skills becomes one, or use Add skill.',
  commands: 'No commands yet. “New command” makes one: a saved message you can send with /name.'
}

/** Every card's look: the same tiles as the market (by publisher), colored icons for the rest. */
export function cardLooks(cards: readonly SkillCard[]): Map<string, SkillLook> {
  const looks = new Map<string, SkillLook>()
  for (const g of groupCards(cards, 'all', '')) {
    const found = skillLooks(
      g.cards.map((c) => ({
        key: c.key,
        name: c.kind === 'skill' ? c.name : `/${c.name}`,
        text: `${c.title} ${c.description}`,
        ...(c.publisher ? { publisher: c.publisher } : {}),
        ...(c.publisherKind ? { publisherKind: c.publisherKind } : {}),
        ...(c.helmOwn ? { helmOwn: true } : {})
      }))
    )
    for (const c of g.cards) {
      const l = found.get(c.key)!
      if (c.kind === 'builtin') looks.set(c.key, { ...l, icon: BUILTIN_ICON[c.name as BuiltinName] ?? SquareTerminal, hue: hueOf(c.name) })
      // A plugin's skills share the plugin's hue, so they read as one family.
      else looks.set(c.key, c.source ? { ...l, hue: hueOf(c.source) } : l)
    }
  }
  return looks
}

export function InstalledList({ cards, looks, query, openKey, onOpen, onlyPlugins = false, start = 'all' }: { start?: SkillFilter; cards: readonly SkillCard[]; looks: Map<string, SkillLook>; query: string; openKey: string | null; onOpen: (key: string | null) => void; onlyPlugins?: boolean }) {
  const ctl = useController()
  const { state, dispatch } = ctl
  const [filter, setFilter] = useState<SkillFilter>(start)
  const m = useInstalledSkills()
  const installed = m.installed?.skills ?? []
  const groups = useMemo(() => groupCards(cards, onlyPlugins ? 'plugins' : filter, query), [cards, filter, query, onlyPlugins])
  const counts = useMemo(() => filterCounts(cards), [cards])
  const market = (c: SkillCard): InstalledSkill | undefined => (c.market ? installed.find((k) => k.name === c.name) : undefined)
  const toggle = (c: SkillCard, on: boolean) => dispatch({ type: 'settings/set', settings: setEnabled(state.settings, c, on) })

  return (
    <div data-installed-list>
      {!onlyPlugins && <div className="mb-[4px] px-[14px]">
        <ChipBar label="Show" attr="data-filter" items={FILTERS.map((f) => ({ ...f, count: counts[f.id] }))} value={filter} onChange={setFilter} />
      </div>}
      {groups.length === 0 && (
        <EmptyRows>{query.trim() ? `Nothing matches “${query.trim()}”.` : onlyPlugins ? 'No skills from Claude plugins yet.' : 'No items to show.'}</EmptyRows>
      )}
      {groups.map((g) => (
        <section key={g.id} className="settings-group" data-skill-group={g.id}>
          <SectionTitle right={<GroupActions group={g} />}>
            <span className="flex items-baseline gap-[8px]">
              {g.label}
              {g.kind === 'plugin' && <span className="text-[13px] font-normal text-fg4">plugin</span>}
              <span className="text-[14px] font-normal text-fg4 tabular-nums">{g.cards.length}</span>
              {g.cards.some((c) => !c.enabled) && <span className="text-[12.5px] font-normal text-fg4">{g.cards.filter((c) => !c.enabled).length} off</span>}
            </span>
          </SectionTitle>
          {g.cards.length === 0 ? (
            <EmptyRows>{EMPTY[g.kind] ?? ''}</EmptyRows>
          ) : (
            <div className="flex flex-col gap-[2px]" data-workspace-extensions-grid>
              {g.cards.map((c) => {
                const mk = market(c)
                return (
                  <ExtensionRow
                    key={c.key}
                    tile={<SkillTile look={looks.get(c.key)!} size={ROW_TILE} dim={!c.enabled} />}
                    name={
                      <>
                        {c.kind === 'skill' ? c.title : `/${c.title}`}
                        {mk && !mk.update && mk.lastChange && (
                          <span className="ml-[8px] rounded-[5px] border border-line2 px-[5px] align-middle text-[11px] leading-[17px] font-normal text-fg3" data-card-updated>
                            Updated
                          </span>
                        )}
                      </>
                    }
                    verified={!!c.helm || !!mk?.trusted}
                    description={c.description}
                    dim={!c.enabled}
                    selected={openKey === c.key}
                    onOpen={() => onOpen(openKey === c.key ? null : c.key)}
                    rowProps={{ 'data-skill-card': c.name, 'data-enabled': String(c.enabled) }}
                    right={
                      c.kind === 'builtin' ? undefined : mk ? (
                        <InstalledActions skill={mk} on={c.enabled} onToggle={(v) => toggle(c, v)} />
                      ) : (
                        <RowSwitch label={`Enable /${c.name}`} checked={c.enabled} onChange={(v) => toggle(c, v)} />
                      )
                    }
                  />
                )
              })}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

function GroupActions({ group }: { group: SkillGroup }) {
  const ctl = useController()
  const m = useInstalledSkills()
  if (group.kind === 'market') {
    const busy = m.busy.has('check') || !!m.installed?.checking
    return (
      <span className="flex items-center gap-[8px] text-[12.5px] text-fg4">
        <span data-market-checked>Checked {ago(m.installed?.lastCheck)}</span>
        <Button
          tone="ghost"
          className="h-[28px] px-[10px] text-[12.5px]"
          disabled={busy}
          data-market-check
          onClick={() =>
            void marketActions
              .check()
              .then(() => ctl.refreshCommands())
              .catch(() => ctl.showToast('Tinihero could not check for updates. Try again later.'))
          }
        >
          {busy ? 'Checking…' : 'Check for updates'}
        </Button>
      </span>
    )
  }
  if (group.kind === 'commands')
    return (
      <span className="flex items-center gap-[6px]">
        {ctl.commands?.commandsDir && (
          <Button tone="ghost" className="h-[28px] px-[10px] text-[12.5px]" onClick={() => void ctl.host.reveal?.(ctl.commands!.commandsDir).catch(() => ctl.showToast('That folder is not there.'))}>
            <FolderOpen size={13} strokeWidth={1.6} />
            Commands folder
          </Button>
        )}
        <NewCommand />
      </span>
    )
  return null
}
