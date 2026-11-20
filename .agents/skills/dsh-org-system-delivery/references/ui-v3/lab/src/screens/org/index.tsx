/**
 * Org area: org chart (E1), circle and role management (E2, E3), Members & agents directory, and the Workforce pipeline
 * (E4 hire, E5 probation, E7 offboarding, E8 rehire). One component per family keeps lists mounted while drawers open.
 */
import { registerScreen, type ScreenMeta, type ScreenProps } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { useRoute } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { OrgScreen } from '../../domain/client-ui-org/OrgChart.tsx'
import { MembersScreen } from '../../domain/client-ui-org/Members.tsx'
import { WorkforceScreen } from '../../domain/client-ui-org/Workforce.tsx'
import '../../domain/client-ui-org/i18n.ts'

function OrgRoute({ params }: ScreenProps) { return <OrgScreen path={useRoute().path} params={params} /> }
function MembersRoute({ params }: ScreenProps) { return <MembersScreen params={params} /> }
function WorkforceRoute({ params }: ScreenProps) { return <WorkforceScreen path={useRoute().path} params={params} /> }

const P = 'packages/experimental/client-ui-org/src'
const common: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'client-ui-org', i18nNs: 'client-ui-org (chart/locales.ts, workforce/locales.ts: org.*)' }
const orgFiles = { change: [`${P}/chart/OrgChart.tsx`, `${P}/chart/OrgChart.module.css`, `${P}/chart/model.ts`, `${P}/chart/locales.ts`], add: [`${P}/chart/OrgTree.tsx (P18 tree, zoom/pan, stacked variant)`, `${P}/chart/CircleSheet.tsx`, `${P}/chart/RoleSheet.tsx`, `${P}/chart/RevisionList.tsx`, 'packages/client/ui-primitives/src/{Avatar,Sheet,Timeline,ProgressBar,StatusChip}.tsx (shared ds)'] }
const wfFiles = { change: [`${P}/workforce/Workforce.tsx`, `${P}/workforce/Workforce.module.css`, `${P}/workforce/RequisitionsTab.tsx`, `${P}/workforce/ResidentsTab.tsx`, `${P}/workforce/ArchivedTab.tsx`, `${P}/workforce/OffboardingWizard.tsx`, `${P}/workforce/locales.ts`], add: [`${P}/workforce/RequisitionForm.tsx`, `${P}/workforce/RequisitionDetail.tsx`, `${P}/workforce/ProbationTab.tsx`, `${P}/workforce/ProbationDetail.tsx`, `${P}/workforce/OffboardingTab.tsx`, `${P}/workforce/OffboardingDetail.tsx`, `${P}/workforce/RehireDialog.tsx`] }

