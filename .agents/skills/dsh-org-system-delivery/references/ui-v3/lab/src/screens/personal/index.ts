/**
 * Personal area: Home (C3 quick capture), Inbox (D6 triage) and Planner. Package `client-ui-home-inbox`.
 */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { HomeScreen } from './Home.tsx'
import { InboxScreen } from './Inbox.tsx'
import { PlannerScreen } from './Planner.tsx'
import './i18n.ts'

const P = 'packages/experimental/client-ui-home-inbox/src'
const common: Pick<ScreenMeta, 'package'> = { package: 'experimental/client-ui-home-inbox' }

registerScreen({
  id: 'personal.home', route: ROUTES.home, area: 'personal', title: 'home.title', component: HomeScreen,
  meta: { ...common, flows: ['C3'], slot: 'main#home', i18nNs: 'client-ui-home-inbox (home/locales.ts: home.*)', status: 'live',
    files: { change: [`${P}/home/Home.tsx`, `${P}/home/Home.module.css`, `${P}/home/locales.ts`, `${P}/home/model.ts`], add: ['packages/client/ui-primitives/src/StatStrip.tsx (shared)', 'packages/client/ui-primitives/src/EmptyState.tsx (shared)'] },
    remotes: ['space.uiSpaceNewTask', 'inbox/list', 'teams.tasks', 'space.transitionTask'],
    notes: 'Capture lands in an Inbox project (INB) instead of an unfiled task. Zero-value stat cells are hidden. Checklist shows while the Space is new (force the Empty state to preview). Needs a real "Inbox" project convention in the Host: uiSpaceNewTask would take a projectId or the client calls saveTask after it.' },
})
registerScreen({
  id: 'personal.inbox', route: ROUTES.inbox, area: 'personal', title: 'inbox.title', component: InboxScreen,
  meta: { ...common, flows: ['D6'], slot: 'main#inbox', i18nNs: 'client-ui-home-inbox (inbox/locales.ts: inbox.*)', status: 'live',
    files: { change: [`${P}/inbox/Inbox.tsx`, `${P}/inbox/Inbox.module.css`, `${P}/inbox/sections.ts`, `${P}/inbox/model.ts`, `${P}/inbox/locales.ts`], add: [`${P}/inbox/Evidence.tsx`, `${P}/inbox/LaterMenu.tsx`] },
    remotes: ['inbox/list', 'inbox/decide', 'inbox/setLater (optional)', 'inbox/reply (optional)'],
    notes: 'Tabs Needs you / All open / Later / Done; sections by kind; keyboard j/k/a/r/e/h/z, Enter to reply, x to select. Undo restores the previous state with an optimistic update (no Remote today: needs inbox/reopen or decide with a revision to be safe). Later and Reply are hidden/disabled with a reason when the Host lacks the optional methods (simulator: "Host lacks optional methods").' },
})
registerScreen({
  id: 'personal.inbox-item', route: ROUTES.inbox + '/:id', sampleRoute: ROUTES.inbox + '/i-1', area: 'personal', title: 'inbox.title', component: InboxScreen,
  meta: { ...common, flows: ['D6'], slot: 'main#inbox', i18nNs: 'client-ui-home-inbox (inbox/locales.ts: inbox.*)', status: 'live',
    files: { change: [`${P}/inbox/Inbox.tsx`], add: [`${P}/inbox/Evidence.tsx`] }, remotes: ['inbox/decide', 'inbox/setLater (optional)', 'inbox/reply (optional)'],
    notes: 'Open item with evidence (task diff and checks, requisition fields, offboarding steps, charter text). On phones the detail is its own page with a back control.' },
})
registerScreen({
  id: 'personal.planner', route: ROUTES.planner, area: 'personal', title: 'planner.title', component: PlannerScreen,
  meta: { ...common, flows: ['PL'], slot: 'main#planner', i18nNs: 'client-ui-home-inbox (planner/locales.ts: planner.*)', status: 'be-gap',
    files: { change: [`${P}/planner/Planner.tsx`, `${P}/planner/Planner.module.css`, `${P}/planner/schedule.ts`, `${P}/planner/model.ts`, `${P}/planner/locales.ts`], add: [`${P}/planner/Tray.tsx`, `${P}/planner/Proposals.tsx`] },
    remotes: ['plannerPage.listBlocks (proposed)', 'plannerPage.createBlock (proposed)', 'plannerPage.updateBlock (proposed)', 'plannerPage.deleteBlock (proposed)', 'plannerPage.acceptProposal (proposed)', 'space.saveTask'],
    notes: 'Needs backend: today Planner only writes two date properties on a task; hour-level blocks, events, agent proposals (accept/dismiss) and overlap detection need a time-block object. Drag to move, bottom edge to resize, keyboard: arrows move 15 min, Shift+arrows resize, Delete removes, Enter edits. Phones show one day.' },
})

