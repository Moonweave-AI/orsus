/** Minimal Lucide-geometry SVG icons shared by lab pages that need glyphs the icon set does not export. */
import type { ReactNode } from 'react'

/** Props of the shared lab icons. */
export interface StrokeIconProps {
  /** Width and height in pixels. */
  readonly size?: number
}

/** Props of {@link StrokeIcon}. */
export interface StrokeIconFrameProps {
  /** Width and height in pixels. */
  readonly size: number
  /** Stroke geometry drawn in a 24-unit view box. */
  readonly children: ReactNode
}

/**
 * Stroked 24-unit SVG frame of the lab icons.
 * @param props - pixel size and the stroke geometry.
 * @returns the decorative SVG element.
 */
export function StrokeIcon({ size, children }: StrokeIconFrameProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/**
 * Up arrow icon (`ArrowUp`).
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconArrowUp({ size = 16 }: StrokeIconProps): ReactNode {
  return <StrokeIcon size={size}><path vectorEffect="non-scaling-stroke" d="m5 12 7-7 7 7" /><path vectorEffect="non-scaling-stroke" d="M12 19V5" /></StrokeIcon>
}

/**
 * Down arrow icon (`ArrowDown`).
 * @param props - optional pixel size.
 * @returns the SVG icon.
 */
export function IconArrowDown({ size = 16 }: StrokeIconProps): ReactNode {
  return <StrokeIcon size={size}><path vectorEffect="non-scaling-stroke" d="M12 5v14" /><path vectorEffect="non-scaling-stroke" d="m19 12-7 7-7-7" /></StrokeIcon>
}
