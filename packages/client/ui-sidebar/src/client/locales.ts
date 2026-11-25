/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'session.new.label': '新建会话',
  'toggle.open': '展开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'group.personal': '个人',
  'group.automation': '自动化',
  'drawer.open': '打开导航',
  'drawer.more': '更多',
  'group.organization': '组织',
  'group.work': '工作',
  'group.insights': '洞察',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'session.new.label': 'New session',
  'toggle.open': 'Expand sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'group.personal': 'Personal',
  'group.automation': 'Automation',
  'drawer.open': 'Open navigation',
  'drawer.more': 'More',
  'group.organization': 'Organization',
  'group.work': 'Work',
  'group.insights': 'Insights',
} satisfies Record<SidebarKey, string>
