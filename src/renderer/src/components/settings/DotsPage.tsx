import { DOTS_COMPUTER_ENABLED, DOT_NAME } from '@shared/edition'
/**
 * Settings > Dots: where the user's dots run (shared/dots-link.ts). "This Mac", or "My dots computer":
 * an always-on computer with Helm's dot runner. Pair by request or with a code from `helm-dots pair`.
 * Move brings this Mac's dots over.
 */
import type { DotsPairRequest } from '@shared/dots-pairing'
import { useEffect, useRef, useState } from 'react'
import { Import, MonitorSmartphone, Server } from 'lucide-react'
import { IMPORT_DOT_MEMORY } from '@shared/dot-memory'
import type { DotsHome, DotsRemoteStatus } from '@shared/dots-link'
import { useController } from '../../state/controller'
import { useOpenPage } from '../../features/open'
import { money } from '@shared/hero-computer'
import { useHeroComputer } from '../../features/dots/computer-setup'
import { moveHeroesThere } from '../../features/dots/move'
import { dotsRemoteApi, setRemoteStatus, useRemoteStatus } from '../../features/dots/remote'
import { dotsApi, openDotsView, useDots } from '../../features/dots/store'
import { Button, Group, Page, Row, Segmented, StatusText, TextField } from './ui'
import { thisComputer } from '../../lib/platform'

const homes = () => [
  { id: 'mac', label: thisComputer() },
  { id: 'remote', label: `My ${DOT_NAME.dots} computer` }
] as const satisfies readonly { id: DotsHome; label: string }[]

const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function line(s: DotsRemoteStatus | null): { ok: boolean | null; text: string } {
  if (!s || s.state === 'off') return { ok: null, text: s?.why ?? `Not set up. ${DOT_NAME.Dots} > ${DOT_NAME.Dots} computer does it for you.` }
  const where = `${s.name ?? `${DOT_NAME.Dots} computer`} at ${s.ssh ? s.host : `${s.host}:${s.port}`}`
  if (s.state === 'not-paired') return { ok: null, text: 'Not paired yet.' }
  if (s.state === 'online') return { ok: true, text: `Connected: ${where}` }
  if (s.state === 'connecting') return { ok: null, text: `Connecting to ${where}…` }
  return { ok: false, text: `${where} is offline. Tinihero keeps trying. ${s.why ?? ''}`.trim() }
}

