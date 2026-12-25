/** Space views Web dictionaries. */

/** Locale namespace owned by the Space views Web UI. */
export const NS = 'space-views'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'notice.title': '此视图不可用',
  'notice.body': '请在“插件”页面安装或启用能显示此视图的插件。已保存的视图保持不变。',
  'notice.open': '打开“插件”页面',
  'member.search': '搜索成员',
  'member.clearSearch': '清除搜索',
  'member.empty': '没有匹配的成员',
  'member.kind.human': '成员',
  'member.kind.agent': '智能体',
} satisfies Record<string, string>

/** Space views locale key union. */
export type SpaceViewsKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'notice.title': 'This view is unavailable',
  'notice.body': 'Install or enable a plugin that shows this view from the Plugins page. The saved view is unchanged.',
  'notice.open': 'Open Plugins',
  'member.search': 'Search members',
  'member.clearSearch': 'Clear search',
  'member.empty': 'No matching members',
  'member.kind.human': 'Person',
  'member.kind.agent': 'Agent',
} satisfies Record<SpaceViewsKey, string>
