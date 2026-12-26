/**
 * Settings > Connectors: moved to Skills > MCP. One pointer row, so search
 * and old habits still land somewhere useful.
 */
import { Plug } from 'lucide-react'
import { useController } from '../../state/controller'
import { Button, Group, Page, Row } from '../../components/settings/ui'
import { useOpenExtensions } from './route'

export function ConnectorsPage() {
  const ctl = useController()
  const open = useOpenExtensions()
  return (
    <Page title="Connectors" description="Connectors (MCP servers) now live on the Skills page, in the MCP tab.">
      <Group>
        <Row id="connectors-total" icon={Plug} label="Connectors moved to Skills > MCP" hint="Browse, add, sign in and switch them on there. Typing /mcp in a task opens it too.">
          <Button
            onClick={() => {
              ctl.dispatch({ type: 'settings/open', page: null })
              open('mcp', 'yours')
            }}
            data-connectors-open-tab
          >
            Open MCP
          </Button>
        </Row>
      </Group>
    </Page>
  )
}
