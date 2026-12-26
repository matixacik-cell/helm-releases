/** The workspace rail's account menu: beside the user's character, Settings first, sign out last. */
import type { RefObject } from 'react'
import { RiAccountCircleLine, RiBarChartBoxLine, RiInformationLine, RiKeyboardLine, RiLogoutBoxRLine, RiNewspaperLine, RiPaletteLine, RiQuestionLine, RiRefreshLine, RiSettings3Line, RiTeamLine } from '@remixicon/react'
import { AUTO_UPDATES_ENABLED, EDITION } from '@shared/edition'
import { useController } from '../../state/controller'
import type { SettingsPage } from '../../state/store'
import { useOpenPage } from '../../features/open'
import { checkForUpdates } from '../../lib/updates'
import { appearanceColorwayOptions, THEME_OPTIONS } from '../settings/SettingsView'
import { Menu, MenuItem, MenuKeys, MenuLabel, MenuSeparator, MenuSub } from '../ui/Menu'

const I = { size: 14 } as const

export function WorkspaceAccountMenu({ open, onClose, anchor, onUsage }: { open: boolean; onClose: () => void; anchor: RefObject<HTMLElement | null>; onUsage?: () => void }) {
  const { state, dispatch, showToast } = useController()
  const openPage = useOpenPage()
  const a = state.settings.appearance
  const settings = (page: SettingsPage) => { onClose(); dispatch({ type: 'settings/open', page }) }
  const setAppearance = (patch: Partial<typeof a>) => dispatch({ type: 'settings/set', settings: { ...state.settings, appearance: { ...a, ...patch } } })
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} side="right" align="center" gap={4} width={224} exact label="Settings and more" className="ws-account-menu">
      <MenuItem icon={<RiSettings3Line {...I} />} label="Settings" trailing={<MenuKeys keys={['⌘', ',']} />} onSelect={() => settings('general')} />
      <MenuItem icon={<RiAccountCircleLine {...I} />} label="Profile" onSelect={() => settings('profile')} />
      <MenuItem icon={<RiBarChartBoxLine {...I} />} label="Usage" onSelect={() => { onClose(); onUsage?.() }} />
      <MenuItem icon={<RiTeamLine {...I} />} label="Work together" onSelect={() => { onClose(); openPage('together') }} />
      <MenuItem icon={<RiKeyboardLine {...I} />} label="Keyboard shortcuts" onSelect={() => settings('shortcuts')} />
      <MenuSub icon={<RiPaletteLine {...I} />} label="Appearance" width={210} className="ws-account-menu">
        <MenuLabel>Color mode</MenuLabel>
        {THEME_OPTIONS.map((t) => (
          <MenuItem key={t.id} icon={t.icon} label={t.label} selected={a.theme === t.id} onSelect={() => setAppearance({ theme: t.id })} />
        ))}
        <MenuSeparator />
        <MenuLabel>Theme</MenuLabel>
        {appearanceColorwayOptions(a.theme).map((theme) => (
          <MenuItem key={theme.id} icon={theme.icon} label={theme.label} selected={a.colorway === theme.id} onSelect={() => setAppearance({ colorway: theme.id })} />
        ))}
        <MenuSeparator />
        <MenuItem label="All appearance settings…" onSelect={() => settings('appearance')} />
      </MenuSub>
      {AUTO_UPDATES_ENABLED && <MenuItem icon={<RiRefreshLine {...I} />} label="Check for updates" onSelect={() => { onClose(); void checkForUpdates(showToast) }} />}
      <MenuSub icon={<RiQuestionLine {...I} />} label="Help" width={180} className="ws-account-menu">
        <MenuItem icon={<RiNewspaperLine {...I} />} label="What's new" onSelect={() => { onClose(); openPage('whats-new') }} />
        <MenuItem icon={<RiInformationLine {...I} />} label={`About ${EDITION.name}`} onSelect={() => settings('about')} />
      </MenuSub>
      <MenuSeparator />
      {/* Helm has no single account: this page lists every AI account, each removed on its own. */}
      <MenuItem icon={<RiLogoutBoxRLine {...I} />} label="Sign out" danger onSelect={() => settings('subscriptions')} />
    </Menu>
  )
}
