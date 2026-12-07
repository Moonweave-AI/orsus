/** Feed reader presented within its normal Plugins card. */
import type { PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-plugin-manager/client'
import { FeedPage, type FeedPageProps } from './FeedPage.tsx'

/**
 * Render the member summary or the existing account and feed controls.
 * @param props - Plugins view, locale, and the Feed registration's callbacks.
 * @returns Localized summary or the Feed reader.
 */
export function FeedPluginPage(props: PropsRuntime<'plugins.item'> & FeedPageProps) {
  return props.view === 'summary' ? props.t('pluginSummary') : <FeedPage {...props} />
}
