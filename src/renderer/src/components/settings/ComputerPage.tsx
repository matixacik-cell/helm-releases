/**
 * Settings > Computer use: the on/off switch, the two macOS permissions (status +
 * a button that asks macOS and opens the right System Settings pane), a read-only
 * Test (reads the Dock and says how long it took) and, in plain words, what Helm
 * always asks about first and never does. The status refreshes when Helm comes
 * back to the front (the user just flipped a switch in System Settings): no polling.
 * Windows has no permissions to switch on; there the helper is tinihero-tools.exe, which
 * Windows Security can block: the page says so and offers Try again (main pushes
 * `onChanged` when its check finishes).
 */
import { useCallback, useEffect, useState, type ComponentType } from 'react'
import { Accessibility, Ban, KeyRound, MessageSquareWarning, MousePointer2, Scan, ScreenShare, ShieldAlert, Wallet, Zap, type LucideProps } from 'lucide-react'
import { ALWAYS_ASKS, HELPER_APP_NAME, NEVER_DOES, type ComputerStatus, type ComputerTest } from '@shared/computer'
import { ACCESS_TEXT } from '@shared/engine'
import { useController } from '../../state/controller'
import { TOOLS_NAME } from '@shared/edition'
import { VOICE_MODELS } from '@shared/live-voice'
import { normalizeLiveVoiceId } from '@shared/settings'
import { isMac, isWin } from '../../lib/platform'
import { RENAMED_WHY, cancelSetup, setupRunning, setupStepText, startSetup, useComputerSetup } from '../../features/computer/setup'
import { useSettings } from './SettingsView'
import { Button, Group, Page, Row, StatusText, Switch, TextField } from './ui'

const NEVER_ICONS: Record<string, ComponentType<LucideProps>> = { password: KeyRound, card: Wallet }

/** The rules (ALWAYS_ASKS, NEVER_DOES) in one line. */
const RULES = `${ACCESS_TEXT.ask.label} asks before sending, buying, publishing, deleting or changing important system settings; ${ACCESS_TEXT.full.label} never asks. The AI never types a password or a card number.`

/** The last status seen (the page opens showing it at once, then refreshes). */
let lastStatus: ComputerStatus | null = null

