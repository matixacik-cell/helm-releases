import type { Controller } from '../state/controller'

/** Claude runs on the plan's own login again (an old profile can still be set to a key). */
export async function enableClaudeLogin(ctl: Pick<Controller, 'state' | 'dispatch' | 'host'>): Promise<void> {
  const s = ctl.state.settings
  if (s.brains.claudeAuth === 'login') return
  const next = { ...s, brains: { ...s.brains, claudeAuth: 'login' as const } }
  ctl.dispatch({ type: 'settings/set', settings: next })
  await ctl.host.saveSettings?.(next)
}
