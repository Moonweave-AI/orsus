/** Locale-owned copy for MCP app cards. */

/** Dictionary namespace for this plugin. */
export const NS = 'mcpApps'

/** English copy and key source. */
export const en = {
  title: 'App from {server}',
  frameTitle: 'Interactive app from {server}',
  loading: 'Loading app',
  loadFailed: 'The app could not be loaded.',
  retry: 'Retry',
}

/** Locale dictionary key union. */
export type McpAppsKey = keyof typeof en

/** Chinese copy. */
export const zh: Record<McpAppsKey, string> = {
  title: '来自 {server} 的应用',
  frameTitle: '来自 {server} 的交互式应用',
  loading: '正在加载应用',
  loadFailed: '无法加载该应用',
  retry: '重试',
}
