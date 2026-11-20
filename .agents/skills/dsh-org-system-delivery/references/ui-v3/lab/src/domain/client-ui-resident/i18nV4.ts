/** v4 additions to the `resident` namespace: hero, activity charts and tab panel copy. */
import { defineDict } from '../../i18n/index.ts'

defineDict('resident', {
  'hero.budget': 'Budget used', 'hero.budgetCaption': '{spent} of {budget}', 'hero.joined': 'Joined {when}', 'hero.owner': 'Role', 'hero.circle': 'Circle', 'hero.autonomy': 'Autonomy',
  'activity.title': 'Activity', 'activity.sub': 'Tasks finished per day, last 13 weeks', 'activity.tasks': '{n} tasks', 'activity.total': '{n} tasks in 13 weeks',
  'cost.title': 'Daily spend', 'cost.sub': 'Last 30 days, this agent only', 'cost.series': 'Spend',
  'runs.title': 'Recent runs', 'runs.sub': 'One bar per day, last 30 days', 'runs.ok': 'Accepted', 'runs.warn': 'Needed edits', 'runs.down': 'Rejected', 'runs.none': 'Not started',
  'runs.rate': '{n}% accepted', 'tabs.panel': 'Details', 'stat.spark': 'last 14 days',
}, {
  'hero.budget': '预算使用', 'hero.budgetCaption': '{spent} / {budget}', 'hero.joined': '{when}加入', 'hero.owner': '岗位', 'hero.circle': '圈子', 'hero.autonomy': '自主程度',
  'activity.title': '活跃度', 'activity.sub': '最近 13 周每天完成的任务', 'activity.tasks': '{n} 项任务', 'activity.total': '13 周共 {n} 项任务',
  'cost.title': '每日开销', 'cost.sub': '最近 30 天，仅此智能体', 'cost.series': '开销',
  'runs.title': '最近的运行', 'runs.sub': '每天一格，最近 30 天', 'runs.ok': '已采纳', 'runs.warn': '需要修改', 'runs.down': '被驳回', 'runs.none': '尚未开始',
  'runs.rate': '{n}% 被采纳', 'tabs.panel': '详情', 'stat.spark': '最近 14 天',
})
