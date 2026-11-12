import { IconArchiveOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'

/**
 * Render the archive glyph at the size the sidebar asks for. The sidebar owns the accessible name.
 * @param props - the sidebar's icon share. Only the requested edge is drawn.
 * @returns a decorative archive icon.
 */
export function InboxIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconArchiveOutlineRegular size={size} />
}
