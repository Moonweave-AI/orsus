/**
 * Work area: reference implementation of flows C4 (create & assign task) and C6 (review & accept), plus
 * delete-with-undo and restore from trash. Four registered screens share one component, so opening the peek or
 * the composer keeps the list mounted.
 */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { WorkScreen } from './WorkScreen.tsx'
import { ProjectsScreen } from './ProjectsScreen.tsx'
import { ProjectOverview } from './ProjectOverview.tsx'
import './i18n2.ts'
import './i18n.ts'

const common: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'ui-space', i18nNs: 'ui-space (locales.ts: work.*)' }
const files = {
  change: ['packages/client/ui-space/src/client/SpaceTeamWorkbench.tsx', 'packages/client/ui-space/src/client/SpaceTaskPeek.tsx', 'packages/client/ui-space/src/client/SpaceTaskComposer.tsx', 'packages/client/ui-space/src/client/SpaceTaskExecution.tsx', 'packages/client/ui-space/src/locales.ts'],
  add: [] as string[],
}

registerScreen({
  id: 'work.tasks', route: ROUTES.work, area: 'work', title: 'work.title', component: WorkScreen,
  meta: { ...common, flows: ['C4', 'C6', 'C7'], slot: 'main#teams', files: { change: [...files.change, 'packages/client/client-ui-space-views/src (board, timeline, workload, calendar views)'], add: [] }, remotes: ['teams.overview', 'teams.tasks', 'space.saveTask', 'space.transitionTask'], status: 'live', notes: 'C7: grouped list, board with drag between statuses and persisted WIP limits, timeline, workload, calendar. Project, assignee and group filters. Task peek and composer open over the list.' },
})
registerScreen({
  id: 'work.task-new', route: ROUTES.work + '/new', area: 'work', title: 'work.title.new', component: WorkScreen,
  meta: { ...common, flows: ['C4', 'C3'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceTaskComposer.tsx'], add: ['packages/client/ui-primitives/src/Sheet.tsx (shared Sheet)', 'packages/client/ui-primitives/src/Combobox.tsx (MemberPicker)'] }, remotes: ['space.saveTask', 'space.uiSpaceNewTask'], status: 'live', notes: 'Composer opens as a right drawer (bottom sheet on phones). Assignee can be a person or an agent. Due uses quick presets instead of a native date input (avoids English mm/dd/yyyy in zh).' },
})
registerScreen({
  id: 'work.task-peek', route: ROUTES.work + '/task/:id', sampleRoute: ROUTES.work + '/task/t-2', area: 'work', title: 'work.title.peek', component: WorkScreen,
  meta: { ...common, flows: ['C4', 'C5', 'C6'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceTaskPeek.tsx', 'packages/client/ui-space/src/client/SpaceTaskExecution.tsx', 'packages/client/ui-space/src/client/SpaceStructuredPlan.tsx', 'packages/client/ui-space/src/client/VerificationHistory.tsx'], add: ['packages/client/ui-space/src/client/TaskHistory.tsx (revision timeline + restore)'] },
    remotes: ['space.saveTask', 'space.transitionTask', 'space.cancelTask', 'space.reopenTask', 'space.savePlan', 'space.acceptPlanItem', 'space.dropPlanItem', 'space.startRun', 'space.acceptRun', 'space.rejectPreview', 'teams.sendMessage', 'teams.history'],
    status: 'ui-gap', notes: 'Inline edit with optimistic revision check (conflict → ConflictNotice). Task revision history/restore and task trash have no Remote today: trashTask, untrashTask, purgeTask and restoreTaskRevision are proposed; use cancelTask until the Host adds them (be-gap for those four).' },
})
registerScreen({
  id: 'work.trash', route: ROUTES.work + '/trash', area: 'work', title: 'work.title.trash', component: WorkScreen,
  meta: { ...common, flows: ['C6'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceTeamWorkbench.tsx'], add: ['packages/client/ui-space/src/client/TaskTrash.tsx'] }, remotes: ['space.untrashTask', 'space.purgeTask'], status: 'be-gap', notes: 'Inventory §3: no task delete/trash Remote exists (only cancel). Soft delete with 8s undo and a 30-day trash are designed here; needs backend.' },
})

registerScreen({
  id: 'work.projects', route: ROUTES.work + '/projects', area: 'work', title: 'work.tab.projects', component: ProjectsScreen,
  meta: { ...common, flows: ['C1', 'C2'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceTeamWorkbench.tsx', 'packages/client/ui-space/src/client/SpaceProjectOverview.tsx'], add: ['packages/client/ui-space/src/client/SpaceProjectList.tsx'] }, remotes: ['teams.overview', 'space.readProject'], status: 'live', notes: 'Projects as cards with health, progress, next milestone and people; filter chips and an archived list.' },
})
registerScreen({
  id: 'work.project-new', route: ROUTES.work + '/project/new', area: 'work', title: 'work.project.new', component: ProjectsScreen,
  meta: { ...common, flows: ['C1'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceProjectEditor.tsx'], add: [] }, remotes: ['space.saveProject', 'space.applyProject'], status: 'live', notes: 'Create project as a sheet: name, goal, owner, members, optional linked folder. Success opens the overview and offers Undo for 8 seconds.' },
})
registerScreen({
  id: 'work.project', route: ROUTES.work + '/project/:id', sampleRoute: ROUTES.work + '/project/p-atlas', area: 'work', title: 'work.tab.overview', component: ProjectOverview,
  meta: { ...common, flows: ['C2'], slot: 'main#teams', files: { change: ['packages/client/ui-space/src/client/SpaceProjectOverview.tsx', 'packages/client/ui-space/src/client/SpaceProjectGraph.tsx'], add: ['packages/client/ui-space/src/client/SpaceProjectPeople.tsx'] }, remotes: ['space.readProject', 'space.applyProject', 'space.graphOverview', 'space.graphExpand', 'space.graphInspect', 'teams.activity'], status: 'ui-gap', notes: 'Overview with health, milestones, people and roles (autosave with revision check), plus map, timeline, graph and activity tabs. Archive has no Remote (be-gap): soft archive with undo, restore from the Archived filter.' },
})

registerFlow({
  id: 'C1', area: 'C', title: { en: 'Create a project', zh: '创建项目' },
  steps: [
    { route: ROUTES.work + '/projects', caption: { en: 'Projects shows health, progress and people at a glance. Choose New project.', zh: '“项目”页一眼看到健康度、进度和成员。点击“新建项目”。' } },
    { route: ROUTES.work + '/project/new', caption: { en: 'Name it, state the goal, pick the owner and members, optionally link a folder.', zh: '填写名称与目标，选择负责人和成员，可选关联文件夹。' } },
    { route: ROUTES.work + '/project/p-research', caption: { en: 'After creating, the overview opens. Undo stays available for 8 seconds.', zh: '创建后进入项目概览，8 秒内可撤销。' } },
  ],
})
registerFlow({
  id: 'C2', area: 'C', title: { en: 'Project overview and revisions', zh: '项目概览与修订' },
  steps: [
    { route: ROUTES.work + '/project/p-atlas', caption: { en: 'Edit the goal, tick milestones, change roles. Everything autosaves with a revision check.', zh: '编辑目标、勾选里程碑、调整角色，所有改动自动保存并检查修订。' } },
    { route: ROUTES.work + '/project/p-atlas?tab=map', caption: { en: 'Map: milestones as lanes with their tasks.', zh: '地图：以里程碑为泳道，列出各自的任务。' } },
    { route: ROUTES.work + '/project/p-atlas?tab=timeline', caption: { en: 'Timeline: bars from creation to due date, milestones on top.', zh: '时间线：从创建到截止的条形，顶部是里程碑。' } },
    { route: ROUTES.work + '/project/p-atlas?tab=graph', caption: { en: 'Graph: select a node to inspect its links; expand to include every task.', zh: '关系图：选择节点查看关联；展开可包含全部任务。' } },
    { route: ROUTES.work + '/project/p-atlas?tab=activity', caption: { en: 'Activity lists what changed and who did it.', zh: '动态记录了谁改了什么。' } },
  ],
})
registerFlow({
  id: 'C5', area: 'C', title: { en: 'Plan and run a task', zh: '规划并运行任务' },
  steps: [
    { route: ROUTES.work + '/task/t-2', caption: { en: 'Open a task assigned to an agent and go to Plan & run.', zh: '打开分配给智能体的任务，进入“计划与运行”。' } },
    { route: ROUTES.work + '/task/t-28', caption: { en: 'The agent drafts a plan; accept or drop each step, then start the run.', zh: '智能体起草计划；逐项采纳或舍弃，然后开始运行。' } },
    { route: ROUTES.work + '/task/t-21', caption: { en: 'The live strip shows the step, time and cost; outputs appear when it finishes.', zh: '实时进度条显示步骤、用时与花费；结束后出现产出。' } },
  ],
})
registerFlow({
  id: 'C7', area: 'C', title: { en: 'Task views', zh: '任务视图' },
  steps: [
    { route: ROUTES.work, caption: { en: 'Grouped list. Change the grouping above.', zh: '分组列表，可在上方切换分组方式。' } },
    { route: ROUTES.work + '?view=board', caption: { en: 'Board: drag cards between statuses; set a WIP limit per column.', zh: '看板：在状态之间拖动卡片；为每列设置在制上限。' } },
    { route: ROUTES.work + '?view=timeline', caption: { en: 'Timeline across projects.', zh: '跨项目的时间线。' } },
    { route: ROUTES.work + '?view=workload', caption: { en: 'Workload: open tasks per person against capacity.', zh: '工作量：每个人的未完成任务与容量对比。' } },
    { route: ROUTES.work + '?view=calendar', caption: { en: 'Calendar: due dates by day.', zh: '日历：按天查看截止日期。' } },
  ],
})
registerFlow({
  id: 'C4', area: 'C', title: { en: 'Create and assign a task', zh: '创建并分配任务' },
  steps: [
    { route: ROUTES.work, caption: { en: 'Open Projects & tasks. Tasks are grouped by who needs to act.', zh: '打开“项目与任务”。任务按需要谁行动来分组。' } },
    { route: ROUTES.work + '/new', caption: { en: 'New task: enter a title, pick a project and assign a person or an agent. Press Create task.', zh: '新建任务：输入标题，选择项目，并分配给成员或智能体。点击“创建任务”。' } },
    { route: ROUTES.work + '/task/t-5', caption: { en: 'The peek opens. Edit the priority, due date or assignee inline; changes save on their own.', zh: '任务详情抽屉打开。可直接修改优先级、截止日期或负责人，改动会自动保存。' } },
  ],
})
registerFlow({
  id: 'C6', area: 'C', title: { en: 'Review, complete, delete and restore', zh: '评审、完成、删除与恢复' },
  steps: [
    { route: ROUTES.work + '/task/t-2', caption: { en: 'Open a task assigned to an agent. Comment on it, then check History for earlier versions.', zh: '打开分配给智能体的任务。发表评论，再在“历史”里查看早期版本。' } },
    { route: ROUTES.work + '/task/t-17', caption: { en: 'Plan & run: this run finished. Check the evidence and Accept and complete, or Request changes.', zh: '计划与运行：这次运行已完成。检查证据后“采纳并完成”，或“要求修改”。' } },
    { route: ROUTES.work + '/task/t-7', caption: { en: 'Delete the task. A toast offers Undo for 8 seconds.', zh: '删除任务。提示条会提供 8 秒的撤销。' } },
    { route: ROUTES.work + '/trash', caption: { en: 'Deleted tasks stay in the trash. Restore one, or delete it forever (hold to confirm).', zh: '删除的任务保留在回收站。可恢复，或长按确认永久删除。' } },
  ],
})
