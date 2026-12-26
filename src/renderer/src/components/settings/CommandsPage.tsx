/**
 * Settings > Skills: one short card that sends the user to the Skills page (the
 * sidebar's Skills), where every skill and command lives as a card with its
 * own switch. No wall of toggles here.
 */
import { useEffect } from 'react'
import { LayoutGrid, Slash } from 'lucide-react'
import { useController } from '../../state/controller'
import { useOpenPage } from '../../features/open'
import { Button, Group, Page, Row } from './ui'
import { withoutShadowed } from '@shared/starter-skills'

export function CommandsPage() {
  const ctl = useController()
  const openPage = useOpenPage()
  useEffect(() => ctl.refreshCommands(), [ctl.refreshCommands])
  const s = ctl.state.settings.commands
  const visible = ctl.commands ? withoutShadowed(ctl.commands, s.disabledSkills) : null
  const skills = visible?.skills ?? []
  const commands = visible?.commands ?? []
  const off = s.disabledSkills.length + s.disabledCommands.length
  const plugins = new Set(skills.filter((k) => k.source).map((k) => k.source)).size
  return (
    <Page title="Skills" description="Extra know-how and saved messages for the / menu in the message box.">
      <Group>
        <Row
          id="skills"
          icon={LayoutGrid}
          label="Skills & commands"
          hint={`${skills.length} skills${plugins ? ` (${plugins} from plugins)` : ''}, ${commands.length} commands${off ? `, ${off} switched off` : ''}. Search them, switch them on or off, and make new commands.`}
        >
          <Button onClick={() => openPage('skills')} data-open-skills>
            Open Skills
          </Button>
        </Row>
        <Row id="commands" icon={Slash} label="Built-in commands" hint="/compact, /clear, /plan, /undo and more are always there. Type / in the message box to see them all." />
      </Group>
    </Page>
  )
}
