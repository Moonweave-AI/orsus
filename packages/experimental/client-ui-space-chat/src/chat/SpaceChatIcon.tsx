import { IconMessagesOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'

/**
 * Render the chat glyph at the size the sidebar asks for; the sidebar owns its accessible navigation label.
 * @param props - the sidebar's icon share: the requested edge and whether the panel is selected.
 * @returns decorative chat icon.
 */
export function SpaceChatIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconMessagesOutlineRegular size={size} />
}
