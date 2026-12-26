/** One login with a plan's official program: Settings, the welcome, the set-up chat and a refused login share it. */
import { useEffect, useState } from 'react'
import type { LoginId, SubscriptionProgress } from '@shared/subscriptions'
import { plainError } from '../components/settings/ProviderSettings'
import { useController } from '../state/controller'
import { enableClaudeLogin } from './claude-login'

export interface Login {
  busy: boolean
  progress: SubscriptionProgress | null
  error: string | null
  /** True = logged in. `again` = also when the program still says it is. */
  login: (again?: boolean) => Promise<boolean>
  cancel: () => void
  sendCode: (code: string) => void
}

export function useLogin(id: LoginId): Login {
  const ctl = useController()
  const { host } = ctl
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SubscriptionProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  // How it ended comes from the call itself, together with the button.
  useEffect(() => host.onSubscriptionProgress?.((p) => p.id === id && p.step !== 'error' && setProgress(p)), [host, id])
  return {
    busy, progress, error,
    login: async (again) => {
      setBusy(true)
      setError(null)
      setProgress(null)
      try {
        if (id === 'claude') await enableClaudeLogin(ctl)
        await (again ? host.connectSubscription?.(id, true) : host.connectSubscription?.(id))
        void ctl.refreshBrains()
        ctl.refreshHealth()
        return true
      } catch (e) {
        const why = plainError(e)
        if (why !== 'Stopped.') setError(why)
        return false
      } finally {
        setBusy(false)
      }
    },
    cancel: () => void host.cancelSubscription?.(id),
    sendCode: (code) => void host.sendLoginCode?.(code)
  }
}