const chartRemotes = ['orgChart/getChart']
registerScreen({ id: 'org.chart', route: ROUTES.org, area: 'org', title: 'org.chart.title', component: OrgRoute, meta: { ...common, flows: ['E1'], slot: 'main#org-chart', files: orgFiles, remotes: chartRemotes, status: 'live', notes: 'P18 tree: Space → circles → roles with holders inline (humans circle, agents violet square), heartbeat dot, autonomy tag, folded branches roll up agents and cost, vacancies dashed with Hire. Pan by dragging, ⌘/Ctrl + wheel or the zoom bar; phones get a stacked tree. List view is the alternative.' } })
registerScreen({ id: 'org.circle-new', route: '/org/circle/new', area: 'org', title: 'org.circle.newTitle', component: OrgRoute, meta: { ...common, flows: ['E2'], slot: 'main#org-chart', files: { change: [`${P}/chart/OrgChart.tsx`, `${P}/chart/port.ts`], add: [`${P}/chart/CircleSheet.tsx`] }, remotes: ['orgChart/createCircle'], status: 'live', notes: 'createCircle is an optional Host method: hide the button when missing.' } })
registerScreen({ id: 'org.circle', route: '/org/circle/:id', sampleRoute: '/org/circle/c-eng', area: 'org', title: 'org.circle.title', component: OrgRoute, meta: { ...common, flows: ['E2'], slot: 'main#org-chart', files: { change: [`${P}/chart/OrgChart.tsx`], add: [`${P}/chart/CircleSheet.tsx`, `${P}/chart/RevisionList.tsx`] }, remotes: ['orgChart/updateCircle (proposed)', 'orgChart/archiveCircle (proposed)', 'orgChart/restoreCircle (proposed)'], status: 'be-gap', notes: 'Edit with revision check, history/restore, archive (blocked while roles have holders) with undo have no Remote today. Controls disable with a reason when the Host lacks the method.' } })
registerScreen({ id: 'org.role-new', route: '/org/role/new', area: 'org', title: 'org.role.newTitle', component: OrgRoute, meta: { ...common, flows: ['E3'], slot: 'main#org-chart', files: { change: [`${P}/chart/port.ts`, `${P}/chart/controller.ts`], add: [`${P}/chart/RoleSheet.tsx`] }, remotes: ['orgChart/createRole (service exists, no Remote)'], status: 'ui-gap', notes: 'Service createRole exists; landing adds the Remote and a client caller.' } })
registerScreen({ id: 'org.role', route: '/org/role/:id', sampleRoute: '/org/role/ro-qa', area: 'org', title: 'org.role.title', component: OrgRoute, meta: { ...common, flows: ['E3', 'E4'], slot: 'main#org-chart', files: { change: [`${P}/chart/port.ts`, `${P}/chart/controller.ts`], add: [`${P}/chart/RoleSheet.tsx`] }, remotes: ['orgChart/assign', 'orgChart/handoffAssignment', 'orgChart/endAssignment', 'orgChart/setAutonomy (proposed)'], status: 'ui-gap', notes: 'assign, handoffAssignment and endAssignment are services without Remotes; ending an assignment leaves a vacancy with Hire and Assign. Autonomy per assignment is be-gap.' } })

registerScreen({ id: 'org.members', route: ROUTES.members, area: 'org', title: 'org.members.title', component: MembersRoute, meta: { ...common, flows: ['E1', 'B4'], slot: 'main#org-residents', files: { change: [`${P}/workforce/ResidentsTab.tsx`, `${P}/workforce/Workforce.tsx`, `${P}/client/pages.ts`], add: [`${P}/members/Members.tsx (people and agents, P16 rows)`, `${P}/members/MemberPeek.tsx`] }, remotes: ['workforcePage/listResidents', 'workforcePage/listCircles', 'space.snapshot (members)'], status: 'ui-gap', notes: 'Replaces the Residents nav item: who is here, people and agents together. Invite links to the Space members flow (B4). Rows open the resident profile or a member peek.' } })
registerScreen({ id: 'org.member', route: '/members/person/:id', sampleRoute: '/members/person/m-priya', area: 'org', title: 'org.members.person', component: MembersRoute, meta: { ...common, flows: ['E1'], slot: 'main#org-residents', files: { change: [], add: [`${P}/members/MemberPeek.tsx`] }, remotes: ['space.snapshot (members)'], status: 'ui-gap', notes: 'Read-only peek; role changes and removal live in Space members (B4).' } })

