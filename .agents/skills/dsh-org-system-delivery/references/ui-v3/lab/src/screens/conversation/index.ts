/**
 * Conversation area (D1-D4, F4, H4): hero, transcript, tool calls, approvals, questions, plan review, deliverables,
 * trajectory, session management and the right sidebar. One component serves the session routes so state survives
 * navigation. Packages: ui-conversation, ui-chat, ui-tool, ui-approval, ui-user-questions, ui-plan, ui-deliverables,
 * ui-workspace, ui-trajectory, ui-goal, ui-subagent, ui-jobs, ui-sidebar-right and its tab bodies.
 */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { ConversationScreen } from './ConversationScreen.tsx'
import { SessionsScreen } from './SessionsScreen.tsx'
import './i18n.ts'
import { ensureConvSeed } from '../../store/domains/conversation.ts'

// Seed the demo sessions at module load: doing it during render would notify the sidebar while ConversationScreen renders.
ensureConvSeed()

const C = 'packages/client/ui-conversation/src/client'
const base: Pick<ScreenMeta, 'i18nNs'> = { i18nNs: 'ui-conversation, ui-chat, ui-tool, ui-approval, ui-user-questions (locales.ts: conv.*)' }

registerScreen({
  id: 'conv.new', route: ROUTES.newSession, area: 'collab', title: 'conv.new', component: ConversationScreen,
  meta: { ...base, flows: ['D1'], package: 'ui-conversation', slot: 'main#conversation (conversation.hero.*, conversation.composer)', status: 'live',
    files: { change: [`${C}/EmptyHero.tsx`, `${C}/InputBar.tsx`, `${C}/InputBar.module.css`, 'packages/client/ui-model-selection/src/ModelSelect.tsx', 'packages/client/ui-permission-presets/src/PermissionSelect.tsx', 'packages/client/ui-agent-preset/src/AgentPresetSeat.tsx', 'packages/client/ui-attachment/src/ComposerAttachments.tsx'], add: ['packages/client/ui-conversation/src/client/SuggestionChips.tsx'] },
    remotes: ['session.create', 'session.prompt', 'session.modelCatalog', 'workspace.create', 'session.attachment'],
    notes: 'Also the Creator-mode entry: /session/new?creator=hire|automation shows a Creator hero, and creator=offboard|charter|agent&resident=.. starts the scripted session at once (preset: Org assembler). Hero with workspace picker, agent preset, composer (attachments, @file/@session, / commands, plan mode, permission, model and effort) and suggestions. A scripted agent streams the answer: try the suggestion that pushes a branch (approval) or asks which order to use (question). Starting a session opens it at once.' },
})
registerScreen({
  id: 'conv.session', route: '/session/:id', sampleRoute: '/session/s-demo', area: 'collab', title: 'conv.agent', component: ConversationScreen,
  meta: { ...base, flows: ['D1', 'D2', 'D3', 'D4', 'F4'], package: 'ui-chat', slot: 'conversation.view (chat), conversation.composer chain, conversation.chat.flow',
    files: { change: ['packages/client/ui-chat/src/ChatView.tsx', 'packages/client/ui-chat/src/MessageItem.tsx', 'packages/client/ui-chat/src/AssistantMarkdown.tsx', 'packages/client/ui-chat/src/ReasoningRow.tsx', 'packages/client/ui-chat/src/TurnUsagePanel.tsx', 'packages/client/ui-chat/src/RunningStatus.tsx', 'packages/client/ui-tool/src/ToolCallTree.tsx', 'packages/client/ui-tool/src/ToolRow.tsx', 'packages/client/ui-approval/src/ApprovalPanel.tsx', 'packages/client/ui-user-questions/src/QuestionComposer.tsx', 'packages/client/ui-user-questions/src/PlanReviewPanel.tsx', `${C}/ConversationHeader.tsx`, `${C}/QueueDock.tsx`, `${C}/TodoPanel.tsx`, `${C}/ContextMeter.tsx`, 'packages/client/ui-goal/src/GoalBar.tsx', 'packages/client/ui-deliverables/src/ChangedFiles.tsx'], add: ['packages/client/ui-subagent/src/SubagentHeaderLineage.tsx (menu form)', 'packages/client/ui-jobs/src/JobListAction.tsx (popover form)'] },
    remotes: ['session.prompt', 'session.cancel', 'session.updateQueue', 'session.follow', 'session.fork', 'session.rename', 'workspace.pinSession', 'workspace.archiveSession', 'interaction.approvals', 'goals.get', 'goals.pause', 'goals.resume', 'goals.complete', 'goals.clear', 'job.list', 'job.kill'], status: 'live',
    notes: 'Native-style pieces (ui-chat AssistantTurn / UserMessage, ui-approval, ui-user-questions SpecReviewPanel, ui-schedule ScheduleCreateCard, ui-subagent ChildTranscript) are reused by channels, Creator sessions and Ask. Agent text without a bubble (real MarkdownText), human messages as a soft right-aligned block. Tool groups with shell terminal and diff rows. Pending approval, question or plan review replaces the composer; resolved ones collapse to one line. Queue and todo docks, context meter, goal bar, per-turn usage. Open s-2 (approval), s-3 (question), s-plan (plan review), s-4 (running).' },
})
registerScreen({
  id: 'conv.trajectory', route: '/session/:id/trajectory', sampleRoute: '/session/s-demo/trajectory', area: 'collab', title: 'conv.view.trajectory', component: ConversationScreen,
  meta: { ...base, flows: ['D2'], package: 'ui-trajectory', slot: 'conversation.view (trajectory)', status: 'live', files: { change: ['packages/client/ui-trajectory/src/TrajectoryView.tsx', 'packages/client/ui-trajectory/src/TrajectoryTable.tsx', 'packages/client/ui-trajectory/src/TrajectoryToolbar.tsx'], add: [] }, remotes: ['session.projections', 'session.page'], notes: 'Alternate view of the same session: one row per step with type, duration bar, tokens, filters and expandable raw detail.' },
})
registerScreen({
  id: 'conv.side', route: '/session/:id/side/:tab', sampleRoute: '/session/s-demo/side/review', area: 'collab', title: 'conv.side.title', component: ConversationScreen,
  meta: { ...base, flows: ['D3', 'H4'], package: 'ui-sidebar-right', slot: 'rightbar, sidebar.right.pane.tab, sidebar.right.tab.document', status: 'live',
    files: { change: ['packages/client/ui-sidebar-right/src/SidebarRight.tsx', 'packages/client/ui-dockkit/src/TabLayout.tsx', 'packages/client/ui-sidebar-files/src/FilesBody.tsx', 'packages/client/ui-sidebar-terminal/src/LazyTerminalBody.tsx', 'packages/client/ui-sidebar-browser/src/BrowserBody.tsx', 'packages/client/ui-sidebar-documentpreview/src', 'packages/client/ui-plan/src/PlanPreview.tsx', 'packages/client/ui-deliverables/src/ReviewTab.tsx'], add: [] },
    remotes: ['terminal.create', 'terminal.attach', 'workspace.directoryPicker.list', 'fileUpload'], notes: 'Tabs: files tree, preview (Markdown, code, image, PDF with zoom), terminal, sandboxed browser, plan, diff review with reviewed marks. Docked track or fullscreen; bottom sheet below 1024px. Tab routes: /session/:id/side/files|preview|terminal|browser|plan|review.' },
})
registerScreen({
  id: 'conv.sessions', route: '/sessions', area: 'collab', title: 'conv.sess.title', component: SessionsScreen,
  meta: { ...base, flows: ['D4'], package: 'ui-workspace', slot: 'sidebar.sessions, workspace browser', status: 'ui-gap',
    files: { change: ['packages/client/ui-workspace/src/WorkspaceBrowser.tsx', 'packages/client/ui-workspace/src/Rows.tsx', 'packages/client/ui-workspace/src/RenameSession.tsx', 'packages/client/ui-workspace/src/ArchiveSession.tsx', 'packages/client/ui-workspace/src/PinSession.tsx'], add: ['packages/client/ui-workspace/src/SessionBrowser.tsx (search, pinned and archived views)', 'packages/client/ui-workspace/src/DeleteSession.tsx'] },
    remotes: ['session.list', 'session.search', 'session.rename', 'session.fork', 'workspace.pinSession', 'workspace.unpinSession', 'workspace.archiveSession', 'workspace.unarchiveSession', 'workspace.deleteSession (proposed)'],
    notes: 'Needs backend for delete: no Remote deletes a session, so delete is a hold-to-confirm soft delete with 8 second undo, proposed as workspace.deleteSession. Fork needs session.fork and is disabled with the Host missing it.' },
})

