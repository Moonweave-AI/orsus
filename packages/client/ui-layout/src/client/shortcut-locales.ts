/** Layout command labels. */
export const zh = {
  toggle: '展开／收起左侧栏',
  'drawer.label': '导航',
  'drawer.close': '关闭导航',
  'trail.back': '返回',
  'trail.label': '导航路径',
  'trail.unavailable': '无法返回到此位置',
  'trail.source': '当前页面',
  'trail.conversation': '会话',
  'connection.offline': '连接已断开，仍可查看已经加载的内容',
  'connection.reconnecting': '正在重新连接 Host…',
  'connection.retry': '重新连接',
}
/** English labels for the same layout commands. */
export const en: Record<keyof typeof zh, string> = {
  toggle: 'Toggle left sidebar',
  'drawer.label': 'Navigation',
  'drawer.close': 'Close navigation',
  'trail.back': 'Back',
  'trail.label': 'Navigation path',
  'trail.unavailable': 'Could not return to this location',
  'trail.source': 'Current page',
  'trail.conversation': 'Conversation',
  'connection.offline': 'Connection lost. You can still view loaded content.',
  'connection.reconnecting': 'Reconnecting to Host…',
  'connection.retry': 'Reconnect',
}
