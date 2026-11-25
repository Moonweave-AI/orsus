/** Account activity views and Platform top-up confirmation copy. */
export const activityEn = {
  usageActivityEmpty: 'No recorded usage in this view.',
  usageWeeklyChart: 'Token usage by week',
  usageCumulativeChart: 'Recorded tokens by model',
  usageUnattributed: 'Usage without model attribution',
  usageRecordedScope: 'Totals cover the local Sessions included in this report.',
  topUpDialogTitle: 'Top up balance',
  topUpDialogDescription: 'Continue to the Cantilune Platform to view your top-up options.',
  topUpOpenBrowser: 'Open in browser',
  topUpOpenPlatform: 'Open Platform',
}

/** Simplified Chinese activity and top-up copy. */
export const activityZh: Record<keyof typeof activityEn, string> = {
  usageActivityEmpty: '这段时间暂无用量记录。',
  usageWeeklyChart: '每周 Token 用量',
  usageCumulativeChart: '按模型统计已记录的 Token',
  usageUnattributed: '未按模型归类的用量',
  usageRecordedScope: '累计总量来自本报告覆盖的本机会话。',
  topUpDialogTitle: '充值额度',
  topUpDialogDescription: '前往 Cantilune 平台查看可用的充值方式。',
  topUpOpenBrowser: '在浏览器中打开',
  topUpOpenPlatform: '打开平台',
}
