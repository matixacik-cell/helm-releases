/**
 * The sidebar footer: avatar, name and a small gear, all ONE button. It opens
 * The gear menu, growing up out of the row: Profile, Settings, Appearance ›,
 * Skills, Keyboard shortcuts, What's new, Check for updates, About Helm.
 * No upsell, credits, invites, pets or sign out.
 */
import { useRef, useState } from 'react'
import { workspaceLook } from '../../lib/workspace-look'
import { Activity, CircleUserRound, Keyboard, LayoutGrid, Monitor, Newspaper, PaintBucket, RefreshCw, Settings } from 'lucide-react'
import { AUTO_UPDATES_ENABLED, EDITION, DOT_NAME } from '@shared/edition'
import { AppMark } from '../ui/EditionBrand'
import { Menu, MenuItem, MenuKeys, MenuLabel, MenuSeparator, MenuSub } from '../ui/Menu'
import { appearanceColorwayOptions, THEME_OPTIONS } from '../settings/SettingsView'
import { useController } from '../../state/controller'
import type { SettingsPage } from '../../state/store'
import type { FeatureKey } from '../../features/keys'
import { Avatar } from '../Avatar'
import { cx } from '../ui/cx'
import { checkForUpdates } from '../../lib/updates'
import { FEATURE_INFO } from '../../features/nav'
import { useOpenPage } from '../../features/open'
import { RailButton } from '../codex/Controls'
import { WorkspaceAccountMenu } from '../codex/WorkspaceAccountMenu'

const I = { size: 15, strokeWidth: 1.5 } as const

