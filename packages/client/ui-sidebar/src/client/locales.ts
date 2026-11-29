/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'session.new.label': '新建会话',
  'toggle.open': '展开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'nav.customize': '自定义',
  'drawer.open': '打开导航',
  'drawer.more': '更多',
  'favorites.label': '收藏',
  'favorites.toggle': '展开或收起收藏',
  'favorites.pin': '收藏当前页面',
  'favorites.unpin': '取消收藏',
  'recent.label': '最近',
  'recent.toggle': '展开或收起最近',
  'recent.clear': '清除最近记录',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'session.new.label': 'New session',
  'toggle.open': 'Expand sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'nav.customize': 'Customize',
  'drawer.open': 'Open navigation',
  'drawer.more': 'More',
  'favorites.label': 'Favorites',
  'favorites.toggle': 'Expand or collapse Favorites',
  'favorites.pin': 'Pin this page',
  'favorites.unpin': 'Unpin',
  'recent.label': 'Recent',
  'recent.toggle': 'Expand or collapse Recent',
  'recent.clear': 'Clear recent',
} satisfies Record<SidebarKey, string>
