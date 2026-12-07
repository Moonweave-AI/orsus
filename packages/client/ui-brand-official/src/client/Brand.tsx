import { CantiluneMark } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SidebarBrandMarkOwnerProps } from '@moonweaveai/cantilune-client-ui-sidebar/client'

/**
 * Render the Cantilune mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the Cantilune mark.
 */
export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <CantiluneMark size={size} />
}
