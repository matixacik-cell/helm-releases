/**
 * Extensions > Skills, the market: Featured at the top, then All skills with category chips
 * (the curated list in @shared/skill-sources) and Popular | Newest. A row opens the install card.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Button } from '../../components/settings/ui'
import { FEATURED_SKILLS, SKILL_CATEGORIES } from '@shared/skill-sources'
import { sortSkills, type InstalledSkill, type MarketMode, type MarketSkill } from '@shared/skill-market'
import { marketSettingName } from '@shared/skill-market'
import { useController } from '../../state/controller'
import { MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { skillLooks } from './icons'
import { SkillTile } from './SkillTile'
import { AddAction, ChipBar, EmptyRows, ExtensionRow, InstalledCheck, MoreAction, ROW_TILE, RowSwitch, SectionTitle, SortSwitch, UpdatePill } from './ExtensionRow'
import { matchesMarket } from './groups'
import { marketActions, useInstalledSkills, useMarketCatalog } from './market-api'
import { ownerOf } from './Publisher'
import { MarketSheet } from './Browse'
import { MarketSkeleton, WorkspaceMarket } from './WorkspaceMarket'
import { workspaceLook } from '../../lib/workspace-look'

type Chip = 'all' | 'featured' | string
type Sort = 'popular' | 'newest'

const cleanError = (err: unknown, fallback: string) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback)

export function MarketList({ query, openId, onOpen, extra, category, onCategory, connectors }: { /** Discover's Connectors section (workspace look). */ connectors?: ReactNode; category?: string; onCategory?: (value: string) => void; query: string; openId: string | null; onOpen: (id: string | null) => void; extra: readonly MarketSkill[] }) {
  const ctl = useController()
  const { state, dispatch } = ctl
  const { catalog, loading, refresh } = useMarketCatalog()
  const workspace = workspaceLook(state.settings.appearance)
  const m = useInstalledSkills()
  const installed = m.installed?.skills ?? []
  const [localChip, setLocalChip] = useState<Chip>('all')
  const chip = category ?? localChip
  const setChip = onCategory ?? setLocalChip
  const [sort, setSort] = useState<Sort>('popular')
  const skills = useMemo(() => catalog?.skills ?? [], [catalog])
  const looks = useMemo(
    () => skillLooks([...skills, ...extra].map((s) => ({ key: s.id, name: s.builtIn ?? s.name, text: `${s.name} ${s.description}`, publisher: ownerOf(s.repo), publisherKind: s.ownerKind }))),
    [skills, extra]
  )
  // Installed skills by where they came from (a link's own id carries its commit, so match on repo + folder).
  const where = (s: { repo: string; folder: string }) => (s.folder ? `${s.repo}/${s.folder}` : s.repo)
  const byId = useMemo(() => new Map(installed.map((s) => [where(s), s])), [installed])
  const hits = skills.filter((s) => matchesMarket(s, query))
  const featured = FEATURED_SKILLS.map((n) => hits.find((s) => s.name === n && !s.builtIn)).filter((s): s is MarketSkill => !!s)
  const chips = useMemo(
    () => [
      { id: 'all', label: 'All' },
      { id: 'featured', label: 'Featured' },
      ...Object.keys(SKILL_CATEGORIES).map((c) => ({ id: c, label: c }))
    ],
    []
  )
  const inChip = (s: MarketSkill) => chip === 'all' || (chip === 'featured' ? FEATURED_SKILLS.includes(s.name) : (SKILL_CATEGORIES[chip] ?? []).includes(s.name))
  const all = sortSkills(hits.filter(inChip), sort)
  const open = [...skills, ...extra].find((s) => s.id === openId) ?? null
  const off = new Set(state.settings.commands.disabledSkills)
  const setOn = (name: string, on: boolean) => {
    const key = marketSettingName(name)
    const list = state.settings.commands.disabledSkills.filter((n) => n !== key)
    dispatch({ type: 'settings/set', settings: { ...state.settings, commands: { ...state.settings.commands, disabledSkills: on ? list : [...list, key] } } })
  }

  const row = (s: MarketSkill) => {
    const mine = byId.get(where(s))
    const look = looks.get(s.id)!
    return (
      <ExtensionRow
        key={s.id}
        tile={<SkillTile look={look} size={ROW_TILE} />}
        name={s.name}
        verified={s.trusted}
        description={s.description}
        selected={openId === s.id}
        onOpen={() => onOpen(openId === s.id ? null : s.id)}
        rowProps={{ 'data-market-card': s.name, 'data-market-state': s.builtIn ? 'builtin' : mine ? 'installed' : 'add' }}
        right={
          s.builtIn ? (
            <InstalledCheck title={`Built into Tinihero as /${s.builtIn}`} />
          ) : mine ? (
            <InstalledActions skill={mine} on={!off.has(marketSettingName(mine.name))} onToggle={(v) => setOn(mine.name, v)} />
          ) : (
            <AddAction label={`Add ${s.name}`} onClick={() => onOpen(s.id)} />
          )
        }
      />
    )
  }

  return (
    <div data-skill-market>
      {catalog?.error && (
        <div className="mx-[14px] mb-[14px] flex items-center gap-[12px] rounded-[12px] border border-line2 bg-raised px-[14px] py-[10px]" data-market-error>
          <p className="min-w-0 flex-1 text-[12.5px] leading-[18px] text-fg2">{catalog.error}</p>
          <button type="button" onClick={() => void refresh()} className="rounded-[7px] px-[10px] py-[4px] text-[12.5px] text-fg2 hover:text-fg">
            Try again
          </button>
        </div>
      )}
      {workspace && catalog && <WorkspaceMarket skills={hits} query={query} looks={looks} row={row} connectors={connectors} />}
      {workspace && !catalog && loading ? <MarketSkeleton /> : !catalog && <EmptyRows>{loading ? 'Reading the skill market from GitHub…' : 'Nothing to show yet.'}</EmptyRows>}
      {workspace && !catalog && !loading && connectors}
      {!workspace && catalog && featured.length > 0 && (category === undefined || chip === 'all') && (
        <section data-market-shelf="featured">
          <SectionTitle>Featured</SectionTitle>
          <div className="flex flex-col gap-[2px]" data-area-extension-grid>{featured.map(row)}</div>
        </section>
      )}
      {!workspace && catalog && (
        <section data-market-shelf="all">
          <SectionTitle>All skills</SectionTitle>
          <div className="mb-[10px] flex items-center justify-between gap-[16px] px-[14px]">
            <ChipBar label="Category" items={chips} value={chip} onChange={setChip} />
            <SortSwitch
              items={[
                { id: 'popular', label: 'Popular' },
                { id: 'newest', label: 'Newest' }
              ]}
              value={sort}
              onChange={setSort}
            />
          </div>
          {all.length === 0 ? (
            <EmptyRows>{query ? `Nothing matches “${query}”.` : 'No skills in this category yet.'}</EmptyRows>
          ) : (
            <div className="flex flex-col gap-[2px]" data-workspace-extensions-grid>{all.map(row)}</div>
          )}
        </section>
      )}
      <MarketSheet skill={open} look={open ? looks.get(open.id) : undefined} installed={open ? byId.get(where(open)) : undefined} onClose={() => onOpen(null)} onInstalled={() => ctl.refreshCommands()} />
    </div>
  )
}

