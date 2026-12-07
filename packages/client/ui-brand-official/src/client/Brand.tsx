import { OrsusMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { SidebarBrandMarkOwnerProps } from '@moonweaveai/orsus-client-ui-sidebar/client'

/**
 * Render the Orsus mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the Orsus mark.
 */
export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <OrsusMark size={size} />
}
