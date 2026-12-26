/**
 * "Control your Chrome", main-process entry: the bridge runs only while the switch in Settings >
 * Browser is on; the runner answers Helm's browser commands in Chrome (startBrowser routes them
 * here while the switch is on). See src/shared/chrome.ts.
 */
import type { ChromeStatus } from '@shared/chrome'
import { ChromeBridge } from './bridge'
import { ChromeRunner } from './runner'
import { EXTENSION_ID, chromeLinkConfig, prepareExtension } from './setup'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export { ChromeRunner } from './runner'
export { EXTENSION_ID } from './setup'

export interface ChromeControlOptions {
  userData: string
  /** The shipped extension folder (src/main/chrome/extension, unpacked from the asar). */
  source: string
  /** The page agent's source (the built-in browser's own, src/main/browser/page-agent.js). */
  pageAgent: string
  enabled: () => boolean
  onStatus: (s: ChromeStatus) => void
}

export class ChromeControl {
  readonly runner: ChromeRunner
  private bridge: ChromeBridge | undefined

  constructor(private readonly o: ChromeControlOptions) {
    // The link the runner sees follows whatever bridge runs now (none while the switch is off).
    const bridge = () => this.bridge
    this.runner = new ChromeRunner({
      get connected() { return bridge()?.connected ?? false },
      get isStopped() { return bridge()?.isStopped ?? false },
      request: (op, args, timeoutMs) => {
        const b = bridge()
        return b ? b.request(op, args, timeoutMs) : Promise.reject(new Error('NOT_CONNECTED'))
      }
    })
  }

  /** Commands go to Chrome (not the built-in panel) while the switch is on. */
  get active(): boolean {
    return this.o.enabled()
  }

  private get dir(): string {
    return join(this.o.userData, 'chrome-extension')
  }

  status(): ChromeStatus {
    const link = this.bridge?.status() ?? { state: 'off' as const }
    return {
      enabled: this.o.enabled(),
      ...link,
      ...(!this.o.enabled() ? { state: 'off' as const } : {}),
      ...(existsSync(join(this.dir, 'manifest.json')) ? { extensionDir: this.dir } : {})
    }
  }

  private changed(): void {
    this.o.onStatus(this.status())
  }

  /** Start or stop the bridge to match the switch (on start, and after every settings change). */
  async apply(): Promise<void> {
    if (this.o.enabled() && !this.bridge) {
      const config = chromeLinkConfig(this.o.userData)
      const bridge = new ChromeBridge({ extensionId: EXTENSION_ID, secret: config.secret, port: config.port, onStatus: () => this.changed() })
      this.bridge = bridge
      await bridge.start().catch(() => undefined)
      // A user copy made by an older Helm gets the current files (same port and secret).
      if (existsSync(join(this.dir, 'manifest.json'))) this.writeCopy()
    } else if (!this.o.enabled() && this.bridge) {
      const bridge = this.bridge
      this.bridge = undefined
      this.runner.forget()
      await bridge.stop()
    }
    this.changed()
  }

  private writeCopy(): string {
    return prepareExtension({ userData: this.o.userData, source: this.o.source, pageAgent: this.o.pageAgent, config: chromeLinkConfig(this.o.userData) })
  }

  /** Settings > Browser > Show extension folder: the user's copy, written fresh. */
  showExtension(): string {
    const dir = this.writeCopy()
    this.changed()
    return dir
  }

  setStopped(stopped: boolean): void {
    this.bridge?.setStopped(stopped)
    if (stopped) this.runner.forget()
    this.changed()
  }

  async dispose(): Promise<void> {
    await this.bridge?.stop()
    this.bridge = undefined
  }
}
