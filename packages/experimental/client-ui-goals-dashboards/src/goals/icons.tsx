/** Minimal Lucide-geometry stroke icons used by Goals that ui-primitives does not export. */
import type { ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'

interface IconProps {
  readonly size?: number
}

/**
 * Circle-dot icon (`CircleDot`) for active linked projects.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconCircleDot({ size = 14 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="1" />
    </kit.StrokeIcon>
  )
}

/**
 * Horizontal chain-link icon (`Link2`) for linking a project.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconLink({ size = 14 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <line x1="8" x2="16" y1="12" y2="12" />
    </kit.StrokeIcon>
  )
}

/**
 * Minus line icon (`Minus`) for the key result number stepper.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconMinus({ size = 16 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <line x1="5" y1="12" x2="19" y2="12" />
    </kit.StrokeIcon>
  )
}

/**
 * Rocket icon (`Rocket`) for launch and delivery goals.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconRocket({ size = 18 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z" />
      <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z" />
      <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
      <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
    </kit.StrokeIcon>
  )
}

/**
 * Credit-card icon (`CreditCard`) for finance and revenue goals.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconCreditCard({ size = 18 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <line x1="2" y1="10" x2="22" y2="10" />
    </kit.StrokeIcon>
  )
}

/**
 * Lightning bolt icon (`Zap`) for key result count summaries.
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconZap({ size = 14 }: IconProps): ReactNode {
  return (
    <kit.StrokeIcon size={size}>
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14Z" />
    </kit.StrokeIcon>
  )
}
