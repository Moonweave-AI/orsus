/** Dictionaries of the "Allowed from now on" list in Settings. */

/** Locale namespace of the list. */
export const NS = 'allowed-answers'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'title': '以后都允许',
  'description': '你选择“以后同类都允许”的内容。移除后，Orsus 会重新询问。',
  'empty': '还没有。在批准卡片上选择“以后同类都允许”后，会显示在这里。',
  'loading': '正在读取…',
  'failed': '无法读取已保存的长期允许列表，请点击重试重新加载。',
  'retry': '重试',
  'forAgent': '智能体 {name}',
  'forFolder': '文件夹 {path}',
  'since': '{date} 起',
  'remove': '移除',
  'removeAria': '移除：{what}',
  'removed': '已移除，Orsus 会重新询问。',
  'removeFailed': '无法移除，请重试。',
} as const

/** Key of the list's dictionary. */
export type AllowedKey = keyof typeof zh

/** English dictionary. */
export const en: Record<AllowedKey, string> = {
  'title': 'Allowed from now on',
  'description': 'What you chose “Allow similar from now on” for. After you remove one, Orsus asks again.',
  'empty': 'Nothing yet. What you allow with “Allow similar from now on” on a request appears here.',
  'loading': 'Loading…',
  'failed': 'Could not load your saved allowances; press Try again to reload.',
  'retry': 'Try again',
  'forAgent': 'Agent {name}',
  'forFolder': 'Folder {path}',
  'since': 'since {date}',
  'remove': 'Remove',
  'removeAria': 'Remove: {what}',
  'removed': 'Removed. Orsus asks again.',
  'removeFailed': 'It could not be removed. Try again.',
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** "Allowed from now on" list copy. */
    'allowed-answers': AllowedKey
  }
}
