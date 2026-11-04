interface IconProps {
  className?: string
}

const FILLED = { viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true } as const
const STROKED = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
}

export function IconPlay({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <polygon points="7,4 20,12 7,20" />
    </svg>
  )
}

export function IconPause({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <rect x="6" y="4" width="4" height="16" />
      <rect x="14" y="4" width="4" height="16" />
    </svg>
  )
}

export function IconStepBack({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <rect x="4" y="4" width="2.5" height="16" />
      <polygon points="19,4 8,12 19,20" />
    </svg>
  )
}

export function IconStepForward({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <polygon points="5,4 16,12 5,20" />
      <rect x="17.5" y="4" width="2.5" height="16" />
    </svg>
  )
}

export function IconSkipStart({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <rect x="3" y="4" width="2.2" height="16" />
      <polygon points="12,4 4.2,12 12,20" />
      <polygon points="20,4 12.2,12 20,20" />
    </svg>
  )
}

export function IconSkipEnd({ className }: IconProps) {
  return (
    <svg className={className} {...FILLED}>
      <rect x="18.8" y="4" width="2.2" height="16" />
      <polygon points="12,4 19.8,12 12,20" />
      <polygon points="4,4 11.8,12 4,20" />
    </svg>
  )
}

export function IconRotate({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <polyline points="3,4 3,9 8,9" />
    </svg>
  )
}

export function IconZoomIn({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <circle cx="10" cy="10" r="7" />
      <line x1="21" y1="21" x2="15.5" y2="15.5" />
      <line x1="10" y1="7" x2="10" y2="13" />
      <line x1="7" y1="10" x2="13" y2="10" />
    </svg>
  )
}

export function IconZoomOut({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <circle cx="10" cy="10" r="7" />
      <line x1="21" y1="21" x2="15.5" y2="15.5" />
      <line x1="7" y1="10" x2="13" y2="10" />
    </svg>
  )
}

export function IconFit({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
    </svg>
  )
}

export function IconSun({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <circle cx="12" cy="12" r="4.5" />
      <path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8 6 18M18 6l1.8-1.8" />
    </svg>
  )
}

export function IconMoon({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
    </svg>
  )
}

export function IconPath({ className }: IconProps) {
  return (
    <svg className={className} {...STROKED}>
      <circle cx="5" cy="18" r="1.6" fill="currentColor" />
      <circle cx="19" cy="6" r="1.6" fill="currentColor" />
      <path d="M5 18C9 18 8 8 19 6" />
    </svg>
  )
}
