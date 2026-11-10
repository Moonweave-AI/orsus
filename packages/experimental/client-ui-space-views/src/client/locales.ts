/** Space views Web dictionaries. */

/** Locale namespace owned by the Space views Web UI. */
export const NS = 'space-views'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'notice.title': '此视图不可用',
  'notice.body': '请在“插件”页面安装或启用能显示此视图的插件。已保存的视图保持不变。',
} satisfies Record<string, string>

/** Space views locale key union. */
export type SpaceViewsKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'notice.title': 'This view is unavailable',
  'notice.body': 'Install or enable a plugin that shows this view from the Plugins page. The saved view is unchanged.',
} satisfies Record<SpaceViewsKey, string>
