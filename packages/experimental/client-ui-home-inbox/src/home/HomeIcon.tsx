import { IconHomeOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-sidebar/client'

/**
 * Render the checklist glyph at the size the sidebar asks for; the sidebar owns its accessible navigation label.
 * @param props - the sidebar's icon share: the requested edge and whether the panel is selected.
 * @returns decorative checklist icon.
 */
export function HomeIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconHomeOutlineRegular size={size} />
}
