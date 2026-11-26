/** Automation area: Automations (F1 scheduled + F2 rule), Goals (F3) and the session goal bar (F4). */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { Automations } from './Automations.tsx'
import { Goals } from './Goals.tsx'
import { GoalBarDemo } from './GoalBarDemo.tsx'
import './i18n.ts'

const sched: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'ui-schedule', i18nNs: 'ui-schedule + client-ui-goals-dashboards (automations.*)' }
const goals: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'client-ui-goals-dashboards', i18nNs: 'client-ui-goals-dashboards (goals.*)' }

registerScreen({
  id: 'automation.list', route: ROUTES.automations, area: 'automation', title: 'auto.title', component: Automations,
  meta: { ...sched, flows: ['F1', 'F2'], slot: 'main#automations', files: { change: ['packages/client/ui-schedule/src/client/TaskManagerPage.tsx', 'packages/client/ui-schedule/src/client/automation-rules.tsx', 'packages/client/client-ui-goals-dashboards/src/AutomationsPage.tsx'], add: ['packages/client/client-ui-goals-dashboards/src/AutomationBuilder.tsx'] }, remotes: ['schedule.list', 'schedule.update', 'schedule.delete', 'schedule.history', 'automationsPage.save', 'automationsPage.test', 'automationsPage.deleteRule'], status: 'live',
    notes: 'One merged list: a single type filter (All / Scheduled / Rules) and a status select replace the two rows of “All” chips. One New menu. Switch enables or pauses in place; row opens the editor.' },
})
registerScreen({ id: 'automation.new', route: ROUTES.automations + '/new', area: 'automation', title: 'auto.new', component: Automations, hidden: true,
  meta: { ...sched, flows: ['F1', 'F2'], slot: 'main#automations', files: { change: ['packages/client/client-ui-goals-dashboards/src/AutomationsPage.tsx'], add: ['packages/client/client-ui-goals-dashboards/src/AutomationBuilder.tsx'] }, remotes: ['automationsPage.save', 'automationsPage.test', 'schedule.create'], status: 'live',
    notes: 'Sentence builder (P25): when · only if · do what · which agent · needs approval. Live sentence preview, validation, dry run before save.' },
})
registerScreen({
  id: 'automation.edit', route: ROUTES.automations + '/:id', sampleRoute: ROUTES.automations + '/au-3', area: 'automation', title: 'auto.tab.edit', component: Automations,
  meta: { ...sched, flows: ['F1', 'F2'], slot: 'main#automations', files: { change: ['packages/experimental/client-ui-goals-dashboards/src/automations/controller.ts', 'packages/client/ui-schedule/src/client/TaskManagerPage.tsx'], add: [] }, remotes: ['schedule.update', 'schedule.history', 'schedule.delete', 'automationsPage.save', 'automationsPage.test', 'automationsPage.listRevisions', 'automationsPage.restoreRevision'], status: 'live',
    notes: 'Edit with optimistic revision check, run history, and rule revision history/restore backed by automationsPage.listRevisions/restoreRevision Host Remotes.' },
})
registerScreen({
  id: 'goals.list', route: ROUTES.goals, area: 'automation', title: 'goals.title', component: Goals,
  meta: { ...goals, flows: ['F3'], slot: 'main#goals', files: { change: ['packages/experimental/client-ui-goals-dashboards/src/goals/Goals.tsx'], add: [] }, remotes: ['goalsPage.getTree', 'goalsPage.createObjective', 'goalsPage.addKeyResult', 'goalsPage.checkIn', 'goalsPage.updateObjective', 'goalsPage.removeObjective'], status: 'live',
    notes: 'Objectives with owner, multi-select participants, and measurable key results (getTree, createObjective, addKeyResult, checkIn, updateObjective, removeObjective).' },
})
registerScreen({ id: 'goals.new', route: ROUTES.goals + '/new', area: 'automation', title: 'goals.new', component: Goals, hidden: true, meta: { ...goals, flows: ['F3'], slot: 'main#goals', files: { change: ['packages/experimental/client-ui-goals-dashboards/src/goals/Goals.tsx'], add: [] }, remotes: ['goalsPage.createObjective'], status: 'live', notes: 'Create objective in a sheet, then add key results.' } })
registerScreen({ id: 'goals.edit', route: ROUTES.goals + '/:id', sampleRoute: ROUTES.goals + '/o-1', area: 'automation', title: 'goals.edit', component: Goals, meta: { ...goals, flows: ['F3'], slot: 'main#goals', files: { change: ['packages/experimental/client-ui-goals-dashboards/src/goals/Goals.tsx'], add: [] }, remotes: ['goalsPage.updateObjective', 'goalsPage.addKeyResult', 'goalsPage.removeObjective', 'goalsPage.checkIn'], status: 'live', notes: 'updateObjective, addKeyResult, removeObjective, and checkIn Remotes are live.' } })
registerScreen({
  id: 'goals.session-bar', route: ROUTES.goals + '/session-bar', area: 'automation', title: 'goalDemo.title', component: GoalBarDemo, hidden: true,
  meta: { package: 'ui-goal', slot: 'above composer', files: { change: ['packages/client/ui-goal/src/client/GoalBar.tsx'], add: [] }, remotes: ['goals.set', 'goals.pause', 'goals.resume', 'goals.complete', 'goals.clear'], status: 'live', i18nNs: 'ui-goal (goalBar.*)', flows: ['F4'], notes: 'Component demo: the bar above the composer. Local state stands in for the goals Remote.' },
})