/** Both rail variants show the round avatar and open the same menu above it. */
export function SidebarFooter({ variant = 'row', workspace = false, onDotActivity, onDotsComputer, onUsage }: {
  variant?: 'row' | 'rail' | 'dots-rail' | 'dots-row'
  /** The workspace rail: its own account menu. */
  workspace?: boolean
  onDotActivity?: () => void
  onDotsComputer?: () => void
  onUsage?: () => void
} = {}) {
  const { state, dispatch, showToast } = useController()
  const openPage = useOpenPage()
  const [menu, setMenu] = useState(false)
  const row = useRef<HTMLButtonElement | null>(null)
  const a = state.settings.appearance
  const settings = (page: SettingsPage) => {
    setMenu(false)
    dispatch({ type: 'settings/open', page })
  }
  const page = (key: FeatureKey) => {
    setMenu(false)
    openPage(key)
  }
  const setAppearance = (patch: Partial<typeof a>) => dispatch({ type: 'settings/set', settings: { ...state.settings, appearance: { ...a, ...patch } } })
  const name = state.settings.profile.name || 'You'
  const dotsRow = variant === 'dots-row'
  const rail = variant !== 'row' && !dotsRow
  const dotsRail = variant === 'dots-rail' || dotsRow
  const avatarSize = dotsRail ? 40 : 24
  const label = `Settings and more (${name})`
  const railAvatar = (
    <span className="grid place-items-center" style={{ width: avatarSize, height: avatarSize }}>
      <Avatar size={avatarSize} radius={avatarSize / 2} fontSize={avatarSize / 2} />
    </span>
  )
  return (
    <div className={rail ? 'flex shrink-0 justify-center' : dotsRow ? 'min-w-0 flex-1' : 'shrink-0 px-[6px] pt-[2px] pb-[6px]'}>
      {dotsRow ? (
        // The sidebar foot: the user's profile avatar and name, one button.
        <button
          ref={row}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-sidebar-footer
          onClick={() => setMenu((o) => !o)}
          className={cx(
            // The foot: a 36 pt avatar 19 pt from the edge, 9 pt to the user's name in 14 pt.
            'sidebar-hover-row no-drag flex h-[44px] w-full min-w-0 items-center gap-[9px] rounded-[12px] pr-[8px] pl-[9px] text-left'
          )}
        >
          <span className="grid size-[36px] shrink-0 place-items-center">
            <Avatar size={36} radius={18} fontSize={18} />
          </span>
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-fg">{name}</span>
        </button>
      ) : dotsRail ? (
        <RailButton
          ref={row}
          label={label}
          appearance="avatar"
          selected={menu}
          aria-current={undefined}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-sidebar-footer
          onClick={() => setMenu((o) => !o)}
        >
          {railAvatar}
        </RailButton>
      ) : rail ? (
        <button
          ref={row}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-sidebar-footer
          onClick={() => setMenu((o) => !o)}
          data-dock-item="profile"
          className={"sidebar-hover-row no-drag grid size-[36px] place-items-center rounded-full"}
        >
          {railAvatar}
        </button>
      ) : (
      <button
        ref={row}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu}
        data-sidebar-footer
        onClick={() => setMenu((o) => !o)}
        className={cx(
          'sidebar-hover-row sidebar-hover-press group flex h-[42px] w-full items-center gap-[10px] rounded-[9px] pr-[10px] pl-[6px] text-left'
        )}
      >
        <Avatar size={26} radius={7} fontSize={13} />
        <span className="min-w-0 flex-1 truncate text-[14px] text-fg">{name}</span>
        <Settings
          size={16}
          strokeWidth={1.5}
          aria-hidden
          className={cx(
            'shrink-0 transition-[transform,color] duration-300 ease-[var(--ease-out-quint)]',
            menu ? 'rotate-[30deg] text-fg' : 'text-fg3 group-hover:text-fg2'
          )}
        />
      </button>
      )}
      {workspace ? <WorkspaceAccountMenu open={menu} onClose={() => setMenu(false)} anchor={row} {...(onUsage ? { onUsage } : {})} /> : <Menu open={menu} onClose={() => setMenu(false)} anchor={row} side="top" align="start" width={rail || dotsRow ? 260 : Math.max(220, a.sidebarWidth - 12)} label="Settings and more">
        <MenuItem icon={<CircleUserRound {...I} />} label="Profile" onSelect={() => settings('profile')} />
        {onUsage && <MenuItem icon={<Activity {...I} />} label="Usage" onSelect={() => { setMenu(false); onUsage() }} />}
        <MenuItem icon={<Settings {...I} />} label="Settings" trailing={<MenuKeys keys={['⌘', ',']} />} onSelect={() => settings(workspaceLook(a) ? 'profile' : 'general')} />
        <MenuSub icon={<PaintBucket {...I} />} label="Appearance" width={210}>
          <MenuLabel>Color mode</MenuLabel>
          {THEME_OPTIONS.map((t) => (
            <MenuItem key={t.id} icon={t.icon} label={t.label} selected={a.theme === t.id} onSelect={() => setAppearance({ theme: t.id })} />
          ))}
          <MenuSeparator />
          <MenuLabel>Theme</MenuLabel>
          {appearanceColorwayOptions(a.theme).map((theme) => (
            <MenuItem
              key={theme.id}
              icon={theme.icon}
              label={theme.label}
              selected={a.colorway === theme.id}
              onSelect={() => setAppearance({ colorway: theme.id })}
            />
          ))}
          <MenuSeparator />
          <MenuItem label="All appearance settings…" onSelect={() => settings('appearance')} />
        </MenuSub>
        {onDotsComputer && <MenuItem icon={<Monitor {...I} />} label={`${DOT_NAME.Dots} computer`} onSelect={() => { setMenu(false); onDotsComputer() }} />}
        {onDotActivity && <MenuItem icon={<Activity {...I} />} label="Activity" onSelect={() => { setMenu(false); onDotActivity() }} />}
        {dotsRail ? (
          <MenuSub icon={<LayoutGrid {...I} />} label="Tinihero areas" width={210}>
            {(['skills', 'sites', 'automations', 'together', 'knowledge', 'memory'] as const).map((id) => {
              const { title, icon: Icon } = FEATURE_INFO[id]
              return <MenuItem key={id} icon={<Icon {...I} />} label={title} onSelect={() => page(id)} />
            })}
          </MenuSub>
        ) : <MenuItem icon={<LayoutGrid {...I} />} label="Extensions" onSelect={() => page('skills')} />}
        <MenuItem icon={<Keyboard {...I} />} label="Keyboard shortcuts" onSelect={() => settings('shortcuts')} />
        <MenuSeparator />
        <MenuItem icon={<Newspaper {...I} />} label="What's new" onSelect={() => page('whats-new')} />
        {AUTO_UPDATES_ENABLED && (
          <MenuItem
            icon={<RefreshCw {...I} />}
            label="Check for updates"
            onSelect={() => {
              setMenu(false)
              void checkForUpdates(showToast)
            }}
          />
        )}
        <MenuItem icon={<AppMark size={15} />} label={`About ${EDITION.name}`} onSelect={() => settings('about')} />
      </Menu>}
    </div>
  )
}
