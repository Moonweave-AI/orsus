import { IconFolderKanbanOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'

/**
 * Render the Projects and tasks global-navigation glyph.
 * @param props - size selected by the sidebar.
 * @returns the folder icon.
 */
export function WorkIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconFolderKanbanOutlineRegular size={size} />
}
