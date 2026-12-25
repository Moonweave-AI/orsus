/** Sidebar glyph of the Automations entry. */
import type { ReactNode } from 'react'
import { IconClockOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'

/**
 * Sidebar icon for the Automations entry.
 * @param props - icon size supplied by the sidebar panel list.
 * @returns the decorative glyph.
 */
export function AutomationsIcon({ size }: { readonly size: number }): ReactNode {
  return <IconClockOutlineRegular size={size} />
}
