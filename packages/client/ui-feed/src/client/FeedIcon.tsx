/** Feed navigation icon. */
import { IconClockOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
/** Render the navigation icon.
 * @param props - sidebar icon dimensions.
 * @returns decorative icon.
 */
export function FeedIcon({ size }: PropsRuntime<'sidebar.panellist'>) { return <IconClockOutlineRegular size={size} /> }
