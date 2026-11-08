/** Package that renders each kind this package's plugins deliver; absent kinds have no known provider. */
export const VIEW_KIND_PROVIDERS: Readonly<Record<string, string>> = {
  list: '@moonweaveai/dsh-experimental-client-ui-space-views',
  board: '@moonweaveai/dsh-experimental-client-ui-space-views',
  gantt: '@moonweaveai/dsh-experimental-client-ui-space-views',
  calendar: '@moonweaveai/dsh-experimental-client-ui-space-views',
  workload: '@moonweaveai/dsh-experimental-client-ui-space-views',
  form: '@moonweaveai/dsh-experimental-client-ui-space-views',
  activity: '@moonweaveai/dsh-experimental-client-ui-space-views',
}
