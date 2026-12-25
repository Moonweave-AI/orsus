/**
 * English and Simplified Chinese copy for human-facing automation notices, approval limits, and pause reasons.
 * @module @moonweaveai/orsus-experimental-automations/locales
 */

/** Localized English and Simplified Chinese text pair. */
export interface AutomationLocalText {
  readonly en: string
  readonly zh: string
}

/** Simplified Chinese copy and key source. */
export const automationsZh = {
  'approval.title.http': '“{name}”想发送一个网络请求',
  'approval.title.mcp-call': '“{name}”想使用一个工具',
  'approval.title.a2a-call': '“{name}”想给另一个智能体发消息',
  'approval.title.app-call': '“{name}”想在已连接的应用中执行操作',
  'approval.wrongApprover': '只有规则授权人可以批准其外部操作。',
  'approval.bodyTooLarge': '{kind} 内容超过 {limit} 个字符，无法完整展示以供审批，本次运行已拒绝。',
  'loop.externalPaused': '在 {seconds} 秒内收到超过 {limit} 次外部触发，已自动暂停。',
  'tool.runDisabled': '此自动化处于关闭状态，需由成员开启后智能体才能运行。',
  'tool.runOutside': '包含 Orsus 外部操作的自动化不能由智能体直接运行。',
  'space.outside': '页面“{page}”不属于当前空间。',
  'space.ruleOutside': '该自动化属于另一个空间。',
  'space.residentOutside': '目标智能体不属于当前空间。',
} as const

/** Locale keys of the automations package. */
export type AutomationLocaleKey = keyof typeof automationsZh

/** English copy paired with {@link automationsZh}. */
export const automationsEn: Readonly<Record<AutomationLocaleKey, string>> = {
  'approval.title.http': '“{name}” wants to send a web request',
  'approval.title.mcp-call': '“{name}” wants to use a tool',
  'approval.title.a2a-call': '“{name}” wants to message another agent',
  'approval.title.app-call': '“{name}” wants to act in a connected app',
  'approval.wrongApprover': 'only the rule authorizer may approve its external action',
  'approval.bodyTooLarge': 'the {kind} content is longer than {limit} characters and cannot be shown in full for approval',
  'loop.externalPaused': 'paused automatically after {limit} outside triggers within {seconds} seconds',
  'tool.runDisabled': 'This automation is switched off. A member must switch it on before an agent runs it.',
  'tool.runOutside': 'An automation with an action outside Orsus cannot be run by an agent.',
  'space.outside': 'page \'{page}\' belongs to another Space',
  'space.ruleOutside': 'the rule belongs to another Space',
  'space.residentOutside': 'the resident does not belong to this Space',
}

function interpolate(template: string, params: Readonly<Record<string, string>> | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, key: string) => params[key] ?? '')
}

/**
 * Format a bilingual automation message.
 * @param key - message key.
 * @param params - placeholder values.
 * @returns English and Simplified Chinese text.
 */
export function automationLocalText(
  key: AutomationLocaleKey,
  params?: Readonly<Record<string, string>>,
): AutomationLocalText {
  return {
    en: interpolate(automationsEn[key], params),
    zh: interpolate(automationsZh[key], params),
  }
}

/**
 * Format an automation message in one language (defaulting to English for Host receipts and stored rule fields).
 * @param key - message key.
 * @param params - placeholder values.
 * @param locale - target language (`'en'` or `'zh'`).
 * @returns formatted message string.
 */
export function automationMessage(
  key: AutomationLocaleKey,
  params?: Readonly<Record<string, string>>,
  locale: 'en' | 'zh' = 'en',
): string {
  return automationLocalText(key, params)[locale]
}