/** An installed skill's right side: Update (when waiting), the ... menu, the switch. */
export function InstalledActions({ skill, on, onToggle }: { skill: InstalledSkill; on: boolean; onToggle: (v: boolean) => void }) {
  const ctl = useController()
  const m = useInstalledSkills()
  const busy = m.busy.has(skill.name)
  const [confirm, setConfirm] = useState(false)
  const setMode = (mode: MarketMode) =>
    void marketActions
      .setMode(skill.name, mode)
      .then(() => ctl.showToast(mode === 'every-chat' ? `New chats hear about /${skill.name}.` : `/${skill.name} now waits until you pick it.`))
      .catch((e) => ctl.showToast(cleanError(e, 'Tinihero could not change that.')))
  if (confirm)
    return (
      <span className="flex items-center gap-[6px]" data-row-remove-confirm>
        <span className="text-[12.5px] text-fg3">Remove /{skill.name}?</span>
        <Button
          tone="danger"
          disabled={busy}
          onClick={() =>
            void marketActions
              .remove(skill.name)
              .then(() => (ctl.refreshCommands(), ctl.showToast(`Removed /${skill.name}.`)))
              .catch((e) => (setConfirm(false), ctl.showToast(cleanError(e, 'Tinihero could not remove that skill.'))))
          }
        >
          Remove
        </Button>
        <Button tone="ghost" onClick={() => setConfirm(false)}>
          Cancel
        </Button>
      </span>
    )
  return (
    <>
      {skill.update && (
        <UpdatePill
          busy={busy}
          onClick={() =>
            void marketActions
              .update(skill.name)
              .then(() => (ctl.refreshCommands(), ctl.showToast(`Updated /${skill.name}.`)))
              .catch((e) => ctl.showToast(cleanError(e, 'Tinihero could not update that skill.')))
          }
        />
      )}
      <MoreAction label={`More for ${skill.name}`}>
        {(close) => (
          <>
            <MenuItem label="Use in every chat" selected={skill.mode === 'every-chat'} onSelect={() => (close(), setMode('every-chat'))} />
            <MenuItem label="Only when I pick it" selected={skill.mode === 'when-picked'} onSelect={() => (close(), setMode('when-picked'))} />
            <MenuSeparator />
            {skill.origin !== 'folder' && (
              <MenuItem label="Open source on GitHub" onSelect={() => (close(), void ctl.host.openExternal?.(`https://github.com/${skill.repo}/tree/${skill.commit}/${skill.folder}`).catch(() => undefined))} />
            )}
            <MenuItem label="Remove…" danger onSelect={() => (close(), setConfirm(true))} />
          </>
        )}
      </MoreAction>
      <RowSwitch label={`Enable /${skill.name}`} checked={on} onChange={onToggle} />
    </>
  )
}
