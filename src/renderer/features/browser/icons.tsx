/** Thin line icons for the browser toolbar (20x20 grid, 1.5 stroke, drawn for Helm). */
import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function Icon({ size = 16, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

export const BackIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12.5 4.5 7 10l5.5 5.5" />
  </Icon>
)

export const ForwardIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7.5 4.5 13 10l-5.5 5.5" />
  </Icon>
)

export const ReloadIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15.6 10a5.6 5.6 0 1 1-1.64-3.96" />
    <path d="M14.3 3.2v3.1h-3.1" />
  </Icon>
)

export const StopIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />
  </Icon>
)

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m6 6 8 8M14 6l-8 8" />
  </Icon>
)

export const LockIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5" y="9" width="10" height="7.5" rx="1.75" />
    <path d="M7.25 9V7a2.75 2.75 0 0 1 5.5 0v2" />
  </Icon>
)

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="6.5" />
    <path d="M3.5 10h13M10 3.5c1.9 1.8 2.8 4 2.8 6.5s-.9 4.7-2.8 6.5c-1.9-1.8-2.8-4-2.8-6.5s.9-4.7 2.8-6.5Z" />
  </Icon>
)

export const LaptopIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="5" width="12" height="8" rx="1.25" />
    <path d="M2.5 15.5h15" />
  </Icon>
)

export const CompassIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="m12.9 7.1-1.7 4.1-4.1 1.7 1.7-4.1 4.1-1.7Z" />
  </Icon>
)

export const PlugIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7.5 3.5v3M12.5 3.5v3" />
    <path d="M5.5 6.5h9v2.25a4.5 4.5 0 0 1-9 0V6.5Z" />
    <path d="M10 13.25v3.25" />
  </Icon>
)

export const WarningIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8.7 3.9a1.5 1.5 0 0 1 2.6 0l5.6 9.8a1.5 1.5 0 0 1-1.3 2.3H4.4a1.5 1.5 0 0 1-1.3-2.3l5.6-9.8Z" />
    <path d="M10 8v3.25M10 13.6v.01" />
  </Icon>
)

export const DownloadOffIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 3.5v8M6.75 8.5 10 11.75 13.25 8.5" />
    <path d="M4 15.5h12" />
    <path d="m3.5 3.5 13 13" />
  </Icon>
)
