/** The icon of the Agent cluster destination, taken from the product's concept icons. */

import { conceptIcons } from '@moonweaveai/orsus-client-ui-primitives'

/** Props for the sidebar and header icon of the Agent cluster. */
export interface SwarmIconProps {
  /** Pixel box edge supplied by the place that shows the icon. */
  readonly size?: number
  /** Whether the destination is current; the surrounding row carries that state. */
  readonly active?: boolean
  /** Optional class for layout alignment. */
  readonly className?: string
}

/**
 * Render the Agent cluster icon.
 * @param props - pixel size and optional class.
 * @returns the decorative icon.
 */
export function SwarmSidebarIcon({ size = 16, className }: SwarmIconProps) {
  return <conceptIcons.cluster size={size} {...(className === undefined ? {} : { className })} />
}
