import { defineDict } from '../../i18n/index.ts'

defineDict('auto', {
  'col.runs': 'Last 14 runs', 'tracker.norun': 'No run', 'tracker.label': 'Recent runs of {name}',
  'kpi.success': 'Success rate', 'kpi.failedN': '{n} failed this week', 'kpi.noFail': 'No failures this week', 'kpi.runs': 'Runs', 'kpi.last7': 'last 7 days', 'kpi.active': 'Active automations', 'kpi.approvals': 'Awaiting approval', 'kpi.approvalsBody': 'Agents are waiting for a human', 'kpi.approvalsNone': 'Nothing waiting',
}, {
  'col.runs': '最近 14 次运行', 'tracker.norun': '暂无运行', 'tracker.label': '{name} 的近期运行',
  'kpi.success': '成功率', 'kpi.failedN': '本周失败 {n} 次', 'kpi.noFail': '本周无失败', 'kpi.runs': '运行次数', 'kpi.last7': '近 7 天', 'kpi.active': '已开启的自动化', 'kpi.approvals': '待批准', 'kpi.approvalsBody': '智能体正在等待人工确认', 'kpi.approvalsNone': '没有待处理项',
})

defineDict('goals', {
  'kpi.progress': 'Average progress', 'kpi.progressBody': 'across {n} objectives', 'kpi.krs': 'Key results reached', 'kpi.krsBody': 'of all key results', 'kpi.risk': 'Need attention', 'kpi.riskBody': 'at risk or off track', 'kpi.next': 'Next deadline', 'kpi.days': 'days', 'kpi.nextBody': 'until the nearest objective ends',
}, {
  'kpi.progress': '平均进度', 'kpi.progressBody': '覆盖 {n} 个目标', 'kpi.krs': '已达成的关键结果', 'kpi.krsBody': '占全部关键结果', 'kpi.risk': '需要关注', 'kpi.riskBody': '有风险或已偏离', 'kpi.next': '最近截止', 'kpi.days': '天', 'kpi.nextBody': '距最近一个目标结束',
})
