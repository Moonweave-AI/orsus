/** Minimal Lucide-geometry SVG icons used by Goals that are not exported by ui-primitives. */
import type { ReactNode } from 'react'

interface IconProps {
  readonly size?: number
}

function svg(size: number, children: ReactNode): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/** Up arrow icon (`ArrowUp`). @param props - optional pixel size. @returns the SVG icon. */
export function IconArrowUp({ size = 16 }: IconProps): ReactNode {
  return svg(size, <><path vectorEffect="non-scaling-stroke" d="m5 12 7-7 7 7" /><path vectorEffect="non-scaling-stroke" d="M12 19V5" /></>)
}

/** Down arrow icon (`ArrowDown`). @param props - optional pixel size. @returns the SVG icon. */
export function IconArrowDown({ size = 16 }: IconProps): ReactNode {
  return svg(size, <><path vectorEffect="non-scaling-stroke" d="M12 5v14" /><path vectorEffect="non-scaling-stroke" d="m19 12-7 7-7-7" /></>)
}

/** Circle-dot icon (`CircleDot`) for active linked projects. @param props - optional pixel size. @returns the SVG icon. */
export function IconCircleDot({ size = 14 }: IconProps): ReactNode {
  return svg(size, <>
    <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="10" />
    <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="1" />
  </>)
}
