import { defineDict } from '../../i18n/index.ts'

defineDict('work', {
  'kpi.archivedN': '{n} archived', 'kpi.inReview': '{n} in review', 'kpi.ofScope': 'of all tasks', 'kpi.allClear': 'All on track', 'kpi.open': 'open', 'kpi.doneShort': 'done',
  'burn.title': 'Burn-up', 'burn.sub': 'Scope and completed tasks, last 21 days', 'burn.scope': 'Scope', 'burn.done': 'Completed',
  'mix.title': 'Task status', 'mix.sub': 'Across active projects', 'mix.total': 'Tasks',
  'ms.next': 'Next', 'band.people': '{n} people', 'wl.title': 'Workload', 'wl.sub': 'Open tasks per person', 'wl.n': '{n} open',
  'group.doneN': '{n} done', 'wip.meter': '{n} of {limit} slots used', 'board.running': 'An agent is running this task',
}, {
  'kpi.archivedN': '已归档 {n} 个', 'kpi.inReview': '{n} 个待评审', 'kpi.ofScope': '占全部任务', 'kpi.allClear': '全部正常', 'kpi.open': '进行中', 'kpi.doneShort': '已完成',
  'burn.title': '燃尽进度', 'burn.sub': '近 21 天的任务总量与完成数', 'burn.scope': '总量', 'burn.done': '已完成',
  'mix.title': '任务状态', 'mix.sub': '覆盖所有进行中的项目', 'mix.total': '任务',
  'ms.next': '下一个', 'band.people': '{n} 位成员', 'wl.title': '工作负载', 'wl.sub': '每人未完成任务', 'wl.n': '{n} 个未完成',
  'group.doneN': '已完成 {n} 个', 'wip.meter': '已占用 {n} / {limit} 个名额', 'board.running': '智能体正在执行此任务',
})

defineDict('work', { 'peek.props': 'Properties' }, { 'peek.props': '属性' })
defineDict('work', { openRun: 'Open session' }, { openRun: '打开会话' })
