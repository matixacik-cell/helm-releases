/** The composer's + menu: "Connectors: 3 on", quick switches, and Restart chat once they differ from what the chat started with. */
import { useEffect, useState } from 'react'
import { Plug, RotateCw, Settings2 } from 'lucide-react'
import type { BrainId } from '@shared/engine'
import { connectorSelection, connectorTotals, isConnectorOn, projectChanged, sameSelection, setConnectorOn, toolsLabel, type ConnectorInfo, type ConnectorSelection } from '@shared/connectors'
import { MenuItem, MenuSeparator, MenuSub } from '../../components/ui/Menu'
import { useController } from '../../state/controller'
import { workspaceLook } from '../../lib/workspace-look'
import { useSettings } from '../../components/settings/SettingsView'
import { canCheck, connectorKey, connectorsApi, useConnectors } from './api'
import { ConnectorGlyph, connectorIcons } from './icons'
import { useOpenExtensions } from './route'

const icon = <Plug size={15} strokeWidth={1.5} />

/** `brain` is kept for callers: since the Pi upgrade (built-in MCP) every model gets the same connectors. */
export function ConnectorsMenu({ chatId, dir, onDone }: { chatId: string | null; dir: string | undefined; brain: BrainId; onDone: () => void }) {
  const ctl = useController()
  const openExtensions = useOpenExtensions()
  const [s, update] = useSettings()
  const workspace = workspaceLook(s.appearance)
  const { list, check, reload } = useConnectors(dir)
  const [started, setStarted] = useState<ConnectorSelection | null>(null)
  useEffect(() => {
    setStarted(null)
    if (chatId) void connectorsApi()?.chatState(chatId).then((r) => setStarted(r.started)).catch(() => undefined)
  }, [chatId])
  // Compared here, against the switches as they are this moment (the save to main comes a little later).
  const changed = !!chatId && !!started && !sameSelection(started, connectorSelection(s.connectors, dir, list?.project))

  const rows = [...(list?.helm ?? []), ...(list?.user ?? []), ...(list?.project ?? [])]
  const icons = connectorIcons(rows, [Plug, RotateCw, Settings2])
  const { on } = connectorTotals(list, s.connectors)
  const toggle = (c: ConnectorInfo) => {
    const next = !isConnectorOn(s.connectors, c, dir)
    update((x) => ({ ...x, connectors: setConnectorOn(x.connectors, c, dir, next) }))
    if (projectChanged(s.connectors, c, dir)) void reload()
    else if (next && !c.check && canCheck(c)) void check(c)
  }
  const restart = () => {
    if (!chatId) return
    onDone()
    void connectorsApi()
      ?.restartChat(chatId)
      .then((ok) => ctl.showToast(ok ? 'Restarted. Your next message uses the connectors that are on.' : 'Wait for this task to finish, then restart it.'))
  }
  return (
    <MenuSub icon={icon} label={workspace ? 'Connectors' : `Connectors: ${on} on`} width={290}>
      {rows.length === 0 && <MenuItem label="No connectors yet" hint="Add one with Manage connectors" disabled />}
      <div className="scroll-quiet max-h-[50vh] overflow-y-auto">
        {rows.map((c) => (
          <MenuItem
            key={connectorKey(c)}
            icon={<ConnectorGlyph connector={c} icons={icons} size={15} />}
            label={c.helm?.title ?? c.name}
            hint={projectChanged(s.connectors, c, dir) ? 'Changed by the project' : toolsLabel(c.check?.tools) ?? (c.scope === 'project' ? 'From this folder' : undefined)}
            selected={isConnectorOn(s.connectors, c, dir)}
            onSelect={() => toggle(c)}
          />
        ))}
      </div>
      <MenuSeparator />
      {changed && <MenuItem icon={<RotateCw size={15} strokeWidth={1.5} />} label="Restart chat" hint="Same conversation, with these connectors" onSelect={restart} />}
      <MenuItem
        icon={<Settings2 size={15} strokeWidth={1.5} />}
        label="Manage connectors…"
        onSelect={() => {
          onDone()
          openExtensions('mcp', 'yours')
        }}
      />
    </MenuSub>
  )
}
