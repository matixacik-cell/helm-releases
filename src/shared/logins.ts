export interface Login {
  id: string
  kind: 'site' | 'app'
  place: string
  username: string
  label: string
}

export const detailKinds = ['Full name', 'First name', 'Last name', 'Email', 'Phone', 'Street address', 'Address line 2', 'City', 'State', 'Postal code', 'Country', 'Company', 'Birthday', 'Other'] as const
export interface Detail {
  id: string
  kind: typeof detailKinds[number]
  label: string
  value: string
}

export type VaultRequest =
  | { action: 'list' | 'import' | 'trash' | 'forget' | 'app' | 'reset' }
  | { action: 'login'; login: Login; password: string }
  | { action: 'detail'; detail: Detail }
  | { action: 'delete'; id: string }

export interface VaultView {
  logins: Login[]
  details: Detail[]
  error?: string
  /** off: this Mac cannot encrypt. unreadable: the saved file was made on another Mac or is damaged. */
  storage?: 'off' | 'unreadable'
  bundleId?: string
  imported?: { added: number; existing: number; skipped: number }
}

/** What Helm's own sign-in box shows. The password goes from the box to the encrypted store and nowhere else. */
export interface LoginAsk {
  kind: Login['kind']
  place: string
  /** An app's name, or the site as it is. */
  name: string
  username: string
  /** The page turned the saved password down. */
  rejected?: boolean
  /** A saved site this address resembles without being it. */
  resembles?: string
}
export interface LoginBoxView extends LoginAsk { theme: 'dark' | 'light'; look: Record<string, string>; vars: Record<string, string> }
export interface LoginBoxApi {
  current(): Promise<LoginBoxView | null>
  save(username: string, password: string): Promise<{ error?: string }>
  close(): void
  size(height: number): void
}
export const LOGIN_BOX = { current: 'login-box:current', save: 'login-box:save', close: 'login-box:close', size: 'login-box:size' } as const

export { privateCommand } from './private-command'
