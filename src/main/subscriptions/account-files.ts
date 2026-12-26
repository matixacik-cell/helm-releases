import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { homedir } from 'node:os'
import type { AccountProvider } from '@shared/subscription-accounts'
import { legacyAccountId } from './account-pool'

export interface CodexContinuation {
  account: string
  model: string | undefined
  session: string
  lastConfirmedTurn?: string
  requestSaved: boolean
}

/** Managed profiles have private auth and config. Only the vendor's conversation directory is shared. */
export class SubscriptionAccountFiles {
  constructor(private readonly userData: string, private readonly env: NodeJS.ProcessEnv) {}

  home(provider: AccountProvider, id: string): string {
    if (!/^[\w-]{1,128}$/.test(id)) throw new Error('Invalid subscription account.')
    if (id !== legacyAccountId(provider)) return join(this.userData, 'subscription-homes', provider, id)
    const home = this.env.HOME ?? this.env.USERPROFILE ?? homedir()
    if (provider === 'chatgpt') return this.env.CODEX_HOME ?? join(home, '.codex')
    if (provider === 'claude') return join(home, '.claude')
    return home
  }

  private shared(provider: AccountProvider): string {
    return join(this.userData, 'subscription-sessions', provider)
  }

  prepare(provider: AccountProvider, id: string): void {
    if (id === legacyAccountId(provider)) return
    const home = this.home(provider, id)
    mkdirSync(home, { recursive: true, mode: 0o700 })
    if (provider === 'chatgpt') {
      const file = join(home, 'config.toml')
      if (!existsSync(file)) writeFileSync(file, 'cli_auth_credentials_store = "file"\n', { mode: 0o600 })
    }
    const root = this.shared(provider)
    for (const folder of sessionFolders(provider)) {
      const at = join(home, folder)
      if (existsSync(at)) continue
      mkdirSync(dirname(at), { recursive: true, mode: 0o700 })
      mkdirSync(join(root, folder), { recursive: true, mode: 0o700 })
      symlinkSync(join(root, folder), at, 'junction')
    }
  }

  /**
   * Old installs keep their login and transcript in the vendor's default home. Copy only the
   * requested transcript when moving between that home and Helm's shared session directory.
   */
  sync(provider: AccountProvider, id: string, session: string | undefined, cwd: string, from?: string): string | undefined {
    if (!session || !/^[\w-]{1,128}$/.test(session)) return
    const legacy = legacyAccountId(provider)
    const to = id === legacy ? this.home(provider, legacy) : this.shared(provider)
    const other = id === legacy ? this.shared(provider) : this.home(provider, legacy)
    const target = locate(to, provider, session, cwd)
    if (from && (from === legacy) === (id === legacy)) return target
    const source = locate(other, provider, session, cwd)
    if (!source) return target
    if (target && statSync(target).mtimeMs >= statSync(source).mtimeMs) return target
    const file = target ?? join(to, relative(other, source))
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    copyFileSync(source, file)
    return file
  }

  session(provider: AccountProvider, id: string, session: string | undefined, cwd: string): string | undefined {
    if (!session || !/^[\w-]{1,128}$/.test(session)) return
    return locate(id === legacyAccountId(provider) ? this.home(provider, id) : this.shared(provider), provider, session, cwd)
  }

  codexContinuation(chatId: string): CodexContinuation | undefined {
    try { return JSON.parse(readFileSync(this.continuationPath(chatId), 'utf8')) } catch { return undefined }
  }

  saveCodexContinuation(chatId: string, value: CodexContinuation): void {
    const file = this.continuationPath(chatId)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.tmp`
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
    renameSync(temp, file)
  }

  clearCodexContinuation(chatId: string): void {
    rmSync(this.continuationPath(chatId), { force: true })
  }

  private continuationPath(chatId: string): string {
    if (!/^[\w-]{1,128}$/.test(chatId)) throw new Error('Invalid chat ID.')
    return join(this.userData, 'subscription-continuations', `${chatId}.json`)
  }
}

function sessionFolders(provider: AccountProvider): string[] {
  if (provider === 'claude') return ['projects']
  if (provider === 'chatgpt') return ['sessions', 'archived_sessions']
  return []
}

function locate(root: string, provider: AccountProvider, id: string, cwd: string): string | undefined {
  if (provider === 'claude') {
    const dir = join(root, 'projects')
    const project = cwd.replace(/[^a-zA-Z0-9]/g, '-')
    const byProject = join(dir, project, `${id}.jsonl`)
    if (existsSync(byProject)) return byProject
    // Claude may shorten a very long project name.
    return searchSession(dir, (name) => name === `${id}.jsonl`, 1)
  }
  if (provider === 'chatgpt') {
    for (const dir of sessionFolders(provider)) {
      const file = searchSession(join(root, dir), (name) => name.endsWith(`-${id}.jsonl`), 3)
      if (file) return file
    }
  }
  return undefined
}

function searchSession(dir: string, matches: (name: string) => boolean, depth: number): string | undefined {
  if (!existsSync(dir)) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isFile() && matches(entry.name)) return path
    if (entry.isDirectory() && depth > 0) {
      const nested = searchSession(path, matches, depth - 1)
      if (nested) return nested
    }
  }
  return undefined
}