registerScreen({ id: 'org.workforce', route: ROUTES.workforce, area: 'org', title: 'org.wf.title', component: WorkforceRoute, meta: { ...common, flows: ['E4', 'E5', 'E7', 'E8'], slot: 'main#workforce', files: wfFiles, remotes: ['workforcePage/listRequisitions', 'workforcePage/listResidents', 'workforcePage/listArchived'], status: 'live', notes: 'Pipeline view: a needs-you strip plus Hiring, Probation, Offboarding and Archived tabs. Workforce is no longer the same page as Residents.' } })
registerScreen({ id: 'org.hire', route: '/workforce/hire', area: 'org', title: 'org.hire.title', component: WorkforceRoute, meta: { ...common, flows: ['E4'], slot: 'main#workforce', files: { change: [`${P}/workforce/RequisitionsTab.tsx`, `${P}/workforce/actions.ts`], add: [`${P}/workforce/RequisitionForm.tsx`] }, remotes: ['workforcePage/createRequisition', 'orgChart/getChart'], status: 'live', notes: 'Structured form replaces the comma-separated one: circle, existing vacancy or new role, standing/temporary, duties list, budget, autonomy level, probation length. probationDays and roleId are proposed request fields.' } })
registerScreen({ id: 'org.requisition', route: '/workforce/requisition/:id', sampleRoute: '/workforce/requisition/rq-1', area: 'org', title: 'org.req.title', component: WorkforceRoute, meta: { ...common, flows: ['E4'], slot: 'main#workforce', files: { change: [`${P}/workforce/RequisitionsTab.tsx`], add: [`${P}/workforce/RequisitionDetail.tsx`, `${P}/workforce/AssemblyProgress.tsx`] }, remotes: ['workforcePage/decideRequisition', 'workforcePage/reviseRequisition (service, no Remote)', 'workforcePage/cancelRequisition (proposed)'], status: 'ui-gap', notes: 'Owner decision here or in the Inbox; decision carries the reviewed revision (conflict shows ConflictNotice). Assembly progress and retry assume the Host reports steps (workforce.assembly must be configured).' } })
registerScreen({ id: 'org.probation-list', route: '/workforce/probation', area: 'org', title: 'org.tab.probation', component: WorkforceRoute, meta: { ...common, flows: ['E5'], slot: 'main#workforce', files: { change: [`${P}/workforce/ResidentsTab.tsx`], add: [`${P}/workforce/ProbationTab.tsx`] }, remotes: ['workforcePage/listResidents'], status: 'live', notes: 'Read-only today: day counter, scorecard average, hidden test count come from listResidents.' } })
registerScreen({ id: 'org.probation', route: '/workforce/probation/:id', sampleRoute: '/workforce/probation/a-heddle', area: 'org', title: 'org.prob.title', component: WorkforceRoute, meta: { ...common, flows: ['E5'], slot: 'main#workforce', files: { change: [`${P}/workforce/model.ts`], add: [`${P}/workforce/ProbationDetail.tsx`] }, remotes: ['workforcePage/decideProbation (services completeProbation, startImprovement, review; no Remote)', 'workforcePage/decideImprovement (proposed)'], status: 'ui-gap', notes: 'Pass / extend / improvement plan / end transitions are services without Remotes. Ending starts an offboarding proposal.' } })
registerScreen({ id: 'org.offboarding-list', route: '/workforce/offboarding', area: 'org', title: 'org.tab.offboarding', component: WorkforceRoute, meta: { ...common, flows: ['E7'], slot: 'main#workforce', files: { change: [`${P}/workforce/Workforce.tsx`], add: [`${P}/workforce/OffboardingTab.tsx`] }, remotes: ['workforcePage/listResidents (offboarding)'], status: 'live', notes: 'Lists offboardings with phase and step progress. Stalled = executing without a live runner (Host restart).' } })
registerScreen({ id: 'org.offboarding-new', route: '/workforce/offboarding/new', area: 'org', title: 'org.off.title', component: WorkforceRoute, meta: { ...common, flows: ['E7'], slot: 'main#workforce', files: { change: [`${P}/workforce/OffboardingWizard.tsx`], add: [] }, remotes: ['workforcePage/previewOffboarding', 'workforcePage/startOffboarding'], status: 'live', notes: 'Four steps: impact preview, reason, duty handoff, proposal. Reason category and the extra impact counts (roles, threads) are proposed fields.' } })
registerScreen({ id: 'org.offboarding', route: '/workforce/offboarding/:id', sampleRoute: '/workforce/offboarding/ob-1', area: 'org', title: 'org.off.detailShort', component: WorkforceRoute, meta: { ...common, flows: ['E7'], slot: 'main#workforce', files: { change: [`${P}/workforce/OffboardingWizard.tsx`, `${P}/workforce/actions.ts`], add: [`${P}/workforce/OffboardingDetail.tsx`] }, remotes: ['workforcePage/decideProposal', 'workforcePage/resumeOffboarding'], status: 'live', notes: 'Owner decides with hold-to-confirm; execution shows per-step progress; failure or stall offers Resume; done shows the archived receipt and Rehire.' } })
registerScreen({ id: 'org.archived', route: '/workforce/archived', area: 'org', title: 'org.tab.archived', component: WorkforceRoute, meta: { ...common, flows: ['E8'], slot: 'main#workforce', files: { change: [`${P}/workforce/ArchivedTab.tsx`], add: [] }, remotes: ['workforcePage/listArchived', 'workforcePage/decideProposal'], status: 'live', notes: 'Archived agents with receipt link and Rehire; a pending rehire shows Approve / Decline inline.' } })
registerScreen({ id: 'org.rehire', route: '/workforce/rehire/:id', sampleRoute: '/workforce/rehire/a-selvage', area: 'org', title: 'org.rehire.propose', component: WorkforceRoute, meta: { ...common, flows: ['E8'], slot: 'main#workforce', files: { change: [`${P}/workforce/ArchivedTab.tsx`], add: [`${P}/workforce/RehireDialog.tsx`] }, remotes: ['workforcePage/proposeRehire'], status: 'live', notes: 'Rehire starts a short probation; the owner decides in Archived or the Inbox.' } })

