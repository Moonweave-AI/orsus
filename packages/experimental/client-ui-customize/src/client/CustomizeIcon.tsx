/** Sidebar glyph of the Customize page. */

import { IconPluginPinwheelOutlineRegular, IconSettingsOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'

/**
 * Render the plugin glyph at the size the sidebar asks for; the sidebar owns its accessible navigation label.
 * @param props - the sidebar's icon share: the requested edge.
 * @returns decorative icon.
 */
export function CustomizeIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconPluginPinwheelOutlineRegular size={size} />
}

/**
 * Render the settings glyph at the size the sidebar asks for.
 * @param props - the sidebar's icon share: the requested edge.
 * @returns decorative icon.
 */
export function SettingsIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconSettingsOutlineRegular size={size} />
}
