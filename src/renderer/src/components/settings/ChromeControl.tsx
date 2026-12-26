/**
 * Settings > Browser > Your Chrome: the switch for "Control your Chrome" (shared/chrome.ts), the
 * one-time steps to add Helm for Chrome, whether it is connected, and Stop / Resume.
 */
import { useEffect, useState } from 'react'
import type { ChromeStatus } from '@shared/chrome'
import { useController } from '../../state/controller'
import { useSettings } from './SettingsView'
import { Button, Group, Row, Switch } from './ui'

const LABEL = 'Control your Chrome'

function useChromeStatus(): [ChromeStatus | null, (s: ChromeStatus) => void] {
  const { host } = useController()
  const [status, setStatus] = useState<ChromeStatus | null>(null)
  useEffect(() => {
    if (!host.chrome) return
    let live = true
    void host.chrome.status().then((s) => live && setStatus(s))
    const off = host.chrome.onStatus((s) => setStatus(s))
    return () => {
      live = false
      off()
    }
  }, [host])
  return [status, setStatus]
}

export function ChromeControlGroup() {
  const ctl = useController()
  const api = ctl.host.chrome
  const [s, update] = useSettings()
  const [status, setStatus] = useChromeStatus()
  const on = s.browser.chromeControl
  const state = on ? (status?.state ?? 'waiting') : 'off'
  const show = async () => {
    if (!api) return
    setStatus(await api.showExtension())
  }
  return (
    <Group title="Your Chrome">
      <Row
        id="chrome-control"
        label={LABEL}
        hint="Tinihero's AI uses your own Chrome, signed in as you, and acts on any site without asking each time. Every tab it controls says so, with a Stop button. Off until you turn it on."
      >
        <Switch checked={on} label={LABEL} disabled={!api} onChange={(v) => update((x) => ({ ...x, browser: { ...x.browser, chromeControl: v } }))} />
      </Row>
      {on && (
        <Row
          id="chrome-extension"
          label="Tinihero for Chrome"
          hint={
            <span data-chrome-state={state}>
              {state === 'connected' && <>Connected{status?.version ? ` (version ${status.version})` : ''}. Tinihero's tabs are in the "Tinihero" group in Chrome.</>}
              {state === 'stopped' && <>Stopped. Tinihero can't act in Chrome until you resume.</>}
              {state === 'error' && <>{status?.error ?? 'Tinihero could not listen for Chrome.'}</>}
              {state === 'waiting' && (
                <>
                  Not connected yet. Add the extension once:{' '}
                  <span className="block pt-[4px]">1. Show extension folder (the button). 2. In Chrome, open chrome://extensions and turn on Developer mode. 3. Load unpacked, and choose that folder.</span>
                </>
              )}
            </span>
          }
        >
          {state === 'connected' && <Button tone="danger" onClick={() => void api?.stop().then(setStatus)}>Stop</Button>}
          {state === 'stopped' && <Button onClick={() => void api?.resume().then(setStatus)}>Resume</Button>}
          {(state === 'waiting' || state === 'error') && <Button onClick={() => void show()}>Show extension folder</Button>}
        </Row>
      )}
    </Group>
  )
}
