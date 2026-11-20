import { defineDict } from '../../i18n/index.ts'

defineDict('goalCard', { progress: 'Progress', noKr: 'No key results yet. Add one to start tracking.', checkIn: 'Check in', metric: 'From metric' },
  { progress: '进度', noKr: '还没有关键结果，添加一个开始跟踪。', checkIn: '更新进度', metric: '来自指标' })

defineDict('autoB', {
  if: 'if', pickAgent: 'an agent', asks: 'asks you first', auto: 'acts on its own', name: 'Name', namePh: 'For example, Weekly interview summary', type: 'Type', 'kind.schedule': 'Scheduled', 'kind.rule': 'Rule',
  'step.when': 'When', 'step.if': 'Only if', 'step.do': 'Do what', 'step.who': 'Which agent', optional: 'optional', at: 'Time', ifPhRule: 'For example, the amount is above $200', ifPhSchedule: 'For example, there are new interviews',
  action: 'Action', actionPh: 'Describe what the agent should do', channel: 'Where to report', postTo: 'Report to {c}', noChannel: 'Do not post anywhere', agent: 'Agent', approval: 'Ask me before it acts', approvalHelp: 'The agent prepares the work and waits in your Inbox until you approve.',
  'trigger.hourly': 'Every hour', 'trigger.daily': 'Every day', 'trigger.weekdays': 'Weekdays', 'trigger.weekly': 'Every Monday', 'trigger.monthly': 'Day 1 of each month',
  'trigger.task-review': 'A task enters review', 'trigger.kr-risk': 'A key result drops to at-risk', 'trigger.signal-urgent': 'An urgent signal arrives', 'trigger.run-failed': 'An agent run fails', 'trigger.refund-large': 'A refund request is above the limit',
  'dry.title': 'Dry run', 'dry.body': 'See what would happen with current data. Nothing is changed.', 'dry.run': 'Run a dry run', 'dry.ok': 'Would run {n} time(s)', 'dry.warn': 'Check before saving', 'dry.approval': 'It would wait for your approval first.', 'dry.noApproval': 'It would act without asking.', 'dry.took': 'Checked in {ms} ms',
  'err.name': 'Enter a name', 'err.action': 'Describe the action', 'err.who': 'Choose an agent',
}, {
  if: '如果', pickAgent: '某个智能体', asks: '先征求你的同意', auto: '自行执行', name: '名称', namePh: '例如：每周访谈综合', type: '类型', 'kind.schedule': '定时', 'kind.rule': '规则',
  'step.when': '何时', 'step.if': '仅当', 'step.do': '做什么', 'step.who': '哪个智能体', optional: '可选', at: '时间', ifPhRule: '例如：金额超过 200 美元', ifPhSchedule: '例如：有新的访谈记录',
  action: '操作', actionPh: '描述智能体应该做什么', channel: '汇报到', postTo: '汇报到 {c}', noChannel: '不发到任何地方', agent: '智能体', approval: '执行前先问我', approvalHelp: '智能体准备好工作后，会在你的收件箱里等待批准。',
  'trigger.hourly': '每小时', 'trigger.daily': '每天', 'trigger.weekdays': '工作日', 'trigger.weekly': '每周一', 'trigger.monthly': '每月 1 日',
  'trigger.task-review': '任务进入评审', 'trigger.kr-risk': '关键结果降为有风险', 'trigger.signal-urgent': '出现紧急信号', 'trigger.run-failed': '智能体运行失败', 'trigger.refund-large': '退款申请超过限额',
  'dry.title': '试运行', 'dry.body': '用当前数据预演会发生什么，不会改动任何内容。', 'dry.run': '开始试运行', 'dry.ok': '将会运行 {n} 次', 'dry.warn': '保存前请检查', 'dry.approval': '它会先等待你的批准。', 'dry.noApproval': '它不会询问就直接执行。', 'dry.took': '用时 {ms} 毫秒',
  'err.name': '请输入名称', 'err.action': '请描述操作内容', 'err.who': '请选择智能体',
})

defineDict('charts', {
  line: 'Line chart from {from} to {to}, peak {max}', bar: 'Bar chart with {n} bars, tallest {max}', donut: 'Donut chart with {n} parts, largest {top}', heat: 'Heatmap, peak {max}', total: 'Total', less: 'Less', more: 'More', peak: 'Peak {v}', week: 'W{n}',
}, {
  line: '折线图，从 {from} 到 {to}，峰值 {max}', bar: '柱状图，共 {n} 根，最高 {max}', donut: '环形图，共 {n} 部分，最大为{top}', heat: '热力图，峰值 {max}', total: '合计', less: '少', more: '多', peak: '峰值 {v}', week: '第{n}周',
})
