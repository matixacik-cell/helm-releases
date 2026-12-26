/**
 * Settings > Phone: Helm on the user's iPhone (src/shared/phone-link.ts). The switch (off by default),
 * what it listens on, Pair a phone (a QR + the same code as digits, 10 minutes, once) and the
 * paired phones with Remove.
 */
import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { PairingOffer, PhoneLinkStatus } from '@shared/phone-link'
import { phoneApi } from '../../features/phone/api'
import { QrCode } from '../../features/sites/Sheets'
import { useSettings } from './SettingsView'
import { Button, Group, Page, Row, StatusText, Switch } from './ui'

function ago(t: number | undefined): string {
  if (!t) return 'Not connected yet'
  const m = Math.round((Date.now() - t) / 60_000)
  if (m < 1) return 'Last seen just now'
  if (m < 60) return `Last seen ${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `Last seen ${h} h ago`
  return `Last seen ${new Date(t).toLocaleDateString()}`
}

function statusLine(s: PhoneLinkStatus | null, on: boolean): { ok: boolean | null; text: string } {
  if (!on)
    return {
      ok: null,
      text: 'Off. Nothing on this Mac listens for your phone.'
    }
  if (!s || s.state === 'off') return { ok: null, text: 'Starting…' }
  if (s.state === 'on')
    return {
      ok: true,
      text: `Listening on ${s.host}:${s.port} (Tailscale only)`
    }
  if (s.state === 'no-tailscale')
    return {
      ok: false,
      text: 'Tailscale is not on. Turn it on on this Mac; Tinihero checks again by itself.'
    }
  return { ok: false, text: `Could not start: ${s.error ?? 'unknown error'}` }
}

export function PhonePage() {
  const [s, update] = useSettings()
  const on = s.phone.enabled
  const [status, setStatus] = useState<PhoneLinkStatus | null>(null)
  const [offer, setOffer] = useState<PairingOffer | null>(null)
  const [paired, setPaired] = useState<string | null>(null)
  const [, tick] = useState(0)

  useEffect(() => {
    const api = phoneApi()
    if (!api) return
    void api.status().then(setStatus)
    const offStatus = api.onStatus(setStatus)
    const offPaired = api.onPaired(({ name }) => {
      setOffer(null)
      setPaired(name)
    })
    return () => {
      offStatus()
      offPaired()
    }
  }, [])

  // The code's countdown; it is gone after 10 minutes.
  useEffect(() => {
    if (!offer) return
    const t = setInterval(() => {
      if (Date.now() >= offer.expiresAt) setOffer(null)
      tick((n) => n + 1)
    }, 1000)
    return () => clearInterval(t)
  }, [offer])

  // Off: a code on screen stops working.
  useEffect(() => {
    if (!on) setOffer(null)
  }, [on])

  const pair = async () => {
    setPaired(null)
    setOffer((await phoneApi()?.pair()) ?? null)
  }
  const cancel = () => {
    setOffer(null)
    void phoneApi()?.cancelPair()
  }
  const line = statusLine(status, on)
  const listening = on && status?.state === 'on'
  const left = offer ? Math.max(0, Math.ceil((offer.expiresAt - Date.now()) / 1000)) : 0

  return (
    <Page
      title="Phone"
      description="Use Tinihero from your iPhone: your chats, live answers, approvals, changes and the preview of the site you are building. It goes through Tailscale, so it works wherever your phone and this Mac are both on it."
    >
      <Group footer="Tinihero listens only on this Mac's Tailscale address, never on your Wi-Fi, and only phones you paired get in. Tailscale encrypts everything between your devices.">
        <Row id="phone-on" icon={Smartphone} label="Reach this Mac from my phone" hint={<StatusText ok={line.ok}>{line.text}</StatusText>}>
          <Switch label="Reach this Mac from my phone" checked={on} onChange={(v) => update((x) => ({ ...x, phone: { ...x.phone, enabled: v } }))} />
        </Row>
      </Group>

      <div data-setting="phone-devices">
        <Group
          title="Paired phones"
          action={
            !offer && (
              <Button tone="primary" disabled={!listening} onClick={() => void pair()} data-phone-pair>
                Pair a phone
              </Button>
            )
          }
        >
          {offer && (
            <div className="settings-row flex items-center gap-[22px] py-[18px]" data-phone-offer={offer.code}>
              <QrCode text={offer.link} size={150} />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] leading-[20px] text-fg">Open Tinihero on your iPhone and scan this code</div>
                <div className="mt-[3px] text-[13px] leading-[19px] text-fg3">Or type the address and code by hand:</div>
                <div className="mt-[10px] font-mono text-[13px] text-fg2 selectable">
                  {status?.host}:{status?.port}
                </div>
                <div className="mt-[6px] font-mono text-[26px] leading-[32px] tracking-[0.18em] text-fg selectable" data-phone-code>
                  {offer.code.slice(0, 3)} {offer.code.slice(3)}
                </div>
                <div className="mt-[8px] flex items-center gap-[10px]">
                  <span className="text-[12.5px] text-fg4">
                    Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
                  </span>
                  <Button tone="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
              </div>
            </div>
          )}
          {paired && !offer && (
            <div className="settings-row py-[14px] text-[13.5px] text-fg2" data-phone-paired>
              Paired with {paired}. It can open your chats now.
            </div>
          )}
          {(status?.devices ?? []).map((d) => (
            <Row key={d.id} label={d.name} hint={d.online ? 'Connected now' : ago(d.lastSeen)}>
              <Button tone="danger" onClick={() => void phoneApi()?.remove(d.id)} data-phone-remove={d.id}>
                Remove
              </Button>
            </Row>
          ))}
          {!offer && !paired && (status?.devices.length ?? 0) === 0 && (
            <div className="settings-row py-[14px] text-[13px] text-fg3">{listening ? 'No phone yet. Pair one to open your chats from it.' : 'Turn the switch on to pair a phone.'}</div>
          )}
        </Group>
      </div>
    </Page>
  )
}
