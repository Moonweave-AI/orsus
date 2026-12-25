/** Locale bundles for the web-search provider's settings page. */

import type { SettingsFormLabels } from '@moonweaveai/orsus-client-ui-primitives'

/** Locale keys the page renders. */
export type WebSearchSettingsLocaleKey =
  | 'title' | 'description'
  | 'baseUrl' | 'baseUrlHint'
  | 'overridden' | 'reset' | 'readOnly' | 'unavailable' | 'unavailableTitle'
  | 'save' | 'saving' | 'saveFailed' | 'invalid'

/** English copy. */
export const en: Record<WebSearchSettingsLocaleKey, string> = {
  title: 'Web search',
  description: 'Set the SearXNG instance address.',
  baseUrl: 'Search server address',
  baseUrlHint: 'A SearXNG server with JSON results turned on, such as http://127.0.0.1:8080. Leave blank to use the default.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailableTitle: 'These settings are not available',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
  invalid: 'Enter an address, or leave blank to use the default.',
}

/** Simplified Chinese copy. */
export const zh: Record<WebSearchSettingsLocaleKey, string> = {
  title: '网页搜索',
  description: '设置 SearXNG 的实例地址。',
  baseUrl: '搜索服务器地址',
  baseUrlHint: '已开启 JSON 结果的 SearXNG 服务器，例如 http://127.0.0.1:8080。留空使用默认值。',
  overridden: '已覆盖',
  reset: '恢复默认',
  readOnly: '本部署的设置为只读。',
  unavailableTitle: '这些设置暂时不可用',
  unavailable: '该插件当前未加载，暂时无法配置。',
  save: '保存',
  saving: '保存中…',
  saveFailed: '本部署没有接受这些值，已保留供你修改。',
  invalid: '请填地址；留空表示使用默认值。',
}

/**
 * The form frame's copy, read from this page's dictionary.
 * @param t - the page's locale reader.
 * @returns the labels the shared settings form renders.
 */
export function formLabels(t: (key: WebSearchSettingsLocaleKey) => string): SettingsFormLabels {
  return {
    readOnly: t('readOnly'),
    unavailableTitle: t('unavailableTitle'),
    unavailable: t('unavailable'),
    save: t('save'),
    saving: t('saving'),
    saveFailed: t('saveFailed'),
  }
}
