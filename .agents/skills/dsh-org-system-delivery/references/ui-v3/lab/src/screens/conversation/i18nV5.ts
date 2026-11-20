/** v5 strings of the conversation family: Creator sessions, spec review, schedule card, child transcripts. Merges into `conv.*`. */
import { defineDict } from '../../i18n/index.ts'

defineDict('conv', {
  openRun: 'Open run', assembler: 'Org assembler', 'preset.assembler': 'Org assembler',
  'approval.scopeOf': 'Scope', 'approval.budget': 'Budget',
  'spec.approve': 'Approve', 'spec.edit': 'Edit details', 'spec.saveApprove': 'Save and approve', 'spec.waiting': 'Charter ready, waiting for your review', 'spec.before': 'Current charter', 'spec.after': 'Proposed charter',
  'spec.state.pending': 'Needs review', 'spec.state.approved': 'Approved', 'spec.state.rejected': 'Changes requested',
  'sched.eyebrow.schedule': 'Scheduled task', 'sched.eyebrow.rule': 'Rule', 'sched.name': 'Name', 'sched.when': 'When', 'sched.what': 'Does', 'sched.who': 'Runs as', 'sched.approval': 'Ask before acting',
  'sched.askFirst': 'Asks before acting', 'sched.auto': 'Runs on its own', 'sched.enable': 'Enable', 'sched.discard': 'Discard', 'sched.open': 'Open automation', 'sched.state.enabled': 'Enabled', 'sched.state.discarded': 'Discarded', 'sched.state.draft': 'Draft',
  'child.title': "{name}'s run", 'child.lineage': 'Run lineage', 'child.back': 'Back to {where}', 'child.readonly': "Read-only view of {name}'s run.", 'child.openAgent': "Open {name}'s session",
  'hero.hire.title': 'Which agent do you need?', 'hero.hire.sub': 'Describe the job. The org assembler drafts a charter, asks you to approve it, then builds the agent.',
  'hero.hire.idea1': 'A research analyst for customer interviews', 'hero.hire.idea1Sub': 'Summarizes, cites sources, flags weak evidence',
  'hero.hire.idea2': 'A support agent for the refund queue', 'hero.hire.idea2Sub': 'Triages tickets, escalates large refunds',
  'hero.hire.idea3': 'A QA engineer for each release', 'hero.hire.idea3Sub': 'Runs regressions, reports flaky tests',
  'hero.automation.title': 'What should run on its own?', 'hero.automation.sub': 'Say when and what. The assistant drafts the automation and you enable it.',
  'hero.automation.idea1': 'Every Monday, summarize last week\'s metrics', 'hero.automation.idea1Sub': 'A scheduled automation',
  'hero.automation.idea2': 'Every day, triage the support queue', 'hero.automation.idea2Sub': 'A scheduled automation',
  'hero.automation.idea3': 'When a task enters review, notify #launch', 'hero.automation.idea3Sub': 'A rule',
  'creator.opening': 'Opening the conversation…',
}, {
  openRun: '打开运行', assembler: '组织组建者', 'preset.assembler': '组织组建者',
  'approval.scopeOf': '范围', 'approval.budget': '预算',
  'spec.approve': '批准', 'spec.edit': '编辑详情', 'spec.saveApprove': '保存并批准', 'spec.waiting': '章程已起草，等待你审阅', 'spec.before': '当前章程', 'spec.after': '建议章程',
  'spec.state.pending': '待审阅', 'spec.state.approved': '已批准', 'spec.state.rejected': '已要求修改',
  'sched.eyebrow.schedule': '定时任务', 'sched.eyebrow.rule': '规则', 'sched.name': '名称', 'sched.when': '何时', 'sched.what': '做什么', 'sched.who': '执行者', 'sched.approval': '行动前先询问',
  'sched.askFirst': '行动前先询问', 'sched.auto': '自动执行', 'sched.enable': '启用', 'sched.discard': '放弃', 'sched.open': '打开自动化', 'sched.state.enabled': '已启用', 'sched.state.discarded': '已放弃', 'sched.state.draft': '草稿',
  'child.title': '{name}的运行', 'child.lineage': '运行层级', 'child.back': '返回{where}', 'child.readonly': '这是{name}的运行，仅供查看。', 'child.openAgent': '打开{name}的会话',
  'hero.hire.title': '你需要哪个智能体？', 'hero.hire.sub': '描述这份工作。组织组建者会起草章程，请你批准，然后组建智能体。',
  'hero.hire.idea1': '负责客户访谈的研究分析师', 'hero.hire.idea1Sub': '汇总、标注来源、指出证据薄弱之处',
  'hero.hire.idea2': '负责退款队列的客服智能体', 'hero.hire.idea2Sub': '分诊工单，大额退款升级',
  'hero.hire.idea3': '每次发布的测试工程师', 'hero.hire.idea3Sub': '运行回归测试，汇报不稳定测试',
  'hero.automation.title': '什么事情要自动运行？', 'hero.automation.sub': '说明何时做什么。助手会起草自动化，由你启用。',
  'hero.automation.idea1': '每周一汇总上周的指标', 'hero.automation.idea1Sub': '一个定时自动化',
  'hero.automation.idea2': '每天分诊客服队列', 'hero.automation.idea2Sub': '一个定时自动化',
  'hero.automation.idea3': '当任务进入评审时通知 #发布', 'hero.automation.idea3Sub': '一条规则',
  'creator.opening': '正在打开会话…',
})
defineDict('org', { 'hire.saveDraft': 'Save to the charter', 'hire.draftSubtitle': 'Edit the details, then return to the review.' }, { 'hire.saveDraft': '保存到章程', 'hire.draftSubtitle': '修改细节，然后回到评审。' })
