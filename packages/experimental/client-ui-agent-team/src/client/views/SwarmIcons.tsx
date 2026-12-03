/** Crisp vector icons for the Swarm sidebar destination and workbench controls. */

/** Props for the Swarm sidebar navigation glyph. */
export interface SwarmIconProps {
  /** Pixel box edge supplied by the sidebar navigation rail. */
  readonly size?: number
  /** Whether the Swarm destination is currently active. */
  readonly active?: boolean
  /** Optional className for layout alignment. */
  readonly className?: string
}

/**
 * Multi-node orchestration mesh icon for the primary sidebar `Swarm` destination
 * and the Session Header workbench trigger.
 * @param props - pixel size, active highlight, and optional class name.
 * @returns crisp inline SVG glyph.
 */
export function SwarmSidebarIcon({ size = 16, active = false, className }: SwarmIconProps) {
  const strokeWidth = active ? 1.85 : 1.5
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M10 5.5L5.2 13.4M10 5.5L14.8 13.4M6.8 14.5H13.2"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.7"
      />
      <circle
        cx="10"
        cy="4.5"
        r="2.4"
        fill={active ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={strokeWidth}
      />
      <circle
        cx="4.8"
        cy="14.5"
        r="2.1"
        fill={active ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={strokeWidth}
      />
      <circle
        cx="15.2"
        cy="14.5"
        r="2.1"
        fill={active ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={strokeWidth}
      />
    </svg>
  )
}
