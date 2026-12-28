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
  'approval.freshRequired': '请为此操作的完整内容单独批准一次。重新运行规则以获取新请求。',
  'approval.wrongApprover': '只有规则授权人可以批准其外部操作。',
  'approval.bodyTooLarge': '{kind} 内容超过 {limit} 个字符，无法完整展示以供审批，本次运行已拒绝。',
  'loop.externalPaused': '在 {seconds} 秒内收到超过 {limit} 次外部触发，已自动暂停。',
  'tool.activate': '请成员在自动化中核对规则并亲自开启。智能体不能开启规则或批准外部操作。',
  'tool.pause': '请成员先在自动化中关闭规则，智能体才能修改或删除它。',
  'tool.runDisabled': '此自动化处于关闭状态，需由成员开启后智能体才能运行。',
  'tool.runOutside': '包含 Orsus 外部操作的自动化不能由智能体直接运行。',
  'space.outside': '页面“{page}”不属于当前空间。',
  'space.ruleOutside': '该自动化属于另一个空间。',
  'reply.invalid': '请选择一个群组和一位群内智能体，仅保留一个拟稿步骤，权限上限为建议。',
  'reply.manual': '拟稿需要该群组中成员发出的原消息，请等待新消息。',
  'space.residentOutside': '目标智能体不属于当前空间。',
  'permission.fullNotAllowed': '只有本机所有者或空间管理者可以设置“完全访问”。请改用“帮我批准”，或请他们保存。',
  'card.title': '启用自动化“{name}”',
  'card.when': '时间：{when}',
  'card.who': '执行：{agent}',
  'card.what': '内容：{instruction}',
  'card.page': '写入页面：{page}',
  'card.also': '另外 {count} 个步骤',
  'card.asks': '权限：请求批准。读取、搜索和工作区内的操作直接进行，其余先问你。',
  'card.alone': '权限：帮我批准。日常操作直接进行，只有确实高风险的操作才问你。',
  'card.everyMinutes': '每 {minutes} 分钟',
  'card.daily': '每天 {time}',
  'card.weekly': '每周{days} {time}',
  'card.cron': '按 cron 表达式 {cron}',
  'card.event': '发生 {kind} 时',
  'card.days': '日一二三四五六',
} as const

/** Locale keys of the automations package. */
export type AutomationLocaleKey = keyof typeof automationsZh

/** English copy paired with {@link automationsZh}. */
export const automationsEn: Readonly<Record<AutomationLocaleKey, string>> = {
  'approval.title.http': '“{name}” wants to send a web request',
  'approval.title.mcp-call': '“{name}” wants to use a tool',
  'approval.title.a2a-call': '“{name}” wants to message another agent',
  'approval.title.app-call': '“{name}” wants to act in a connected app',
  'approval.freshRequired': 'Approve this exact operation once. Run the rule again for a new request.',
  'approval.wrongApprover': 'only the rule authorizer may approve its external action',
  'approval.bodyTooLarge': 'the {kind} content is longer than {limit} characters and cannot be shown in full for approval',
  'loop.externalPaused': 'paused automatically after {limit} outside triggers within {seconds} seconds',
  'tool.activate': 'Ask the member to review and turn on the rule in Automations. Agents cannot activate rules or approve external actions.',
  'tool.pause': 'Ask the member to turn off the rule in Automations before an agent changes or deletes it.',
  'tool.runDisabled': 'This automation is switched off. A member must switch it on before an agent runs it.',
  'tool.runOutside': 'An automation with an action outside Orsus cannot be run by an agent.',
  'space.outside': 'page \'{page}\' belongs to another Space',
  'space.ruleOutside': 'the rule belongs to another Space',
  'reply.invalid': 'Select a group and one of its agents. Keep one draft step with at most suggestion access.',
  'reply.manual': 'A reply draft needs an original message. Wait for a person to post in the selected group.',
  'space.residentOutside': 'the resident does not belong to this Space',
  'permission.fullNotAllowed': 'Only the owner of this computer or a manager of the Space can set Full access. Choose Approve for me, or ask them to save the rule.',
  'card.title': 'Turn on the automation “{name}”',
  'card.when': 'When: {when}',
  'card.who': 'Who: {agent}',
  'card.what': 'What: {instruction}',
  'card.page': 'Writes to page: {page}',
  'card.also': '{count} more steps',
  'card.asks': 'Permission: Ask for approval. Reading, searching, and work in the workspace run; it asks you about the rest.',
  'card.alone': 'Permission: Approve for me. Ordinary work runs; it asks you only about real high risk.',
  'card.everyMinutes': 'every {minutes} min',
  'card.daily': 'daily at {time}',
  'card.weekly': '{days} at {time}',
  'card.cron': 'cron {cron}',
  'card.event': 'when {kind} happens',
  'card.days': 'Sun,Mon,Tue,Wed,Thu,Fri,Sat',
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
