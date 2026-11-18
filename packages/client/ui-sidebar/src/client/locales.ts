/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'session.new': '新会话',
  'session.new.label': '新建会话',
  'toggle.open': '打开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'group.personal': '个人',
  'group.automation': '自动化与目标',
  'split.label': '调整导航与工作区高度',
  'group.organization': '组织',
  'group.work': '工作',
  'group.insights': '洞察',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'session.new': 'New Session',
  'session.new.label': 'New session',
  'toggle.open': 'Open sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'group.personal': 'Personal',
  'group.automation': 'Automation & goals',
  'split.label': 'Resize navigation and workspaces',
  'group.organization': 'Organization',
  'group.work': 'Work',
  'group.insights': 'Insights',
} satisfies Record<SidebarKey, string>
