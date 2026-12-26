/** Main's wiring of the Heroes' own computer: IPC, this computer's subscriptions and keys, where the program file is. */
import type { IpcMain } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiKeyProvider } from '@shared/api-key-providers'
import { HERO_COMPUTER_IPC, SERVER_SUBSCRIPTIONS, type HeroComputerState, type ServerSubscriptionId } from '@shared/hero-computer'
import { providerInfo, type ProviderId } from '@shared/providers'
import { subscriptionInfo } from '@shared/subscriptions'
import type { Brains } from '../brains'
import { DIGITALOCEAN_CLIENT_ID, RENTING_OPEN } from './client-id'
import { HeroComputer, type HeroComputerDeps } from './service'

export interface HeroComputerWiring extends Pick<HeroComputerDeps, 'storage' | 'owner' | 'openUrl' | 'log' | 'remote'> {
  ipcMain: IpcMain
  userData: string
  push(channel: string, payload: unknown): void
  brains: Brains
  /** Where the packaged app keeps its files, or null in a checkout. */
  resources: string | null
  appPath: string
  /** Hidden test runs only: a fake DigitalOcean on this computer. */
  test: boolean
}

export function startHeroComputer(w: HeroComputerWiring): HeroComputer {
  const loopback = (v: string | undefined): string | undefined => (w.test && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(v ?? '') ? v : undefined)
  const fake = loopback(process.env.HELM_TEST_DIGITALOCEAN)
  // Hidden runs never open the real keychain: their keys go to a file the test names (and throws away).
  const vault = w.test ? process.env.HELM_TEST_HERO_VAULT : undefined
  const service = new HeroComputer({
    file: join(w.userData, 'hero-computer.json'),
    storage: vault
      ? async () => ({ available: () => true, read: () => (existsSync(vault) ? JSON.parse(readFileSync(vault, 'utf8')) as object : {}), write: (d: object) => writeFileSync(vault, JSON.stringify(d), { mode: 0o600 }) })
      : w.storage,
    owner: w.owner, openUrl: w.openUrl, log: w.log, remote: w.remote,
    archive: () => {
      const file = w.resources ? join(w.resources, 'heroes-computer.tgz') : join(w.appPath, 'out', 'heroes-computer.tgz')
      return existsSync(file) ? file : null
    },
    push: (s: HeroComputerState) => w.push(HERO_COMPUTER_IPC.changed, s),
    clientId: fake ? 'fake-client' : RENTING_OPEN ? DIGITALOCEAN_CLIENT_ID : '',
    ...(fake ? { digitalocean: { api: fake, oauth: fake }, sshPort: Number(process.env.HELM_TEST_SSH_PORT) || 22 } : {}),
    subscriptions: async () => {
      const setup = await w.brains.setup()
      const on = (id: ServerSubscriptionId): boolean => (id === 'claude' ? setup.claude.loggedIn : setup.subscriptions?.[id]?.connected === true)
      return SERVER_SUBSCRIPTIONS.filter(on).map((id) => ({ id, label: id === 'claude' ? 'Claude' : (subscriptionInfo(id)?.label ?? id) }))
    },
    // A maker's plan key is for a person at work, never for automatic runs (MAKER_PLANS), and his own server's
    // address may not even be reachable from there: only the makers' plain API keys are offered.
    keys: () => Object.entries(w.brains.keyTails()).flatMap(([id, tail]) => (apiKeyProvider(id) && providerInfo(id as ProviderId) ? [{ id, label: apiKeyProvider(id)!.label, tail: tail ?? '' }] : [])),
    keyValue: (id) => (apiKeyProvider(id) ? w.brains.key(id as ProviderId) : undefined)
  })
  w.ipcMain.handle(HERO_COMPUTER_IPC.state, () => service.state())
  w.ipcMain.handle(HERO_COMPUTER_IPC.act, (_e, action: unknown) => service.act(action))
  return service
}
