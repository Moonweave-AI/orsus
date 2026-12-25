/** Terminal glyph for sidebar tab titles and the switcher under a terminal. */
import type { ReactNode } from 'react'
import { conceptIcons } from '@moonweaveai/orsus-client-ui-primitives'

/**
 * Render the terminal icon in the surrounding text color.
 * @param props - drawn size in pixels.
 * @returns a decorative line glyph.
 */
export function TerminalIcon({ size = 16 }: { readonly size?: number }): ReactNode {
  return <conceptIcons.terminal size={size} />
}
