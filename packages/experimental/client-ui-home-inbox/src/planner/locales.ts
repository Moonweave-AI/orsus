/** Planner page Web dictionaries. */

/** Locale namespace owned by the Planner page. */
export const NS = 'planner'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'panel': '规划',
  'pluginSummary': '按日或按周把任务放进时间块，并查看智能体的预算和并发。',
  'page.loading': '正在加载规划',
  'page.retry': '重试',
  'page.refresh': '刷新',
  'page.previous': '上一页',
  'page.next': '下一页',
  'mode.group': '视图',
  'mode.day': '日',
  'mode.week': '周',
  'properties.missing': '先配置开始和结束两个日期属性，才能把任务放进时间块',
  'unscheduled.title': '未安排',
  'unscheduled.empty': '没有未安排的任务',
  'schedule.empty': '这段时间没有任务',
  'slot.label': '{time}',
  'task.time': '{start}–{end}',
  'lanes.title': '智能体容量',
  'lanes.empty': '没有你可以查看的智能体',
  'lanes.threads': '{open}/{limit}',
  'lanes.threadsOpen': '{open}',
  'budget.label': '今日预算',
  'budget.used': '{spent}/{limit}',
  'budget.usedOnly': '{spent}',
  'budget.tokens': '{limit}',
  'error.unauthenticated': '请先以空间成员身份登录',
  'error.generic': '无法加载规划，请稍后重试',
  'error.invalid': '这个时间块无法保存',
  'error.place': '{message}',
  'error.confirm': '空间要求先确认，时间块还没有写入',
} satisfies Record<string, string>

/** Planner page locale key union. */
export type PlannerKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'panel': 'Planner',
  'pluginSummary': 'Place tasks into time blocks by day or week, and see agent budget and concurrency.',
  'page.loading': 'Loading Planner',
  'page.retry': 'Retry',
  'page.refresh': 'Refresh',
  'page.previous': 'Previous',
  'page.next': 'Next',
  'mode.group': 'View',
  'mode.day': 'Day',
  'mode.week': 'Week',
  'properties.missing': 'Set the start and end date properties before placing a task.',
  'unscheduled.title': 'Unscheduled',
  'unscheduled.empty': 'No unscheduled tasks.',
  'schedule.empty': 'Nothing is scheduled in this range.',
  'slot.label': '{time}',
  'task.time': '{start}–{end}',
  'lanes.title': 'Agent capacity',
  'lanes.empty': 'No agents you can view.',
  'lanes.threads': '{open}/{limit}',
  'lanes.threadsOpen': '{open}',
  'budget.label': 'Budget today',
  'budget.used': '{spent}/{limit}',
  'budget.usedOnly': '{spent}',
  'budget.tokens': '{limit}',
  'error.unauthenticated': 'Sign in as a Space member first.',
  'error.generic': 'Could not load Planner. Try again later',
  'error.invalid': 'This time block could not be saved.',
  'error.place': '{message}',
  'error.confirm': 'Space asked for confirmation, so the time block was not stored.',
} satisfies Record<PlannerKey, string>
