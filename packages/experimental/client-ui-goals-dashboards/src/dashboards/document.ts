/**
 * The Space ledger's dashboard card documents, as the Host half of this plugin reads and writes them.
 * The page `kind` stays `content`. `mediaType` is `DASHBOARD_MEDIA_TYPE`.
 * This is not the saved database view kind `dashboard`, which still stores no `config`.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/dashboards/document
 */

export {
  DASHBOARD_MEDIA_TYPE, DASHBOARD_TASK_STATUSES, DEFAULT_DASHBOARD_LIMITS, DashboardDocumentError,
  parseDashboardDocument, serializeDashboardDocument,
} from '@moonweaveai/dsh-space'
export type {
  DashboardCard, DashboardChartSource, DashboardDocument, DashboardLimits, DashboardMetricSource, DashboardTaskStatus,
} from '@moonweaveai/dsh-space'
