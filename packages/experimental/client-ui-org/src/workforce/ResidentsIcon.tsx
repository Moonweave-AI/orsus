import { IconAgentPresetOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'

/**
 * Render the agent glyph at the size the sidebar asks for; the sidebar owns its accessible navigation label.
 * @param props - the sidebar's icon share: the requested edge and whether the panel is selected.
 * @returns decorative agent icon.
 */
export function ResidentsIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconAgentPresetOutlineRegular size={size} />
}
