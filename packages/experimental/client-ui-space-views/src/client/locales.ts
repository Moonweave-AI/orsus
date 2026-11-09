/** Space views Web dictionaries. */

/** Locale namespace owned by the Space views Web UI. */
export const NS = 'space-views'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'notice.title': '无法显示此视图',
  'notice.provided': '“{kind}”视图由插件 {plugin} 提供，但当前没有可用的渲染器。请在“插件”页面安装或启用它。已保存的视图配置保持不变',
  'notice.unprovided': '没有已安装的插件能显示“{kind}”视图。请在“插件”页面安装或启用能显示它的插件。已保存的视图配置保持不变',
} satisfies Record<string, string>

/** Space views locale key union. */
export type SpaceViewsKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'notice.title': 'This view cannot be shown',
  'notice.provided': 'Views of kind "{kind}" come from {plugin}, which has no renderer available. Install or enable it from the Plugins page. The saved view is unchanged.',
  'notice.unprovided': 'No installed plugin shows views of kind "{kind}". The saved view is unchanged.',
} satisfies Record<SpaceViewsKey, string>