const L = (en: string, zh: string) => ({ en, zh })
registerFlow({ id: 'E1', area: 'E', title: L('Explore the org chart', '查看组织架构'), steps: [
  { route: ROUTES.org, caption: L('The chart shows circles, their roles and holders. Agents are violet squares with a heartbeat; vacancies are dashed. Drag to pan, ⌘/Ctrl + wheel to zoom.', '组织架构按圈子、岗位和任职者展示。智能体是紫色方块并带心跳；空缺岗位是虚线框。拖动平移，⌘/Ctrl + 滚轮缩放。') },
  { route: ROUTES.org + '?view=list', caption: L('The list view is the same data as a table: filter vacancies, agents or people.', '列表视图展示同样的数据，可按空缺、智能体或成员筛选。') },
  { route: '/org/role/ro-qa', caption: L('Open a role. This vacancy offers Hire an agent or Assign a person.', '打开一个岗位。这个空缺岗位可以“招聘智能体”或“指派成员”。') },
  { route: ROUTES.members, caption: L('Members & agents: everyone in the Space in one list; filter by kind, circle and status.', '成员与智能体：Space 里的所有人在一个列表中，可按类型、圈子和状态筛选。') },
] })
registerFlow({ id: 'E2', area: 'E', title: L('Create, edit and archive a circle', '创建、编辑与归档圈子'), steps: [
  { route: '/org/circle/new', caption: L('New circle: a name and purpose are required; pick a parent to nest it. Press Create circle.', '新建圈子：名称与宗旨必填，可选上级圈子。点击“创建圈子”。') },
  { route: '/org/circle/c-platform', caption: L('The circle drawer lists roles, sub-circles and history. Edit saves with a revision check.', '圈子抽屉列出岗位、子圈子与历史。编辑时会检查修订版本。') },
  { route: '/org/circle/c-ops', caption: L('Archive is blocked while roles have holders, with the reason shown. An empty circle archives with Undo.', '岗位仍有任职者时无法归档，并说明原因。空圈子可归档，且可撤销。') },
] })
registerFlow({ id: 'E3', area: 'E', title: L('Roles and assignment', '岗位与任职'), steps: [
  { route: '/org/role/new?circle=c-eng', caption: L('Add a role to a circle: name, purpose, standing or temporary.', '给圈子添加岗位：名称、宗旨，长期或临时。') },
  { route: '/org/role/ro-release', caption: L('A held role: change the agent’s autonomy, hand off to someone else, or end the assignment.', '已有任职者的岗位：调整智能体自主程度、交接给他人，或结束任职。') },
  { route: '/org/role/ro-oncall', caption: L('Ending an assignment leaves a vacancy. Assign a person or agent, or hire one.', '结束任职后岗位变为空缺。可指派成员或智能体，或去招聘。') },
] })
registerFlow({ id: 'E4', area: 'E', title: L('Hire an agent', '招聘智能体'), steps: [
  { route: ROUTES.workforce, caption: L('Workforce shows what needs a decision. Press Hire an agent.', '编制页展示待决事项。点击“招聘智能体”。') },
  { route: '/workforce/hire?role=ro-oncall&circle=c-platform', caption: L('Fill the requisition: duties, budget, autonomy and probation length. Submit it.', '填写需求单：职责、预算、自主程度与试用期，然后提交。') },
  { route: '/workforce/requisition/rq-1', caption: L('The owner decides here or in the Inbox. Approving starts assembly; pending requisitions can still be revised.', '所有者可在此或收件箱中决定。批准后开始组建；待审批的需求单仍可修订。') },
  { route: '/workforce/requisition/rq-4', caption: L('Assembly progress. This one failed because assembly is not configured; Retry continues from the failed step.', '组建进度。这一条因未配置组建而失败；点击重试会从失败的步骤继续。') },
] })
registerFlow({ id: 'E5', area: 'E', title: L('Probation and review', '试用期与评审'), steps: [
  { route: '/workforce/probation', caption: L('Agents on probation with a day counter, test results and when a decision is due.', '试用中的智能体：天数、测试结果与决定时间。') },
  { route: '/workforce/probation/a-heddle', caption: L('Day 30 of 30: the decision is due. Pass, extend, start an improvement plan, or end (hold to confirm).', '第 30/30 天：该做决定了。通过、延期、改进计划，或终止（长按确认）。') },
  { route: '/workforce/probation/a-reed', caption: L('An improvement plan has a goal and an end date; mark it met or end the engagement.', '改进计划有目标与截止日期；可标记达标或终止聘用。') },
] })
registerFlow({ id: 'E6', area: 'E', title: L('Resident profile', '常驻成员档案'), steps: [
  { route: '/resident/a-weft', caption: L('Charter tab: a draft change waits for approval, with the current text beside it.', '章程页：有一份待批准的草稿，旁边是当前章程。') },
  { route: '/resident/a-weft?tab=duties', caption: L('Duties and their cadence.', '职责及其频率。') },
  { route: '/resident/a-weft?tab=autonomy', caption: L('Autonomy matrix and budget. Raising a capability to “acts alone” asks for confirmation.', '自主程度矩阵与预算。把某项能力提升为“自行执行”需要确认。') },
  { route: '/resident/a-weft?tab=memory', caption: L('Memory facts: correct a wrong one and it is marked corrected.', '记忆事实：更正错误的一条，会标记为“已更正”。') },
  { route: '/resident/a-weft?tab=threads', caption: L('Recent threads with status and cost. Pause stops all duties.', '近期会话及其状态与花费。暂停会停止全部职责。') },
] })
registerFlow({ id: 'E7', area: 'E', title: L('Offboard an agent', '下线智能体'), steps: [
  { route: '/workforce/offboarding/new?resident=a-bobbin', caption: L('Preview the impact: duties, open tasks, automations, roles.', '先预览影响：职责、未完成任务、自动化与岗位。') },
  { route: '/workforce/offboarding/ob-1', caption: L('This offboarding stopped at the access step. Resume continues where it left off.', '这次下线停在了撤销权限一步。点击“继续”会从中断处接着执行。') },
  { route: '/workforce/offboarding', caption: L('Offboardings with their phase and progress.', '各下线流程的阶段与进度。') },
] })
registerFlow({ id: 'E8', area: 'E', title: L('Rehire an archived agent', '重新聘用已归档智能体'), steps: [
  { route: '/workforce/archived', caption: L('Archived agents keep their receipt. Press Rehire.', '已归档的智能体保留下线回执。点击“重新聘用”。') },
  { route: '/workforce/rehire/a-selvage', caption: L('Propose a rehire with a note; the owner decides.', '附上说明提出重新聘用，由所有者决定。') },
] })