registerFlow({
  id: 'C3', area: 'C', title: { en: 'Quick capture', zh: '快速记录' },
  steps: [
    { route: ROUTES.home, caption: { en: 'Type in the capture field and press Enter. The task lands in the Inbox project. ⌘K then a sentence does the same from anywhere.', zh: '在记录框里输入并按 Enter，任务会进入“收集箱”项目。在任何页面按 ⌘K 输入一句话也一样。' } },
    { route: ROUTES.work + '?project=p-inbox', caption: { en: 'Captured tasks wait in the Inbox project. Open one to assign it or move it to a project.', zh: '记录的任务先放在“收集箱”项目里。打开后可以分配或移到别的项目。' } },
    { route: ROUTES.planner, caption: { en: 'They also appear in the Planner tray, ready to be given a time.', zh: '它们也会出现在规划的待安排托盘里，随时可以安排时间。' } },
  ],
})
registerFlow({
  id: 'D6', area: 'D', title: { en: 'Inbox triage', zh: '收件箱分拣' },
  steps: [
    { route: ROUTES.inbox, caption: { en: 'Needs you lists what is waiting, grouped by kind. Use J and K to move.', zh: '“待你处理”按类型列出等你的事项。用 J、K 上下移动。' } },
    { route: ROUTES.inbox + '/i-1', caption: { en: 'Open an approval to see the evidence. Approve with A, reject with R. A toast offers Undo (Z).', zh: '打开审批可以看到依据。按 A 批准、按 R 拒绝，提示条提供撤销（Z）。' } },
    { route: ROUTES.inbox + '/i-5', caption: { en: 'Not now? Choose Later and a time. The item comes back then.', zh: '现在不方便？选择“稍后”和时间，到时事项会回来。' } },
    { route: ROUTES.inbox + '/i-6', caption: { en: 'Reply to a mention, then mark it done (E).', zh: '回复一条提及，然后标记完成（E）。' } },
    { route: ROUTES.inbox + '?tab=done', caption: { en: 'Handled items stay in Done. Reopen one if you change your mind.', zh: '处理过的事项留在“已处理”。改主意了可以重新打开。' } },
  ],
})
registerFlow({
  id: 'PL', area: 'C', title: { en: 'Plan your week', zh: '规划你的一周' },
  steps: [
    { route: ROUTES.planner, caption: { en: 'The week grid shows your blocks. Wednesday has an overlap; the notice offers a one-click fix.', zh: '周视图显示你的时间块。周三有重叠，提示条可以一键处理。' } },
    { route: ROUTES.planner, caption: { en: 'Drag a task from the tray onto the grid, drag a block to move it, pull its bottom edge to resize.', zh: '把托盘里的任务拖到日程上；拖动时间块可移动，拉它的下边缘可调整时长。' } },
    { route: ROUTES.planner, caption: { en: 'Agents suggest blocks in the side panel. Accept to add them to your plan, or dismiss.', zh: '智能体会在侧栏建议时间块。接受即加入你的计划，也可以忽略。' } },
  ],
})