export function ComputerPage() {
  const [s, update] = useSettings()
  const [voiceId, setVoiceId] = useState(s.computer.liveVoiceId)
  const invalidVoice = !!voiceId && !normalizeLiveVoiceId(voiceId)
  const api = typeof window !== 'undefined' ? window.helm?.computer : undefined
  const [status, setStatus] = useState<ComputerStatus | null>(lastStatus)
  const [test, setTest] = useState<ComputerTest | 'running' | null>(null)
  const [retrying, setRetrying] = useState(false)
  const { showToast } = useController()
  const win = isWin()

  const refresh = useCallback(() => {
    if (!api) return
    void api
      .status()
      .then((st) => {
        lastStatus = st
        setStatus(st)
      })
      .catch(() => undefined)
  }, [api])

  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    const off = api?.onChanged?.(refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      off?.()
    }
  }, [refresh, api])

  // Windows: check the helper again (he just allowed it in Windows Security).
  const retry = () => {
    if (!api || retrying) return
    setRetrying(true)
    void api
      .retry()
      .then((st) => {
        lastStatus = st
        setStatus(st)
      })
      .catch(() => undefined)
      .finally(() => setRetrying(false))
  }
  const checking = retrying || !!status?.checking

  const set = (enabled: boolean) => update((x) => ({ ...x, computer: { ...x.computer, enabled } }))
  const unavailable = status && !status.available ? (status.reason ?? 'Not available here.') : null
  const flow = useComputerSetup()
  const running = setupRunning(flow)
  useEffect(() => {
    if (flow.phase === 'offered' || flow.phase === 'done') refresh()
  }, [flow.phase, flow.step, refresh])
  const allOn = !!status?.accessibility && !!status?.screenRecording
  const shownTest = test
  void showToast
  const runTest = () => {
    if (!api || test === 'running') return
    setTest('running')
    void api
      .test()
      .then(setTest)
      .catch(() => setTest({ ok: false, ms: 0, items: 0, detail: 'The test did not run.' }))
  }

  const perm = (on: boolean | undefined) => (status ? (on ? 'On' : 'Off') : 'Checking')

  return (
    <Page
      title="Computer use"
      description={
        win
          ? 'Tinihero can use the apps on your PC for a task. It reads an app as a short list instead of a screenshot, so each click takes milliseconds. Esc or Stop in the chat takes control back.'
          : "Tinihero can use the apps on your Mac for a task. It reads an app as a short list instead of a screenshot, so each click takes milliseconds. While it works, you see Tinihero's cursor and a soft glow around the screen. Esc, Stop in the chat or Stop on the Dynamic Island takes control back."
      }
    >
      <Group footer={status?.retry ? 'Computer use turns on by itself once the helper runs. An open task picks it up with your next message.' : (unavailable ?? 'Off: new tasks do not get the computer tool, and running ones stop using it.')}>
        <Row id="computer-on" label="Allow computer use" hint={RULES}>
          <Switch label="Allow computer use" checked={s.computer.enabled && !unavailable} disabled={!!unavailable} onChange={set} />
        </Row>
        {status?.retry && (
          <Row id="computer-helper" label={`Tinihero's helper (${TOOLS_NAME}.exe)`} hint={checking ? 'Checking it now. The first time, Windows Security can take up to a minute.' : unavailable}>
            <span className="flex shrink-0 items-center gap-[12px]">
              <span data-computer-helper={checking ? 'checking' : 'blocked'} aria-live="polite">
                <StatusText ok={checking ? null : false}>{checking ? 'Checking' : /missing/i.test(unavailable ?? '') ? 'Missing' : 'Blocked'}</StatusText>
              </span>
              <Button tone="primary" disabled={checking} onClick={retry} data-computer-retry>
                Try again
              </Button>
            </span>
          </Row>
        )}
      </Group>

      {win ? (
        <Group title="Check">
          <Row id="computer-test" label="Test" hint="Reads the desktop (it changes nothing) and shows how long that took.">
            {shownTest && (
              <span className="max-w-[300px] truncate text-[13px]" data-computer-test aria-live="polite">
                {shownTest === 'running' ? <span className="text-fg3">Reading the desktop…</span> : <StatusText ok={shownTest.ok}>{shownTest.detail}</StatusText>}
              </span>
            )}
            <Button disabled={!!unavailable || test === 'running'} onClick={runTest}>
              Test
            </Button>
          </Row>
        </Group>
      ) : (
        <Group
          title="Permissions"
          action={
            !unavailable && status && (!allOn || running) ? (
              running ? (
                <span className="flex items-center gap-[10px]" data-computer-setup-progress>
                  <span className="text-[12.5px] text-fg3" aria-live="polite">{setupStepText(flow)}</span>
                  <Button tone="ghost" onClick={cancelSetup}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button tone="primary" onClick={startSetup} data-computer-setup-start>
                  Set up computer use
                </Button>
              )
            ) : undefined
          }
          footer={`${status?.renamed && !allOn ? `${RENAMED_WHY} ` : ''}Set up opens System Settings. Look for “${HELPER_APP_NAME}” in the list.`}
        >
          <Row id="computer-accessibility" icon={Accessibility} label="Accessibility" hint="Lets Tinihero read apps and click and type in them. Needed.">
            <span data-computer-perm="accessibility">
              <StatusText ok={status ? status.accessibility : null}>{perm(status?.accessibility)}</StatusText>
            </span>
          </Row>
          <Row id="computer-screen" icon={ScreenShare} label="Screen Recording" hint="Lets Tinihero take a screenshot to check how something looks.">
            <span data-computer-perm="screen">
              <StatusText ok={status ? status.screenRecording : null}>{perm(status?.screenRecording)}</StatusText>
            </span>
          </Row>
          <Row id="computer-test" label="Test" hint="Reads the Dock (it changes nothing) and shows how long that took.">
            {shownTest && (
              <span className="max-w-[300px] truncate text-[13px]" data-computer-test aria-live="polite">
                {shownTest === 'running' ? <span className="text-fg3">Reading the Dock…</span> : <StatusText ok={shownTest.ok}>{shownTest.detail}</StatusText>}
              </span>
            )}
            <Button disabled={!!unavailable || test === 'running'} onClick={runTest}>
              Test
            </Button>
          </Row>
        </Group>
      )}

      {isMac() && (
        <Group title="Tinihero Live">
          <Row id="computer-live-voice" label="Reply voice" hint={invalidVoice ? 'Enter a 20-character voice ID. Your voice hasn’t changed.' : 'Paste an ElevenLabs voice ID or clear it to use the default.'}>
            <TextField aria-label="Live voice ID" className="w-[200px] font-mono" autoComplete="off" spellCheck={false}
              value={voiceId} placeholder={VOICE_MODELS.voice.name} aria-invalid={invalidVoice}
              onChange={e => {
                const id = e.target.value.trim()
                setVoiceId(id)
                if (!id || normalizeLiveVoiceId(id)) update(x => ({ ...x, computer: { ...x.computer, liveVoiceId: id } }))
              }} />
          </Row>
        </Group>
      )}

      <Group title="On your screen">
        <Row id="computer-cursor" icon={MousePointer2} label="Show Tinihero's cursor" hint="A small arrow in your accent color, with a soft glow, glides to each place Tinihero clicks or types and glows brighter when it clicks. Your own mouse keeps working.">
          <Switch label="Show Tinihero's cursor" checked={s.computer.showCursor} onChange={(v) => update((x) => ({ ...x, computer: { ...x.computer, showCursor: v } }))} />
        </Row>

        <Row id="computer-edge-glow" icon={Scan} label="Glow around the screen while Tinihero works" hint="A very soft glow in your accent color along the edges of your screen, so you can tell Tinihero is working. It never covers what is on screen, and Tinihero's own screenshots don't include it.">
          <Switch label="Glow around the screen while Tinihero works" checked={s.computer.edgeGlow} onChange={(v) => update((x) => ({ ...x, computer: { ...x.computer, edgeGlow: v } }))} />
        </Row>
      </Group>

    </Page>
  )
}