registerFlow({ id: 'F1', area: 'F', title: { en: 'Scheduled automation', zh: '定时自动化' }, steps: [
  { route: ROUTES.automations, caption: { en: 'One list for scheduled automations and rules. Filter by type; switch one off to pause it.', zh: '定时任务和规则合并在一个列表。按类型筛选，关掉开关即可暂停。' } },
  { route: '/session/new?creator=automation&kind=schedule', caption: { en: 'New automation opens a Creator conversation: describe it, review the schedule card, then Enable. The old builder stays at /automations/new.', zh: '“新建自动化”会打开创建者对话：描述需求，审阅定时卡片，然后点“启用”。原构建器仍在 /automations/new。' } },
  { route: ROUTES.automations + '/au-3', caption: { en: 'Edit saves with a revision check. The Runs tab shows history and lets you run it now.', zh: '编辑时会检查修订。“运行记录”标签页显示历史，可立即运行。' } },
  { route: ROUTES.automations + '/au-6', caption: { en: 'Delete from the editor; an Undo toast stays for 8 seconds.', zh: '在编辑器中删除，8 秒内可撤销。' } },
] })
registerFlow({ id: 'F2', area: 'F', title: { en: 'Rule automation', zh: '规则自动化' }, steps: [
  { route: ROUTES.automations + '?type=rule', caption: { en: 'Filter to Rules.', zh: '筛选到“规则”。' } },
  { route: '/session/new?creator=automation&kind=rule', caption: { en: 'A rule is created the same way: the conversation drafts the event, condition and action, then a rule card enables it.', zh: '规则的创建方式相同：对话起草事件、条件与操作，再由规则卡片启用。' } },
  { route: ROUTES.automations + '/au-7', caption: { en: 'Existing rule with its history and revisions.', zh: '已有规则及其历史与修订。' } },
] })
registerFlow({ id: 'F3', area: 'F', title: { en: 'Goals', zh: '目标' }, steps: [
  { route: ROUTES.goals, caption: { en: 'Objectives with owner, participants, and measurable key results.', zh: '每个目标均配备负责人、参与者与可衡量关键结果。' } },
  { route: ROUTES.goals + '/new', caption: { en: 'Create an objective.', zh: '创建目标。' } },
  { route: ROUTES.goals + '/o-2', caption: { en: 'Edit the objective, participants, add or remove key results and see check-in history.', zh: '编辑目标与参与者，添加或移除关键结果，查看更新历史。' } },
] })
registerFlow({ id: 'F4', area: 'F', title: { en: 'Session goal', zh: '会话目标' }, steps: [
  { route: ROUTES.goals + '/session-bar', caption: { en: 'The goal bar above the composer: pause, resume, complete or clear.', zh: '输入框上方的目标栏：暂停、继续、完成或清除。' } },
] })
