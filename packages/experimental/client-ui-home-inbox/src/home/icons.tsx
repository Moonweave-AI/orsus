/** Minimal Lucide-geometry SVG icons used by Home that are not exported by ui-primitives. */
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

/** Visible eye icon (`Eye`). @param props - optional pixel size. @returns the SVG icon. */
export function IconEye({ size = 16 }: IconProps): ReactNode {
  return svg(size, <>
    <path vectorEffect="non-scaling-stroke" d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="3" />
  </>)
}

/** Hidden eye-off icon (`EyeOff`). @param props - optional pixel size. @returns the SVG icon. */
export function IconEyeOff({ size = 16 }: IconProps): ReactNode {
  return svg(size, <>
    <path vectorEffect="non-scaling-stroke" d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
    <path vectorEffect="non-scaling-stroke" d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
    <path vectorEffect="non-scaling-stroke" d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
    <path vectorEffect="non-scaling-stroke" d="m2 2 20 20" />
  </>)
}

/** Counter-clockwise reset arrow icon (`RotateCcw`). @param props - optional pixel size. @returns the SVG icon. */
export function IconRotateCcw({ size = 16 }: IconProps): ReactNode {
  return svg(size, <>
    <path vectorEffect="non-scaling-stroke" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path vectorEffect="non-scaling-stroke" d="M3 3v5h5" />
  </>)
}
