/**
 * Settings > Together: the one switch that decides whether friends may type into this person's
 * chats (it runs on this computer, so this computer's owner holds the switch). Who is in a shared
 * project is decided by its code alone: give the code, they are in that one project.
 */
import { Group, Page, Row, Switch } from '../../components/settings/ui'
import { useSettings } from '../../components/settings/SettingsView'

export function TogetherSettingsPage() {
  const [s, update] = useSettings()
  return (
    <Page title="Together" description="In a project you share, you and your friends see each other's chats for that project, live. Whoever has a project’s code is in that project, and only that one. Chats in your other projects never leave this computer.">
      <Group title="Shared chats" footer="Chats travel straight between the two Tiniheros, locked so only your friend's Tinihero can open them. Nothing is kept on a server.">
        <Row id="friends-type" label="Let friends type into my chats" hint="What a friend types runs on this computer, in that chat, with that chat's own access. Off: they can still watch.">
          <Switch label="Let friends type into my chats" checked={s.together.friendsType} onChange={(v) => update((x) => ({ ...x, together: { ...x.together, friendsType: v } }))} />
        </Row>
      </Group>
    </Page>
  )
}
