/** v4 additions to the `org` namespace: chart legend and distribution, directory views, workforce pipeline. en/zh parity is enforced by the type. */
import { defineDict } from '../../i18n/index.ts'

defineDict('org', {
  canvasHint: 'Drag to pan, scroll to move, Ctrl or Cmd with scroll to zoom. With the chart focused, arrow keys pan, plus and minus zoom, 0 fits.', minimap: 'Overview map',
  'dist.holders': 'Who holds the roles', 'dist.holdersSub': 'Roles by holder type', 'dist.spend': 'Agent spend by circle', 'dist.spendSub': 'This month, rolled up with sub-circles',
  'stat.holdersMix': '{people} people · {agents} agents', 'stat.allFilled': 'All roles filled',
  legend: 'Chart legend', 'legend.beat': 'Heartbeat',
  // directory
  'dir.view': 'Layout', 'dir.cards': 'Cards', 'dir.table': 'Table', 'dir.everyone': 'Everyone', 'dir.people': 'People', 'dir.agents': 'Agents', 'dir.onlineNow': '{n} online now', 'dir.working': '{n} working', 'dir.onProbation': '{n} on probation',
  'dir.spend': 'Agent spend', 'dir.spendOf': 'of {n} budget', 'dir.col.name': 'Name', 'dir.col.kind': 'Type', 'dir.col.circles': 'Circles', 'dir.col.status': 'Status', 'dir.col.active': 'Last active', 'dir.col.spend': 'Spend',
  'dir.model': 'Model', 'dir.owner': 'Owner', 'dir.admin': 'Admin', 'dir.filters': 'Filters', 'dir.heartbeat': 'Heartbeat {when}', 'dir.results': '{n} shown', 'members.active': 'Active',
  // workforce
  'wf.funnel': 'Hiring pipeline', 'wf.funnelSub': 'Agents moving from requisition to a permanent seat', 'wf.stage.requested': 'Requested', 'wf.stage.approved': 'Approved', 'wf.stage.probation': 'On probation', 'wf.stage.active': 'Active',
  'wf.needsEmpty': 'Nothing is waiting for you', 'wf.needsEmptyBody': 'Decisions on requisitions, probation and offboarding show up here.', 'wf.board.empty': 'Nothing here', 'wf.requisitionOpen': 'Open requisition',
  'wf.card.budget': '{n} / month', 'wf.prob.radar': 'Scorecard', 'wf.prob.daysLeft': '{n} days left', 'wf.prob.score': 'Score', 'wf.off.steps': '{done} of {total} steps', 'wf.stage.title': 'Pipeline stage',
  'prob.hero': 'Review summary', 'prob.dayOf': 'Day {n} of {total}', 'prob.testsTitle': 'Hidden tests', 'prob.avgScore': 'Average',
  'off.stepOf': 'Step {n} of {total}', 'off.stepHint.who': 'Pick the agent and see what depends on it.', 'off.stepHint.reason': 'Tell the owner why.', 'off.stepHint.handoff': 'Choose who inherits the work.', 'off.stepHint.review': 'Check everything, then propose.',
}, {
  canvasHint: '拖动画布平移，滚动可移动视图，按住 Ctrl 或 Cmd 并滚动可缩放。聚焦图后，方向键平移，加减号缩放，0 适应窗口。', minimap: '缩略图',
  'dist.holders': '岗位由谁担任', 'dist.holdersSub': '按任职者类型统计岗位', 'dist.spend': '各圈子的智能体开销', 'dist.spendSub': '本月，含子圈子汇总',
  'stat.holdersMix': '{people} 位成员 · {agents} 个智能体', 'stat.allFilled': '岗位已全部任职',
  legend: '图例', 'legend.beat': '心跳',
  'dir.view': '布局', 'dir.cards': '卡片', 'dir.table': '表格', 'dir.everyone': '所有人', 'dir.people': '成员', 'dir.agents': '智能体', 'dir.onlineNow': '{n} 位在线', 'dir.working': '{n} 个工作中', 'dir.onProbation': '{n} 个试用中',
  'dir.spend': '智能体开销', 'dir.spendOf': '预算 {n}', 'dir.col.name': '名称', 'dir.col.kind': '类型', 'dir.col.circles': '圈子', 'dir.col.status': '状态', 'dir.col.active': '最近活跃', 'dir.col.spend': '开销',
  'dir.model': '模型', 'dir.owner': '所有者', 'dir.admin': '管理员', 'dir.filters': '筛选', 'dir.heartbeat': '{when}心跳', 'dir.results': '显示 {n} 项', 'members.active': '在岗',
  'wf.funnel': '招聘漏斗', 'wf.funnelSub': '智能体从需求单走到长期编制', 'wf.stage.requested': '已提需求', 'wf.stage.approved': '已批准', 'wf.stage.probation': '试用期', 'wf.stage.active': '在岗',
  'wf.needsEmpty': '暂时没有等你处理的事', 'wf.needsEmptyBody': '需求单、试用期与下线的决定会出现在这里。', 'wf.board.empty': '这里还没有内容', 'wf.requisitionOpen': '打开需求单',
  'wf.card.budget': '{n} / 月', 'wf.prob.radar': '评分卡', 'wf.prob.daysLeft': '还剩 {n} 天', 'wf.prob.score': '得分', 'wf.off.steps': '已完成 {done}/{total} 步', 'wf.stage.title': '流程阶段',
  'prob.hero': '评审概览', 'prob.dayOf': '第 {n} 天，共 {total} 天', 'prob.testsTitle': '隐藏测试', 'prob.avgScore': '平均分',
  'off.stepOf': '第 {n} 步，共 {total} 步', 'off.stepHint.who': '选择智能体，查看有哪些事依赖它。', 'off.stepHint.reason': '告诉所有者原因。', 'off.stepHint.handoff': '选择谁来接手工作。', 'off.stepHint.review': '确认无误后提出方案。',
})
