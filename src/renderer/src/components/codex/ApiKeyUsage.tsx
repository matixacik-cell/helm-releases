import { providerGroup, usageKeys, usageKind, type BrainSetup } from '@shared/providers'

export function ApiKeyUsage({ setup }: { setup: BrainSetup | null }) {
  return usageKeys(setup).map(provider => (
    <section key={provider} data-usage-key={provider} className="flex items-center justify-between gap-2 px-1 py-2 text-[13px]">
      <span className="font-medium">{providerGroup(provider)}</span>
      <span className="text-fg3">{usageKind(setup, provider)}</span>
    </section>
  ))
}
