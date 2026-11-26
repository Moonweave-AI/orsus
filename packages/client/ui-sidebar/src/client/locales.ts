/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'session.new.label': '新建会话',
  'toggle.open': '展开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'group.personal': '协作与组织',
  'drawer.open': '打开导航',
  'drawer.more': '更多',
  'group.work': '团队功能',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'session.new.label': 'New session',
  'toggle.open': 'Expand sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'group.personal': 'Workspace',
  'drawer.open': 'Open navigation',
  'drawer.more': 'More',
  'group.work': 'Team features',
} satisfies Record<SidebarKey, string>
