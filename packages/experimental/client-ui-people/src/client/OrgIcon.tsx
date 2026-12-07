/** Sidebar glyph of the organization page. */

import { IconNetworkOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'

/**
 * Render the network glyph at the size the sidebar asks for; the sidebar owns its accessible navigation label.
 * @param props - the sidebar's icon share: the requested edge.
 * @returns decorative icon.
 */
export function OrgIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconNetworkOutlineRegular size={size} />
}
