/**
 * Shared Host/Client English and Chinese dictionary for localized review cards and post-approval steering prompts.
 * Zero browser or Cordis slot dependencies so both `tsconfig.host.json` and `tsconfig.client.json` compile it.
 * @module @moonweaveai/orsus-client-ui-screen-bar/locales
 */

/** Supported languages for Host-formatted review cards. */
export type ScreenBarHostLocaleId = 'en' | 'zh'

/** Chinese review-card and Host-prompt copy (canonical key set). */
export const hostReviewZh = {
  'review.sendTargetInApp': '在 {app} 中点击「{target}」发送',
  'review.sendInApp': '在 {app} 中发送',
  'review.sendGeneric': '发送内容',
  'review.deleteTargetInApp': '在 {app} 中删除「{target}」',
  'review.deleteInApp': '在 {app} 中删除',
  'review.deleteGeneric': '删除项目',
  'review.payInApp': '在 {app} 中完成付款',
  'review.payGeneric': '完成付款',
  'review.installInApp': '在 {app} 中安装',
  'review.installGeneric': '安装软件',
  'review.signInApp': '登录 {app}',
  'review.signInGeneric': '使用登录凭据',
  'review.clickTargetInApp': '在 {app} 中点击「{target}」',
  'review.clickTarget': '点击「{target}」',
  'review.clickInApp': '在 {app} 中点击',
  'review.clickGeneric': '点击屏幕控件',
  'review.typeTargetInApp': '在 {app} 的「{target}」中输入',
  'review.typeInApp': '在 {app} 中输入文字',
  'review.typeGeneric': '输入文字',
  'review.pressKeyInApp': '在 {app} 中按下 {target}',
  'review.pressInApp': '在 {app} 中按下快捷键',
  'review.pressGeneric': '按下快捷键',
  'review.useTargetInApp': '在 {app} 中操作「{target}」',
  'review.useInApp': '操作 {app}',
  'review.useGeneric': '执行屏幕操作',
  'review.untrustedRecipient': '收件人来自不受信任的页面',
  'review.runCommand': '运行命令',
  'review.editFile': '修改文件',
  'review.deleteFile': '删除文件',
  'review.allowInternet': '允许访问网络',
  'review.allowTool': '允许执行 {tool}',
  'review.allowOnce': '允许一次',
  'review.decline': '拒绝',
  'review.allowAllAppsSession': '本次会话允许所有应用',
  'review.alwaysAllowApp': '始终允许 {app}',
  'review.approvePlan': '批准计划',
  'review.declinePlan': '退回修改',
  'review.reviewPlan': '审阅计划',
  'review.questionGeneric': '需要你的回答',
  'review.thisApp': '此应用',
  'review.controlApp': '允许操作 {app}？',
  'review.requestedByDelegate': '来自子代理：{delegate}',
  'host.askAgainPrompt': '目标窗口在批准后发生了变化，请重新查看当前屏幕并再次请求确认。',
} as const

/** Closed union of Host review dictionary keys. */
export type ScreenBarHostReviewKey = keyof typeof hostReviewZh

/** English review-card and Host-prompt copy matching {@link hostReviewZh}. */
export const hostReviewEn: Record<ScreenBarHostReviewKey, string> = {
  'review.sendTargetInApp': 'Click “{target}” in {app}',
  'review.sendInApp': 'Send in {app}',
  'review.sendGeneric': 'Send message',
  'review.deleteTargetInApp': 'Delete “{target}” in {app}',
  'review.deleteInApp': 'Delete in {app}',
  'review.deleteGeneric': 'Delete item',
  'review.payInApp': 'Complete payment in {app}',
  'review.payGeneric': 'Complete payment',
  'review.installInApp': 'Install in {app}',
  'review.installGeneric': 'Install software',
  'review.signInApp': 'Sign in to {app}',
  'review.signInGeneric': 'Use sign-in credentials',
  'review.clickTargetInApp': 'Click “{target}” in {app}',
  'review.clickTarget': 'Click “{target}”',
  'review.clickInApp': 'Click in {app}',
  'review.clickGeneric': 'Click on screen',
  'review.typeTargetInApp': 'Type into “{target}” in {app}',
  'review.typeInApp': 'Type in {app}',
  'review.typeGeneric': 'Type text',
  'review.pressKeyInApp': 'Press {target} in {app}',
  'review.pressInApp': 'Press shortcut in {app}',
  'review.pressGeneric': 'Press shortcut',
  'review.useTargetInApp': 'Use “{target}” in {app}',
  'review.useInApp': 'Use {app}',
  'review.useGeneric': 'Perform screen action',
  'review.untrustedRecipient': 'Recipient came from an untrusted page',
  'review.runCommand': 'Run a command',
  'review.editFile': 'Edit a file',
  'review.deleteFile': 'Delete a file',
  'review.allowInternet': 'Allow internet access',
  'review.allowTool': 'Allow {tool}',
  'review.allowOnce': 'Allow once',
  'review.decline': 'Decline',
  'review.allowAllAppsSession': 'Allow all apps for this session',
  'review.alwaysAllowApp': 'Always allow {app}',
  'review.approvePlan': 'Approve plan',
  'review.declinePlan': 'Decline',
  'review.reviewPlan': 'Review plan',
  'review.questionGeneric': 'Question from Orsus',
  'review.thisApp': 'this app',
  'review.controlApp': 'Let Orsus control {app}?',
  'review.requestedByDelegate': 'Requested by {delegate}',
  'host.askAgainPrompt': 'The target window changed after approval; inspect the current screen again and ask for confirmation before acting.',
}

/** Interpolation parameters for {@link translateHostReview}. */
export type HostReviewTranslateParams = Readonly<Record<string, string | number>>

/**
 * Translate one Host review-card or post-approval prompt key in `en` or `zh`.
 * @param locale - Active bar language (`'en'` or `'zh'`).
 * @param key - Dictionary key from {@link ScreenBarHostReviewKey}.
 * @param params - Optional `{token}` interpolation values.
 * @returns Localized string.
 */
export function translateHostReview(
  locale: ScreenBarHostLocaleId,
  key: ScreenBarHostReviewKey,
  params?: HostReviewTranslateParams,
): string {
  const table = locale === 'zh' ? hostReviewZh : hostReviewEn
  const template = table[key]
  if (params === undefined) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}
