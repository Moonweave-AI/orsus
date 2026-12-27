/** English and Chinese copy for shared UI primitives. */

/** Simplified Chinese copy and key source. */
export const uiPrimitivesZh = {
  'diff.showLongLine': '显示剩余 {n} 个字符',
  'diff.bidiBadge': '<U+{code}>',
  'gone.agent': '已删除的智能体',
  'gone.person': '已离开的成员',
  'gone.item': '已删除的内容',
  'gone.task': '已删除的任务',
  'gone.subagent': '子智能体',
  'gone.topic': '未命名主题',
  'gone.goal': '未命名目标',
  'unnamed.item': '未命名内容',
  'unnamed.member': '未命名成员',
} as const

/** Message keys of this dictionary. */
export type UiPrimitivesKey = keyof typeof uiPrimitivesZh

/** English copy. */
export const uiPrimitivesEn = {
  'diff.showLongLine': 'Show {n} more characters',
  'diff.bidiBadge': '<U+{code}>',
  'gone.agent': 'Deleted agent',
  'gone.person': 'Former member',
  'gone.item': 'Deleted item',
  'gone.task': 'Deleted task',
  'gone.subagent': 'Subagent',
  'gone.topic': 'Unnamed topic',
  'gone.goal': 'Untitled goal',
  'unnamed.item': 'Untitled item',
  'unnamed.member': 'Unnamed member',
} as const satisfies Record<UiPrimitivesKey, string>

/**
 * Format one localized primitive message for the active document language or a caller hint.
 * @param key - Dictionary key.
 * @param params - Named placeholder replacements.
 * @param hint - Optional already-localized caller string used to match Chinese or English.
 * @returns Localized message text.
 */
export function formatUiPrimitiveText(
  key: UiPrimitivesKey,
  params?: Readonly<Record<string, string>>,
  hint?: string,
): string {
  const docLang = typeof document !== 'undefined' ? document.documentElement.lang.trim().toLowerCase() : ''
  const useZh = hint !== undefined
    ? /[\u3400-\u9fff]/u.test(hint)
    : docLang !== ''
      ? docLang.startsWith('zh')
      : typeof navigator !== 'undefined' && typeof navigator.language === 'string' && navigator.language.toLowerCase().startsWith('zh')
  const table = useZh ? uiPrimitivesZh : uiPrimitivesEn
  let out: string = table[key]
  if (params !== undefined) {
    for (const [name, val] of Object.entries(params)) {
      out = out.replace(`{${name}}`, val)
    }
  }
  return out
}
