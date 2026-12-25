/** Sidebar icons for the Customize and Automations entries. */
import type { ReactNode } from 'react'
import { conceptIcons } from '@moonweaveai/orsus-client-ui-primitives'

/** Props forwarded by the sidebar panel list slot. */
export interface SidebarGlyphProps {
  readonly size: number
}

/**
 * Sidebar icon for the Customize entry.
 * @param props - icon size supplied by the sidebar panel list.
 * @returns the rendered glyph.
 */
export function CustomizeIcon({ size }: SidebarGlyphProps): ReactNode {
  return <conceptIcons.plugin size={size} />
}

/**
 * Sidebar icon for the Automations entry.
 * @param props - icon size supplied by the sidebar panel list.
 * @returns the rendered glyph.
 */
export function AutomationsIcon({ size }: SidebarGlyphProps): ReactNode {
  return <conceptIcons.automation size={size} />
}
