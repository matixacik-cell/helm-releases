import { HelmLogo } from './HelmLogo'

export function AppMark({ size = 24, className }: { size?: number | string; className?: string }) {
  return <HelmLogo size={size} className={className} />
}
