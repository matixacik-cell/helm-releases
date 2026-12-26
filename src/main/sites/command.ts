/**
 * The command that starts a site's dev server on a given port. Electron-free.
 * Every framework gets its own port flag; "phone" adds its listen-on-the-Wi-Fi flag
 * (the `-H 0.0.0.0` style). BROWSER=none stops servers from popping the user's browser open.
 */
import type { PackageManager, SiteInfo } from '../../shared/sites'

export interface DevCommand {
  command: string
  args: string[]
  /** Added to the child's env. */
  env: Record<string, string>
}

const ALL = '0.0.0.0'

/** The framework's own flags for port + host. */
export function frameworkArgs(site: Pick<SiteInfo, 'framework'>, port: number, phone: boolean): string[] {
  const p = String(port)
  switch (site.framework) {
    case 'next':
      return ['-p', p, ...(phone ? ['-H', ALL] : [])]
    case 'gatsby':
      return ['-p', p, ...(phone ? ['-H', ALL] : [])]
    case 'vite':
    case 'sveltekit':
    case 'remix':
      return ['--port', p, '--strictPort', ...(phone ? ['--host', ALL] : [])]
    case 'astro':
    case 'nuxt':
    case 'angular':
    case 'vue-cli':
    case 'parcel':
      return ['--port', p, ...(phone ? ['--host', ALL] : [])]
    default:
      // Create React App and plain Node servers read PORT / HOST from the env.
      return []
  }
}

/** `npm run dev -- …`; pnpm, yarn and bun pass extra args on without `--`. */
export function runScript(pm: PackageManager, script: string, extra: string[], windows: boolean): { command: string; args: string[] } {
  const bin = windows && pm !== 'bun' ? `${pm}.cmd` : pm
  if (pm === 'npm') return { command: bin, args: ['run', script, ...(extra.length ? ['--', ...extra] : [])] }
  return { command: bin, args: ['run', script, ...extra] }
}

export function devCommand(site: SiteInfo, port: number, phone: boolean, windows = process.platform === 'win32'): DevCommand {
  if (!site.script) throw new Error(`${site.name} has no dev script`)
  const { command, args } = runScript(site.packageManager ?? 'npm', site.script, frameworkArgs(site, port, phone), windows)
  return {
    command,
    args,
    env: {
      PORT: String(port),
      ...(phone ? { HOST: ALL } : {}),
      BROWSER: 'none',
      NODE_ENV: 'development'
    }
  }
}

export function installCommand(pm: PackageManager, windows = process.platform === 'win32'): { command: string; args: string[] } {
  return { command: windows && pm !== 'bun' ? `${pm}.cmd` : pm, args: ['install'] }
}

/** A localhost URL a dev server printed ("Local: http://localhost:5174/"), or null. */
export function urlInLog(line: string): { port: number } | null {
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/.exec(line)
  if (!m?.[1]) return null
  const port = Number(m[1])
  return port > 0 && port < 65536 ? { port } : null
}

/** Strip terminal colours and cursor codes from a log line. */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007|\u001b[()][A-Z0-9]|\r/g, '')
}
