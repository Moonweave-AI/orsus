/** `plan` namespace dictionaries (the composer plan chip's copy). */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'chip.label': '计划',
  'preview.title': '计划',
  'preview.reviewPending': '待评审',
  'preview.document': '计划 · Markdown',
  'preview.action': '打开',
  'preview.open': '在侧边栏打开计划',
  'preview.full': '查看全文',
  'preview.openNamed': '打开计划：{title}',
  'preview.loading': '正在读取计划…',
  'preview.failed': '无法读取计划',
  'preview.invalidAddress': '这份计划的链接无效，请从对话卡片重新打开',
  'preview.historyUnavailable': '暂时无法读取会话历史，请稍后重新打开计划',
  'preview.notFound': '未找到这份计划，请从对话中重新打开',
  'preview.readFailed': '暂时无法读取这份计划，请稍后重试',
  'preview.unavailable': '计划预览不可用',
  'preview.expired': '临时计划预览已失效，请从仍在等待审批的卡片重新打开。',
  'preview.expiredTitle': '预览已失效',
  'preview.emptyBody': '智能体提出的计划会显示在这里供你阅读。',
  'chip.on.aria': '计划模式已开启，按下关闭',
  'chip.off.aria': '开启计划模式',
  'chip.off.title': '点击开启计划模式（/plan）',
  'chip.enterFailed': '无法开启计划模式，请稍后重试',
  'chip.on.title': '计划模式已开启 — 点击关闭（/plan off）',
  'chip.exitFailed': '无法关闭计划模式，请稍后重试',
  'chip.dismissError': '关闭提示',
} satisfies Record<string, string>

/** The plan namespace key union. */
export type PlanKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'chip.label': 'Plan',
  'preview.title': 'Plan',
  'preview.reviewPending': 'Pending review',
  'preview.document': 'Plan · Markdown',
  'preview.action': 'Open',
  'preview.open': 'Open plan in sidebar',
  'preview.full': 'View full plan',
  'preview.openNamed': 'Open plan: {title}',
  'preview.loading': 'Loading plan…',
  'preview.failed': 'Could not load plan',
  'preview.invalidAddress': 'This plan link is invalid; reopen the plan from the conversation card.',
  'preview.historyUnavailable': 'Session history is unavailable right now; reopen the plan shortly.',
  'preview.notFound': 'This plan could not be found; reopen it from the conversation.',
  'preview.readFailed': 'Could not read this plan right now; try again shortly.',
  'preview.unavailable': 'Plan preview is unavailable',
  'preview.expired': 'This temporary plan preview has expired. Reopen it from the pending review card.',
  'preview.expiredTitle': 'This preview has expired',
  'preview.emptyBody': 'A plan the agent proposes is shown here for you to read.',
  'chip.on.aria': 'Plan mode on, press to turn off',
  'chip.off.aria': 'Turn on plan mode',
  'chip.off.title': 'Click to enter plan mode (/plan)',
  'chip.enterFailed': 'Could not turn on plan mode; try again.',
  'chip.on.title': 'Plan mode on — click to turn off (/plan off)',
  'chip.exitFailed': 'Could not turn off plan mode; try again.',
  'chip.dismissError': 'Dismiss notice',
} satisfies Record<PlanKey, string>
