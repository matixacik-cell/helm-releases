import { FolderOpen } from 'lucide-react'
import { Button, Group, PathText, Row, Switch } from '../../components/settings/ui'
import { useOpenPage } from '../open'
import { useMemory, useMemoryAction } from './api'

export function MemorySettings() {
  const data = useMemory()
  const act = useMemoryAction()
  const open = useOpenPage()
  if (!data) return null
  return <Group title="Memory" action={<Button onClick={() => open('memory')}>Manage notes</Button>}
    footer="Choose a dedicated folder. New chats can use every Markdown note in it. Your old files stay where they are.">
    <Row id="memory" label="Use memory in chats" hint="Send saved notes to the model you choose when a new chat starts. Turning this off stops future reads and suggestions.">
      <Switch label="Use memory in chats" checked={data.enabled} onChange={enabled => void act({ kind: 'toggle', enabled })} />
    </Row>
    <Row stack label="Memory folder" hint={<PathText>{data.folder}</PathText>}>
      <Button onClick={() => void act({ kind: 'open' })}><FolderOpen size={14} /> Open folder</Button>
      <Button onClick={() => void act({ kind: 'choose' })}>Choose folder</Button>
    </Row>
  </Group>
}