export function DotsPage() {
  const ctl = useController()
  const open = useOpenPage()
  const primary = useDots().real?.find((dot) => dot.primary)
  const memoryFile = useRef<HTMLInputElement>(null)
  const status = useRemoteStatus()
  const [host, setHost] = useState('')
  const [port, setPort] = useState('47861')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [local, setLocal] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [moved, setMoved] = useState<string | null>(null)
  const [requests, setRequests] = useState<DotsPairRequest[]>([])
  const api = dotsRemoteApi()
  const rented = useHeroComputer()?.rented

  useEffect(() => {
    if (!api) return
    void api.status().then((s) => {
      setRemoteStatus(s)
      if (s.host) setHost(s.host)
      if (s.port) setPort(String(s.port))
    })
    void api.localCount().then(setLocal)
  }, [api])

  useEffect(() => {
    if (!api || status?.state !== 'online') return
    let stopped = false
    const refresh = () => void api.pendingPairs().then((items) => { if (!stopped) setRequests(items) }).catch(() => undefined)
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => { stopped = true; clearInterval(timer) }
  }, [api, status?.state])

  const paired = !!status && status.state !== 'off' && status.state !== 'not-paired'
  const l = line(status)

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(words(e))
    } finally {
      setBusy(false)
    }
  }

  const pair = () =>
    run(async () => {
      const s = await api!.pair({ host: host.trim(), port: Number(port) || 47861, code })
      setRemoteStatus(s)
      setCode('')
    })

  const setHome = (home: DotsHome) => run(async () => setRemoteStatus(await api!.setHome(home)))

  const forget = () =>
    run(async () => {
      await api!.forget()
      setRemoteStatus(await api!.status())
    })

  const move = () =>
    run(async () => {
      const r = await moveHeroesThere(ctl)
      setConfirm(false)
      setLocal(await api!.localCount())
      setRemoteStatus(await api!.status())
      setMoved(r.moved === 1 ? `Moved 1 ${DOT_NAME.dot}. It runs on your ${DOT_NAME.dots} computer now.` : `Moved ${r.moved} ${DOT_NAME.dots}. They run on your ${DOT_NAME.dots} computer now.`)
    })

  return (
    <Page
      title={DOT_NAME.Dots}
      description={`Your ${DOT_NAME.dots} can run on this Mac, or on an always-on computer of yours so they keep working while this Mac sleeps.${status?.ssh ? '' : ' Tinihero on this Mac and on your iPhone shows them either way.'}`}
    >
      {DOTS_COMPUTER_ENABLED && <Group footer={status?.ssh
        ? `Tinihero reaches your ${DOT_NAME.dots} computer through its own SSH sign-in. The iPhone app cannot reach it yet.`
        : `Tinihero reaches your ${DOT_NAME.dots} computer over Tailscale only, with a key made when you paired it.`}>
        <Row id="dots-home" icon={Server} label={`${DOT_NAME.Dots} run on`} hint={<StatusText ok={l.ok}>{l.text}</StatusText>}>
          <Segmented label={`${DOT_NAME.Dots} run on`} value={status?.home ?? 'mac'} options={homes()} disabled={busy || !paired} onChange={(v) => void setHome(v)} />
        </Row>
      </Group>}

      <Group title="Primary Bot">
        <Row id="dots-memory" icon={Import} label="Import memory" hint={primary ? `Add notes to ${primary.name}’s memory.` : `Create a ${DOT_NAME.Dot} to import its memory.`}>
          <input ref={memoryFile} type="file" accept=".json,.md,.txt" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (!file || !primary) return
            void run(async () => {
              if (file.size > 200_000) throw new Error('Choose a memory file under 200 KB.')
              const api = dotsApi()
              if (!api) throw new Error(`${DOT_NAME.Dots} are unavailable.`)
              await api.saveNote(primary.id, IMPORT_DOT_MEMORY, await file.text())
              ctl.showToast(`Memory imported to ${primary.name}.`)
            })
          }} />
          <Button disabled={busy || !primary} onClick={() => memoryFile.current?.click()}>Choose file</Button>
        </Row>
      </Group>

      {DOTS_COMPUTER_ENABLED && !paired && (
        <div data-setting="dots-pair">
          <Group title={`Your ${DOT_NAME.Dots} computer`}>
            <Row label="No computer yet, or one without Tailscale?" hint="Tinihero sets it up for you.">
              <Button tone="primary" onClick={() => { open('dots'); openDotsView({ kind: 'computer' }) }} data-dots-set-up>Set it up</Button>
            </Row>
          </Group>
          <Group title={`Pair your ${DOT_NAME.Dots} computer`}>
            <Row label={status?.request ? 'Waiting for approval' : 'Find it on Tailscale'}
              hint={status?.request ? `Approve ${status.request.name} on the ${DOT_NAME.Dots} computer. Request ${status.request.id}.` : `Approve from the ${DOT_NAME.Dots} computer or in Settings → ${DOT_NAME.Dots} on a paired Mac.`}>
              <Button data-dots-request-pair disabled={busy || !!status?.request}
                onClick={() => void run(async () => setRemoteStatus(await api!.requestPair()))}>
                {status?.request ? 'Request sent' : 'Pair it'}
              </Button>
            </Row>
          </Group>
          <Group title="Pair with a code" footer="A code from helm-dots pair works once, for 10 minutes.">
            <Row label="Address" hint="Its Tailscale address">
              <TextField value={host} onChange={(e) => setHost(e.target.value)} placeholder="100.x.y.z" spellCheck={false} className="w-[180px]" data-dots-host />
              <TextField value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} className="w-[80px]" aria-label="Port" data-dots-port />
            </Row>
            <Row label="Code">
              <TextField value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" inputMode="numeric" className="w-[120px] font-mono" data-dots-code />
              <Button tone="primary" disabled={busy || !host.trim() || code.length !== 6} onClick={() => void pair()} data-dots-pair>
                Pair
              </Button>
            </Row>
          </Group>
        </div>
      )}

      {DOTS_COMPUTER_ENABLED && paired && (
        <div data-setting="dots-move">
          <Group title={`Your ${DOT_NAME.dots} computer`}>
            {status?.state === 'online' && requests.map((r) => (
              <Row key={r.id} label={`Pair ${r.name}?`} hint={`Tailscale address ${r.address}`}>
                <Button tone="primary" data-dots-approve-pair={r.id} disabled={busy}
                  onClick={() => void run(async () => {
                    await api!.approvePair(r.id)
                    setRequests((list) => list.filter((item) => item.id !== r.id))
                  })}>
                  Approve
                </Button>
              </Row>
            ))}
            {local > 0 && (
              <Row
                icon={MonitorSmartphone}
                label={local === 1 ? `Move this Mac’s ${DOT_NAME.dot} there` : `Move this Mac’s ${local} ${DOT_NAME.dots} there`}
                hint={confirm ? `Their chats, notes and schedules go to your ${DOT_NAME.dots} computer and run there from now on. Their folders stay on this Mac.` : 'One click. Nothing is lost: their folders stay on this Mac.'}
              >
                {confirm ? (
                  <>
                    <Button tone="ghost" disabled={busy} onClick={() => setConfirm(false)}>
                      Cancel
                    </Button>
                    <Button tone="primary" disabled={busy || status?.state !== 'online'} onClick={() => void move()} data-dots-move-confirm>
                      Move
                    </Button>
                  </>
                ) : (
                  <Button tone="primary" disabled={busy || status?.state !== 'online'} onClick={() => setConfirm(true)} data-dots-move>
                    Move…
                  </Button>
                )}
              </Row>
            )}
            {moved && <div className="settings-row py-[14px] text-[13.5px] text-fg2" data-dots-moved>{moved}</div>}
            <Row label={`Forget this ${DOT_NAME.dots} computer`} hint={`${thisComputer()} shows its own ${DOT_NAME.dots} again. The ${DOT_NAME.dots} there keep running.${rented ? ` DigitalOcean keeps billing ${money(rented.monthly)} a month for ${rented.name} until you delete it on its own page.` : ''}`}>
              <Button tone="danger" disabled={busy} onClick={() => void forget()} data-dots-forget>
                Forget
              </Button>
            </Row>
          </Group>
        </div>
      )}

      {error && (
        <div className="mt-[10px] text-[13px] text-fg2" data-dots-error>
          <StatusText ok={false}>{error}</StatusText>
        </div>
      )}
    </Page>
  )
}
