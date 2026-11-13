/** Space workload view Web dictionaries. */

/** Locale namespace owned by the Space workload view. */
export const WORKLOAD_NS = 'space-workload'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'workload.label': '负载视图',
  'workload.invalid': '此负载视图缺少容量、时间范围或成员配置',
  'workload.loading': '正在加载负载',
  'workload.error': '无法加载负载数据',
  'workload.retry': '重试',
  'workload.summary': '{people} 位成员，{agents} 个智能体',
  'workload.window.week': '按周',
  'workload.window.month': '按月',
  'workload.people': '成员工时',
  'workload.agents': '智能体',
  'workload.peopleEmpty': '此时间范围内没有成员。',
  'workload.agentsEmpty': '没有智能体。',
  'workload.hours': '{planned} / {capacity} 小时',
  'workload.hoursNoCapacity': '{planned} 小时，未设置容量',
  'workload.hoursMeter': '{name}：工时占容量',
  'workload.budget': '预算',
  'workload.budgetValue': '今日已用 {used} / {limit}{unit}',
  'workload.budgetNoLimit': '今日已用 {used}{unit}，未设置每日预算',
  'workload.budgetMeter': '{name}：今日预算使用',
  'workload.concurrency': '并发',
  'workload.concurrencyValue': '运行中 {running} / {max}',
  'workload.concurrencyNoLimit': '运行中 {running}，未设置并发上限',
  'workload.concurrencyMeter': '{name}：并发使用',
  'workload.percent': '{percent}%',
  'workload.over': '超出容量',
  'workload.overPercent': '{percent}% 超出容量',
  'workload.within': '在容量内',
} satisfies Record<string, string>

/** Space workload view locale key union. */
export type SpaceWorkloadKey = keyof typeof zh

/** English dictionary checked against the Chinese key set. */
export const en = {
  'workload.label': 'Workload view',
  'workload.invalid': 'This workload view is missing its capacity, window, or member configuration.',
  'workload.loading': 'Loading workload',
  'workload.error': 'The workload data could not be loaded.',
  'workload.retry': 'Retry',
  'workload.summary': '{people} people, {agents} agents',
  'workload.window.week': 'Per week',
  'workload.window.month': 'Per month',
  'workload.people': 'People by hours',
  'workload.agents': 'Agents',
  'workload.peopleEmpty': 'No people in this window.',
  'workload.agentsEmpty': 'No agents.',
  'workload.hours': '{planned} of {capacity} hours',
  'workload.hoursNoCapacity': '{planned} hours, no capacity set',
  'workload.hoursMeter': '{name}: hours against capacity',
  'workload.budget': 'Budget',
  'workload.budgetValue': '{used} of {limit}{unit} used today',
  'workload.budgetNoLimit': '{used}{unit} used today, no daily budget set',
  'workload.budgetMeter': '{name}: daily budget used',
  'workload.concurrency': 'Concurrency',
  'workload.concurrencyValue': '{running} of {max} running',
  'workload.concurrencyNoLimit': '{running} running, no concurrency limit set',
  'workload.concurrencyMeter': '{name}: concurrency used',
  'workload.percent': '{percent}%',
  'workload.over': 'Over capacity',
  'workload.overPercent': '{percent}% Over capacity',
  'workload.within': 'Within capacity',
} satisfies Record<SpaceWorkloadKey, string>
