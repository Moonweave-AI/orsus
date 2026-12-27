/**
 * Shared app views consumed by `directory/AppPage.tsx` and the `connector_call` chat card: `ResultBlock`, `LiveViews`,
 * `DraftBlock`, `connectorToolView`, `readField`, and `tintOf`.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views
 */

export { ResultBlock, type ResultBlockProps } from './ResultBlock.tsx'
export { LIVE_MESSAGING_REFRESH_MS, LiveViews, type LiveViewsProps, type LiveViewsRemote, type RemoteAnswer } from './LiveViews.tsx'
export { DraftBlock, type DraftBlockProps } from './DraftBlock.tsx'
export {
  connectorToolView, ConnectorToolRow, type ConnectorToolBlockLike, type ConnectorToolRowProps,
} from './ConnectorToolView.tsx'
export { readField, safeResultUrl, tintOf, type AppTint, type JsonObject } from './fields.ts'
export {
  APP_VIEWS_NS, appViewsEn, appViewsZh, type AppViewsKey, type AppViewsT,
} from './locales.ts'
