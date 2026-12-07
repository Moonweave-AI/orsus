/** Minimal Lucide-geometry SVG icons used by Goals that are not exported by ui-primitives. */
import type { ReactNode } from 'react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'

interface IconProps {
  readonly size?: number
}

/** Circle-dot icon (`CircleDot`) for active linked projects. @param props - optional pixel size. @returns the SVG icon. */
export function IconCircleDot({ size = 14 }: IconProps): ReactNode {
  return <lab.StrokeIcon size={size}>
    <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="10" />
    <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="1" />
  </lab.StrokeIcon>
}
