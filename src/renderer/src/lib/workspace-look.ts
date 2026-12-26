import type { HelmSettings } from '@shared/settings'

export function workspaceLook(appearance: HelmSettings['appearance']): boolean {
  return appearance.layout === 'codex' && appearance.look === 'codex'
}