const s = (route: string, en: string, zh: string) => ({ route, caption: { en, zh } })
registerFlow({ id: 'D1', area: 'D', title: { en: 'New conversation', zh: '新建会话' }, steps: [
  s(ROUTES.newSession, 'The hero picks workspace and agent; the composer takes attachments, @references, / commands, plan mode, permission and model. Choose “Fix the flaky export test” and send.', '首页选择工作区和智能体；输入框支持附件、@引用、/指令、计划模式、权限与模型。选择“修复不稳定的导出测试”并发送。'),
  s('/session/s-demo', 'A finished turn: reasoning, a collapsed tool-call group, streamed Markdown, changed files and usage. Type while a turn runs to queue a message.', '一轮已完成的对话：思考、折叠的工具调用、Markdown 回复、改动文件与用量。助手工作时输入会排队。'),
] })
registerFlow({ id: 'D2', area: 'D', title: { en: 'Tool calls, approvals, questions', zh: '工具调用、审批与提问' }, steps: [
  s('/session/s-demo', 'Expand the tool group: read, search, shell with terminal output, an edit with diff, and a failed web fetch.', '展开工具组：读取、搜索、带终端输出的 shell、带 diff 的编辑，以及一次失败的网页获取。'),
  s('/session/s-2', 'An approval takes over the composer: action, target, reason, what will happen, risk and scope. Allow with Enter or deny with Esc.', '审批会接管输入框：操作、对象、原因、影响、风险与范围。Enter 允许，Esc 拒绝。'),
  s('/session/s-3', 'The agent asks a question: pick an option or type your own, then continue.', '智能体提出问题：选择选项或自己输入，然后继续。'),
  s('/session/s-plan', 'Plan review: approve to run or request changes with a note.', '方案评审：批准后执行，或附上备注要求修改。'),
  s('/session/s-demo/trajectory', 'The trajectory view lists every step with duration and tokens.', '轨迹视图按步骤列出耗时和 tokens。'),
] })
registerFlow({ id: 'D3', area: 'D', title: { en: 'Deliverables and review', zh: '交付物与评审' }, steps: [
  s('/session/s-demo', 'The turn ends with a changed-files card and a presented file. Choose Review changes.', '一轮以改动文件卡片和展示文件结束。点击“评审改动”。'),
  s('/session/s-demo/side/review', 'Review tab: diff per file, mark reviewed, accept all.', '评审标签页：逐文件查看 diff、标记已评审、全部接受。'),
] })
registerFlow({ id: 'D4', area: 'D', title: { en: 'Manage sessions', zh: '管理会话' }, steps: [
  s('/sessions', 'Search, pin, rename, fork, archive and restore. Delete asks for a long press and offers Undo.', '搜索、置顶、重命名、分支、归档与恢复。删除需长按确认，并提供撤销。'),
  s('/session/s-1', 'The same actions live in the conversation header menu; click the title to rename inline.', '同样的操作也在会话标题栏菜单里；点击标题可直接重命名。'),
] })
registerFlow({ id: 'H4', area: 'H', title: { en: 'Right sidebar', zh: '右侧边栏' }, steps: [
  s('/session/s-demo/side/files', 'Files: open a Markdown file to preview it.', '文件：打开 Markdown 文件进行预览。'),
  s('/session/s-demo/side/terminal', 'Terminal: try ls or pnpm test.', '终端：试试 ls 或 pnpm test。'),
  s('/session/s-demo/side/browser', 'Browser: sandboxed, http and https only.', '浏览器：沙箱内，仅 http 和 https。'),
  s('/session/s-plan/side/plan', 'Plan tab shows the plan under review. Use the fullscreen button to expand any tab.', '计划标签页显示待评审的方案。用全屏按钮可展开任一标签页。'),
] })
registerFlow({ id: 'F4', area: 'F', title: { en: 'Session goal', zh: '会话目标' }, steps: [
  s('/session/s-demo', 'The goal bar sits above the composer: pause, resume, complete or clear. Set one with /goal.', '目标栏在输入框上方：暂停、继续、完成或清除。用 /goal 设置。'),
] })
