/**
 * Simulated Remote methods, named after the real ones (research/inventory.md §3).
 * Every method is async, honors the simulator, records activity and revisions, and throws RemoteError.
 */
import { store } from './core.ts'
import { seedState } from './seed.ts'
import { workDomain } from './domains/work.ts'
import { entryActions } from './domains/entry.ts'
import { personalDomain } from './domains/personal.ts'
import { orgActions } from './domains/org.ts'
import { spaceDomain } from './domains/space.ts'
import { RemoteError, type Account, type Accent, type Assignment, type Automation, type AutomationRun, type Block, type Channel, type ChannelMessage, type Circle, type Comment, type Dashboard, type Id, type InboxItem, type KeyResult, type Member, type MemberRole, type Objective, type Offboarding, type Page, type Plugin, type PlanItem, type Priority, type Project, type RehireProposal, type Requisition, type Resident, type Role, type Run, type Session, type Settings, type Space, type Task, type TaskStatus, type Text, type Workspace } from './types.ts'

const now = (): number => Date.now()
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const L = (en: string, zh: string): Text => ({ en, zh })
const s = () => store.state
const spaceId = (): Id => s().currentSpaceId ?? ''
const me = (): Id => s().meId
const base = (prefix: string) => { const t = now(); return { id: store.nextId(prefix), createdAt: t, updatedAt: t, revision: 1 } }
const here = <T extends { spaceId: Id; deletedAt?: number }>(l: T[]): T[] => l.filter((e) => e.spaceId === spaceId() && !e.deletedAt)

// ---------------- task run simulator ----------------
let ticker: ReturnType<typeof setInterval> | undefined
function ensureTicker(): void {
  if (ticker) return
  ticker = setInterval(() => {
    const running = s().c.tasks.filter((t) => t.run?.status === 'running')
    if (running.length === 0) { clearInterval(ticker); ticker = undefined; return }
    for (const t of running) {
      const run = t.run as Run
      const step = run.step + 1
      if (step >= run.steps.length) {
        const done: Run = { ...run, step: run.steps.length, status: 'done', finishedAt: now(), cost: +(run.cost + 0.35).toFixed(2), outputs: [{ name: 'result.md', kind: 'doc', size: '3 KB' }, { name: 'changes.diff', kind: 'diff', size: '9 KB' }] }
        store.update('tasks', t.id, { run: done, status: 'review', review: { state: 'pending', evidence: [L('Output matches the acceptance notes.', '输出符合验收说明。'), L('No unrelated files changed.', '没有改动无关文件。')], files: 3, additions: 54, deletions: 8 } }, 'task', L('Run finished, ready for review', '运行完成，等待评审'), { verb: 'ran' })
      } else {
        store.update('tasks', t.id, { run: { ...run, step, cost: +(run.cost + 0.12).toFixed(2) } }, 'task', 'Run progress', { quiet: true })
      }
    }
  }, 1600)
}
export function resumeRuns(): void { if (s().c.tasks.some((t) => t.run?.status === 'running')) ensureTicker() }

// ---------------- helpers ----------------
function nextTaskKey(projectId: Id): string {
  const p = s().c.projects.find((x) => x.id === projectId)
  const key = p?.key ?? 'INB'
  const n = s().c.tasks.filter((t) => t.key.startsWith(key + '-')).length + 1
  return `${key}-${n}`
}
function mustTask(id: Id): Task { const t = store.get('tasks', id); if (!t) throw new RemoteError('error', 'Task not found'); return t }

export type TaskDraft = { title: Text; description?: Text; projectId?: Id; assigneeId?: Id; due?: string; priority?: Priority; labels?: Text[] }
export type TaskPatch = Partial<Pick<Task, 'title' | 'description' | 'projectId' | 'assigneeId' | 'due' | 'priority' | 'labels' | 'status'>>

// ---------------- actions ----------------
export const actions = {
  account: {
    getProfile: () => R('account.getProfile', () => s().account),
    getBalance: () => R('account.getBalance', () => { const a = s().account; return a ? { credit: a.credit, used: a.used, limit: a.limit, resetsInDays: a.resetsInDays } : null }),
    register: (a: { email: string; password: string; name?: string }) => W('account.register', () => {
      if (!a.email.includes('@')) throw new RemoteError('error', 'Enter a valid email')
      const acc: Account = { id: store.nextId('acc'), name: a.name ?? a.email.split('@')[0] ?? 'You', email: a.email, handle: '@' + (a.email.split('@')[0] ?? 'you'), hue: 255, plan: 'Free', credit: 5, used: 0, limit: 1000, resetsInDays: 30, provider: 'password' }
      store.patchRoot({ account: acc }); return acc
    }),
    signInWithPassword: (a: { email: string; password: string }) => W('account.signInWithPassword', () => {
      if (a.password === 'wrong') throw new RemoteError('error', 'Wrong email or password')
      const demo = seedState().account as Account
      store.patchRoot({ account: { ...demo, email: a.email || demo.email } }); return demo
    }),
    startOAuth: (provider: Account['provider']) => W('account.startOAuth', () => { const demo = seedState().account as Account; store.patchRoot({ account: { ...demo, provider } }); return demo }),
    updateLocalProfile: (patch: Partial<Pick<Account, 'name' | 'handle' | 'hue'>>) => W('account.updateLocalProfile', () => { const a = s().account; if (!a) throw new RemoteError('error', 'No account'); store.patchRoot({ account: { ...a, ...patch } }) }),
    signOut: () => W('account.signOut', () => { store.patchRoot({ account: null }) }),
    usageReport: () => R('account.usageReport', () => ({ days: Array.from({ length: 30 }, (_, i) => ({ day: i, tokens: Math.round(40000 + Math.sin(i / 3) * 18000 + i * 900) })), total: s().account?.used ?? 0 })),
  },

  space: {
    listSpaces: () => R('space.listSpaces', () => s().c.spaces.filter((x) => !x.deletedAt)),
    snapshot: () => R('space.snapshot', () => ({ space: s().c.spaces.find((x) => x.id === spaceId()), members: here(s().c.members) })),
    createSpace: (a: { name: string; icon?: string; accent?: Accent; purpose?: string }) => W('space.createSpace', () => {
      const sp: Space = { ...base('sp'), name: a.name, purpose: a.purpose ?? '', icon: a.icon ?? a.name.slice(0, 1).toUpperCase(), accent: a.accent ?? 'indigo', mounts: [], ownerId: me(), plan: 'Free' }
      store.insert('spaces', sp, 'space', L('Created the Space', '创建了 Space'))
      store.patchRoot({ currentSpaceId: sp.id })
      return sp
    }),
    switchSpace: (id: Id) => R('space.switchSpace', () => { store.patchRoot({ currentSpaceId: id }) }),
    renameSpace: (id: Id, name: string) => W('space.renameSpace', () => store.update('spaces', id, { name }, 'space', L('Renamed the Space', '重命名了 Space'))),
    updateSettings: (id: Id, patch: Partial<Pick<Space, 'accent' | 'icon' | 'purpose'>>) => W('space.updateSettings', () => store.update('spaces', id, patch, 'space', L('Updated Space settings', '更新了 Space 设置'))),
    setArchived: (id: Id, archived: boolean) => W('space.setArchived', () => archived ? store.archive('spaces', id, 'space') : store.restore('spaces', id, 'space')),
    attachMount: (id: Id, path: string) => W('space.attachMount', () => { const sp = store.get('spaces', id); if (!sp) throw new RemoteError('error', 'Space not found'); return store.update('spaces', id, { mounts: [...sp.mounts, { id: store.nextId('mt'), path, synced: true }] }, 'space', L('Linked a folder', '关联了文件夹')) }),
    detachMount: (id: Id, mountId: Id) => W('space.detachMount', () => { const sp = store.get('spaces', id); if (!sp) throw new RemoteError('error', 'Space not found'); return store.update('spaces', id, { mounts: sp.mounts.filter((m) => m.id !== mountId) }, 'space', L('Unlinked a folder', '取消关联文件夹')) }),
    inviteMember: (a: { name: string; email?: string; role: MemberRole }) => W('space.inviteMember', () => {
      const m: Member = { ...base('m'), spaceId: spaceId(), name: a.name, email: a.email ?? '', title: '', role: a.role, hue: Math.round(Math.random() * 360), lastSeenAt: 0, invitedAt: now() }
      return store.insert('members', m, 'member', L('Invited a member', '邀请了成员'))
    }),
    setRole: (id: Id, role: MemberRole) => W('space.setRole', () => store.update('members', id, { role }, 'member', L('Changed role', '更改了角色'))),
    setDisplayName: (id: Id, name: string) => W('space.setDisplayName', () => store.update('members', id, { name }, 'member', L('Renamed', '重命名'))),
    removeMember: (id: Id) => W('space.removeMember', () => store.softDelete('members', id, 'member')),
    resetPassword: (id: Id) => W('space.resetPassword', () => { if (!store.get('members', id)) throw new RemoteError('error', 'Member not found'); return { temporary: 'moon-' + Math.random().toString(36).slice(2, 8) } }),

    // pages
    createPage: (a: { title: Text; parentId?: Id }) => W('space.createPage', () => { const p: Page = { ...base('pg'), spaceId: spaceId(), title: a.title, icon: '📄', blocks: [], comments: [], audience: 'space', ...(a.parentId ? { parentId: a.parentId } : {}) }; return store.insert('pages', p, 'page', L('Created the page', '创建了页面')) }),
    editBlocks: (id: Id, blocks: Block[], expectedRevision?: number) => W('space.editBlocks', () => store.update('pages', id, { blocks }, 'page', L('Edited the page', '编辑了页面'), expectedRevision != null ? { expectedRevision } : {})),
    updatePage: (id: Id, patch: Partial<Pick<Page, 'title' | 'icon' | 'audience'>>) => W('space.updatePage', () => store.update('pages', id, patch, 'page', L('Updated the page', '更新了页面'))),
    addComment: (id: Id, body: Text) => W('space.addComment', () => { const p = store.get('pages', id); if (!p) throw new RemoteError('error', 'Page not found'); const c: Comment = { id: store.nextId('cm'), authorId: me(), at: now(), body }; return store.update('pages', id, { comments: [...p.comments, c] }, 'page', L('Commented', '发表了评论')) }),
    pageRevisions: (id: Id) => R('space.pageRevisions', () => s().revisions[id] ?? []),
    restorePageRevision: (id: Id, revId: Id) => W('space.restorePageRevision', () => {
      const r = (s().revisions[id] ?? []).find((x) => x.id === revId)
      if (!r) throw new RemoteError('error', 'Revision not found')
      const before = r.before as Page
      return store.update('pages', id, { title: before.title, blocks: before.blocks, icon: before.icon }, 'page', L(`Restored revision ${r.rev}`, `恢复到版本 ${r.rev}`), { verb: 'restored' })
    }),
    trashPage: (id: Id) => W('space.trashPage', () => store.softDelete('pages', id, 'page')),
    untrashPage: (id: Id) => W('space.untrashPage', () => { store.restore('pages', id, 'page') }),
    sweepTrash: () => W('space.sweepTrash', () => { for (const t of ['pages', 'tasks'] as const) for (const e of s().c[t].filter((x) => x.deletedAt)) store.purge(t, e.id) }),

    // projects
    saveProject: (a: { id?: Id; name: Text; goal?: Text; ownerId?: Id; memberIds?: Id[]; folder?: string }, expectedRevision?: number) => W('space.saveProject', () => {
      if (a.id) return store.update('projects', a.id, { name: a.name, ...(a.goal != null ? { goal: a.goal } : {}), ...(a.ownerId ? { ownerId: a.ownerId } : {}), ...(a.memberIds ? { memberIds: a.memberIds } : {}) }, 'project', L('Edited the project', '编辑了项目'), expectedRevision != null ? { expectedRevision } : {})
      const key = (typeof a.name === 'string' ? a.name : a.name.en).replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'PRJ'
      const p: Project = { ...base('p'), spaceId: spaceId(), key, name: a.name, goal: a.goal ?? '', ownerId: a.ownerId ?? me(), memberIds: a.memberIds ?? [me()], health: 'on-track', state: 'active', milestones: [], ...(a.folder ? { folder: a.folder } : {}) }
      return store.insert('projects', p, 'project', L('Created the project', '创建了项目'))
    }),
    readProject: (id: Id) => R('space.readProject', () => { const p = store.get('projects', id); if (!p) throw new RemoteError('error', 'Project not found'); return { project: p, tasks: s().c.tasks.filter((t) => t.projectId === id && !t.deletedAt) } }),

    // tasks (C4–C6)
    saveTask: (a: { id: Id; patch: TaskPatch; expectedRevision?: number } | { draft: TaskDraft }) => W('space.saveTask', () => {
      if ('draft' in a) {
        const d = a.draft
        const t: Task = { ...base('t'), spaceId: spaceId(), key: nextTaskKey(d.projectId ?? ''), title: d.title, description: d.description ?? '', projectId: d.projectId ?? '', ...(d.assigneeId ? { assigneeId: d.assigneeId } : {}), creatorId: me(), status: 'todo', priority: d.priority ?? 'medium', ...(d.due ? { due: d.due } : {}), labels: d.labels ?? [], plan: [], comments: [] }
        return store.insert('tasks', t, 'task', L('Created the task', '创建了任务'))
      }
      const cur = mustTask(a.id)
      const changed = Object.keys(a.patch)
      const summary: Text = changed.length === 1 && changed[0] === 'assigneeId' ? L('Reassigned the task', '重新分配了任务') : L(`Edited ${changed.join(', ')}`, `修改了 ${changed.join('、')}`)
      void cur
      return store.update('tasks', a.id, a.patch, 'task', summary, a.expectedRevision != null ? { expectedRevision: a.expectedRevision } : {})
    }),
    uiSpaceNewTask: (title: Text) => W('space.uiSpaceNewTask', () => {
      const t: Task = { ...base('t'), spaceId: spaceId(), key: nextTaskKey(''), title, description: '', projectId: '', creatorId: me(), status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] }
      return store.insert('tasks', t, 'task', L('Captured a task', '快速记录了任务'))
    }),
    transitionTask: (id: Id, status: TaskStatus, expectedRevision?: number) => W('space.transitionTask', () => {
      const t = mustTask(id)
      const verbText: Record<TaskStatus, Text> = { todo: L('Moved to to do', '移到待办'), doing: L('Started the task', '开始了任务'), review: L('Sent for review', '提交评审'), done: L('Completed the task', '完成了任务'), cancelled: L('Cancelled the task', '取消了任务') }
      return store.update('tasks', id, { status, ...(status === 'done' && t.review ? { review: { ...t.review, state: 'accepted' as const } } : {}) }, 'task', verbText[status], { ...(expectedRevision != null ? { expectedRevision } : {}), verb: status === 'done' ? 'completed' : 'updated' })
    }),
    cancelTask: (id: Id) => W('space.cancelTask', () => store.update('tasks', id, { status: 'cancelled' }, 'task', L('Cancelled the task', '取消了任务'))),
    reopenTask: (id: Id) => W('space.reopenTask', () => store.update('tasks', id, { status: 'todo' }, 'task', L('Reopened the task', '重新打开了任务'))),
    addTaskComment: (id: Id, body: Text) => W('teams.sendMessage', () => { const t = mustTask(id); const c: Comment = { id: store.nextId('cm'), authorId: me(), at: now(), body }; return store.update('tasks', id, { comments: [...t.comments, c] }, 'task', L('Commented', '发表了评论'), { verb: 'commented' }) }),
    savePlan: (id: Id, plan: PlanItem[]) => W('space.savePlan', () => store.update('tasks', id, { plan }, 'task', L('Updated the plan', '更新了计划'))),
    acceptPlanItem: (id: Id, itemId: Id) => W('space.acceptPlanItem', () => { const t = mustTask(id); return store.update('tasks', id, { plan: t.plan.map((p) => (p.id === itemId ? { ...p, status: 'accepted' as const } : p)) }, 'task', L('Accepted a plan item', '采纳了一个计划项')) }),
    dropPlanItem: (id: Id, itemId: Id) => W('space.dropPlanItem', () => { const t = mustTask(id); return store.update('tasks', id, { plan: t.plan.map((p) => (p.id === itemId ? { ...p, status: 'dropped' as const } : p)) }, 'task', L('Dropped a plan item', '舍弃了一个计划项')) }),
    /** Ask the assignee agent to draft a plan. */
    draftPlan: (id: Id) => W('space.savePlan', () => {
      const t = mustTask(id)
      const plan: PlanItem[] = [{ id: store.nextId('pi'), title: L('Read the brief and related pages', '阅读简报与相关页面'), status: 'proposed' }, { id: store.nextId('pi'), title: L('Produce a first draft', '产出初稿'), status: 'proposed' }, { id: store.nextId('pi'), title: L('Self-check against the description', '对照描述自检'), status: 'proposed' }]
      return store.update('tasks', id, { plan }, 'task', L('Drafted a plan', '起草了计划'), { verb: 'planned' }) ?? t
    }),
    startRun: (id: Id) => W('space.startRun', () => {
      const t = mustTask(id)
      if (!t.assigneeId?.startsWith('a-')) throw new RemoteError('error', 'Assign an agent first')
      const run: Run = { id: store.nextId('run'), status: 'running', startedAt: now(), step: 0, steps: [L('Reading the brief', '阅读简报'), L('Gathering inputs', '收集输入'), L('Drafting the result', '起草结果'), L('Self-check', '自检')], cost: 0, outputs: [] }
      const { review: _r, ...rest } = t
      void _r; void rest
      const out = store.update('tasks', id, { run, status: 'doing', review: undefined }, 'task', L('Started a run', '开始了一次运行'), { verb: 'ran' })
      ensureTicker()
      return out
    }),
    acceptRun: (id: Id) => W('space.acceptRun', () => { const t = mustTask(id); return store.update('tasks', id, { status: 'done', ...(t.review ? { review: { ...t.review, state: 'accepted' as const } } : {}) }, 'task', L('Accepted the run', '接受了运行结果'), { verb: 'completed' }) }),
    rejectPreview: (id: Id, note: Text) => W('space.rejectPreview', () => { const t = mustTask(id); return store.update('tasks', id, { status: 'doing', ...(t.review ? { review: { ...t.review, state: 'changes' as const, note } } : {}) }, 'task', L('Requested changes', '请求修改')) }),
    trashTask: (id: Id) => W('space.trashTask', () => store.softDelete('tasks', id, 'task')),
    untrashTask: (id: Id) => W('space.untrashTask', () => { store.restore('tasks', id, 'task') }),
    purgeTask: (id: Id) => W('space.purgeTask', () => { store.purge('tasks', id) }),
    taskHistory: (id: Id) => R('teams.history', () => s().revisions[id] ?? []),
    restoreTaskRevision: (id: Id, revId: Id) => W('space.restoreTaskRevision', () => {
      const r = (s().revisions[id] ?? []).find((x) => x.id === revId)
      if (!r) throw new RemoteError('error', 'Revision not found')
      const b = r.before as Task
      return store.update('tasks', id, { title: b.title, description: b.description, status: b.status, priority: b.priority, assigneeId: b.assigneeId, due: b.due, projectId: b.projectId }, 'task', L(`Restored revision ${r.rev}`, `恢复到版本 ${r.rev}`), { verb: 'restored' })
    }),
  },

  teams: {
    overview: () => R('teams.overview', () => ({ projects: here(s().c.projects), tasks: here(s().c.tasks) })),
    tasks: () => R('teams.tasks', () => here(s().c.tasks)),
    task: (id: Id) => R('teams.task', () => mustTask(id)),
    activity: () => R('teams.activity', () => s().activity.slice(0, 50)),
  },

  session: {
    list: () => R('session.list', () => s().c.sessions.filter((x) => !x.deletedAt && !x.archivedAt)),
    create: (a: { text: Text; workspaceId?: Id }) => W('session.create', () => {
      const t = now()
      const x: Session = { ...base('s'), title: typeof a.text === 'string' ? a.text.slice(0, 40) : a.text, ...(a.workspaceId ? { workspaceId: a.workspaceId } : {}), model: s().settings.defaultModel, preset: L('General', '通用'), pinned: false, status: 'running', messages: [{ id: store.nextId('msg'), role: 'user', text: a.text, at: t }] }
      return store.insert('sessions', x, 'session', L('Started a session', '开始了会话'))
    }),
    prompt: (id: Id, text: Text) => W('session.prompt', () => {
      const x = store.get('sessions', id)
      if (!x) throw new RemoteError('error', 'Session not found')
      const reply = L('Understood. I will look into this and report back with what I find.', '明白了。我会先调查，再向你汇报发现。')
      return store.update('sessions', id, { messages: [...x.messages, { id: store.nextId('msg'), role: 'user', text, at: now() }, { id: store.nextId('msg'), role: 'assistant', text: reply, at: now() + 1 }], status: 'idle' }, 'session', 'Prompt', { quiet: true })
    }),
    rename: (id: Id, title: string) => W('session.rename', () => store.update('sessions', id, { title }, 'session', L('Renamed the session', '重命名了会话'))),
    pinSession: (id: Id, pinned: boolean) => W('workspace.pinSession', () => store.update('sessions', id, { pinned }, 'session', pinned ? L('Pinned', '已置顶') : L('Unpinned', '已取消置顶'))),
    archiveSession: (id: Id) => W('workspace.archiveSession', () => store.archive('sessions', id, 'session')),
    unarchiveSession: (id: Id) => W('workspace.unarchiveSession', () => { store.restore('sessions', id, 'session') }),
    fork: (id: Id) => W('session.fork', () => { const x = store.get('sessions', id); if (!x) throw new RemoteError('error', 'Session not found'); const f: Session = { ...x, ...base('s'), title: typeof x.title === 'string' ? x.title + ' (fork)' : { en: x.title.en + ' (fork)', zh: x.title.zh + '（分支）' }, forkOf: id, pinned: false }; return store.insert('sessions', f, 'session', L('Forked the session', '分支了会话')) }),
    decideApproval: (id: Id, msgId: Id, ok: boolean, scope?: 'once' | 'hour' | 'always') => W('session.approval', () => { const x = store.get('sessions', id); if (!x) throw new RemoteError('error', 'Session not found'); return store.update('sessions', id, { status: 'idle', messages: x.messages.map((m) => (m.id === msgId && m.approval ? { ...m, approval: { ...m.approval, status: ok ? 'approved' as const : 'denied' as const, ...(scope ? { scope } : {}) } } : m)) }, 'session', ok ? L('Approved', '已批准') : L('Denied', '已拒绝')) }),
    search: (q: string) => R('session.search', () => s().c.sessions.filter((x) => JSON.stringify(x.title).toLowerCase().includes(q.toLowerCase()))),
  },
  workspace: {
    create: (a: { name: string; path: string }) => W('workspace.create', () => { const w: Workspace = { ...base('ws'), ...a }; return store.insert('workspaces', w, 'workspace', L('Added a workspace', '添加了工作区')) }),
    rename: (id: Id, name: string) => W('workspace.rename', () => store.update('workspaces', id, { name }, 'workspace', L('Renamed', '重命名'))),
    delete: (id: Id) => W('workspace.delete', () => store.softDelete('workspaces', id, 'workspace')),
  },

  chatPage: {
    listChannels: () => R('chatPage.listChannels', () => here(s().c.channels)),
    getTimeline: (channelId: Id) => R('chatPage.getTimeline', () => s().c.messages.filter((m) => m.channelId === channelId && !m.deletedAt).sort((a, b) => a.at - b.at)),
    post: (channelId: Id, body: Text) => W('chatPage.post', () => { const m: ChannelMessage = { ...base('cm'), channelId, authorId: me(), body, at: now() }; return store.insert('messages', m, 'message', L('Posted a message', '发布了消息')) }),
    reassign: (id: Id, toId: Id) => W('chatPage.reassign', () => store.update('messages', id, { card: { kind: 'reassign', toId } }, 'message', L('Reassigned', '重新分配'))),
    freeze: (id: Id) => W('chatPage.freeze', () => store.update('messages', id, { card: { kind: 'freeze' } }, 'message', L('Froze the agent', '冻结了智能体'))),
    escalate: (id: Id, toId: Id) => W('chatPage.escalate', () => store.update('messages', id, { card: { kind: 'escalate', toId } }, 'message', L('Escalated', '已升级'))),
    convertToTask: (id: Id) => W('chatPage.convertToTask', () => {
      const m = store.get('messages', id)
      if (!m) throw new RemoteError('error', 'Message not found')
      const t: Task = { ...base('t'), spaceId: spaceId(), key: nextTaskKey(''), title: m.body, description: '', projectId: '', creatorId: me(), status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] }
      store.insert('tasks', t, 'task', L('Created from a message', '由消息创建'))
      store.update('messages', id, { taskId: t.id }, 'message', L('Converted to a task', '已转为任务'))
      return t
    }),
    createChannel: (a: { name: string; topic?: string }) => W('chatPage.createChannel', () => { const c: Channel = { ...base('ch'), spaceId: spaceId(), name: a.name, topic: a.topic ?? '', memberIds: [me()], unread: 0 }; return store.insert('channels', c, 'channel', L('Created a channel', '创建了频道')) }),
  },

  inbox: {
    list: () => R('inbox.list', () => here(s().c.inbox)),
    decide: (id: Id, decision: 'approve' | 'reject' | 'done') => W('inbox.decide', () => store.update('inbox', id, { state: decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'done', needsYou: false }, 'inbox', L(`Decided: ${decision}`, `已决定：${decision}`), { verb: 'decided' })),
    setLater: (id: Id, hours = 4) => W('inbox.setLater', () => store.update('inbox', id, { state: 'later', laterUntil: now() + hours * 3600_000 }, 'inbox', L('Snoozed', '已稍后处理'))),
    reply: (id: Id, body: Text) => W('inbox.reply', () => { const i = store.get('inbox', id); if (!i) throw new RemoteError('error', 'Item not found'); return store.update('inbox', id, { replies: [...i.replies, { id: store.nextId('cm'), authorId: me(), at: now(), body }] }, 'inbox', L('Replied', '已回复')) }),
    reopen: (id: Id) => W('inbox.reopen', () => store.update('inbox', id, { state: 'open' }, 'inbox', L('Reopened', '重新打开'))),
  },



  goalsPage: {
    getTree: () => R('goalsPage.getTree', () => ({ northStar: s().northStar, objectives: here(s().c.objectives) })),
    setNorthStar: (text: Text, metric: Text) => W('goalsPage.setNorthStar', () => { store.patchRoot({ northStar: { text, metric } }) }),
    createObjective: (a: { title: Text; ownerId?: Id; start: string; end: string }) => W('goalsPage.createObjective', () => { const o: Objective = { ...base('o'), spaceId: spaceId(), title: a.title, ownerId: a.ownerId ?? me(), start: a.start, end: a.end, krs: [], confidence: 'on-track' }; return store.insert('objectives', o, 'objective', L('Created an objective', '创建了目标')) }),
    updateObjective: (id: Id, patch: Partial<Pick<Objective, 'title' | 'confidence' | 'end'>>) => W('goalsPage.updateObjective', () => store.update('objectives', id, patch, 'objective', L('Edited the objective', '编辑了目标'))),
    removeObjective: (id: Id) => W('goalsPage.removeObjective', () => store.softDelete('objectives', id, 'objective')),
    addKeyResult: (id: Id, a: { title: Text; start: number; target: number; unit: string; kind: 'manual' | 'metric' }) => W('goalsPage.addKeyResult', () => { const o = store.get('objectives', id); if (!o) throw new RemoteError('error', 'Objective not found'); const k: KeyResult = { id: store.nextId('k'), title: a.title, kind: a.kind, start: a.start, target: a.target, current: a.start, unit: a.unit, checkIns: [] }; return store.update('objectives', id, { krs: [...o.krs, k] }, 'objective', L('Added a key result', '添加了关键结果')) }),
    checkIn: (id: Id, krId: Id, value: number, note?: Text) => W('goalsPage.checkIn', () => { const o = store.get('objectives', id); if (!o) throw new RemoteError('error', 'Objective not found'); return store.update('objectives', id, { krs: o.krs.map((k) => (k.id === krId ? { ...k, current: value, checkIns: [...k.checkIns, { at: now(), value, ...(note ? { note } : {}) }] } : k)) }, 'objective', L('Checked in', '已更新进度')) }),
  },

  schedule: {
    list: () => R('schedule.list', () => here(s().c.automations)),
    create: (a: { kind: 'schedule' | 'rule'; name: Text; when: Text; what: Text; whoId: Id; needsApproval: boolean }) => W('schedule.create', () => { const x: Automation = { ...base('au'), spaceId: spaceId(), ...a, enabled: true, nextRunAt: now() + 3600_000 }; return store.insert('automations', x, 'automation', L('Created an automation', '创建了自动化')) }),
    update: (id: Id, patch: Partial<Pick<Automation, 'name' | 'when' | 'what' | 'whoId' | 'needsApproval' | 'enabled'>>, expectedRevision?: number) => W('schedule.update', () => store.update('automations', id, patch, 'automation', L('Edited the automation', '编辑了自动化'), expectedRevision != null ? { expectedRevision } : {})),
    delete: (id: Id) => W('schedule.delete', () => store.softDelete('automations', id, 'automation')),
    history: (id: Id) => R('schedule.history', () => s().c.automationRuns.filter((r) => r.automationId === id).sort((a, b) => b.at - a.at)),
    test: (id: Id) => W('automationsPage.test', () => { const a = store.get('automations', id); if (!a) throw new RemoteError('error', 'Automation not found'); const r: AutomationRun = { ...base('ar'), automationId: id, at: now(), status: 'skipped', ms: 420, summary: L('Dry run: nothing was changed.', '试运行：未做任何改动。') }; return store.insert('automationRuns', r, 'automation-run', L('Dry run', '试运行')) }),
  },

  signalsPage: {
    listStories: () => R('signalsPage.listStories', () => here(s().c.stories)),
    save: (id: Id, saved: boolean) => W('signalsPage.save', () => store.update('stories', id, { saved }, 'story', saved ? L('Saved a story', '收藏了信号') : L('Unsaved', '取消收藏'))),
  },
  dashboardPage: {
    list: () => R('dashboardPage.list', () => here(s().c.dashboards)),
    get: (id: Id) => R('dashboardPage.get', () => { const d = store.get('dashboards', id); if (!d) throw new RemoteError('error', 'Dashboard not found'); return d }),
    create: (name: Text) => W('dashboardPage.create', () => { const d: Dashboard = { ...base('db'), spaceId: spaceId(), name, summary: '', cards: [], shared: false }; return store.insert('dashboards', d, 'dashboard', L('Created a dashboard', '创建了仪表盘')) }),
    save: (id: Id, patch: Partial<Pick<Dashboard, 'name' | 'cards' | 'shared'>>) => W('dashboardPage.save', () => store.update('dashboards', id, patch, 'dashboard', L('Edited the dashboard', '编辑了仪表盘'))),
    rewriteSummary: (id: Id) => W('dashboardPage.rewriteSummary', () => store.update('dashboards', id, { summary: L('Summary refreshed: key figures are steady and no card needs attention.', '摘要已刷新：关键数字平稳，没有需要关注的卡片。') }, 'dashboard', L('Rewrote the summary', '重写了摘要'))),
  },

  pluginManager: {
    setBundleEnabled: (id: Id, enabled: boolean) => W('pluginManager.setBundleEnabled', () => store.update('plugins', id, { enabled }, 'plugin', enabled ? L('Enabled', '已启用') : L('Disabled', '已停用'))),
    removeBundle: (id: Id) => W('pluginManager.removeBundle', () => store.softDelete('plugins', id, 'plugin')),
    install: (id: Id) => W('pluginManager.install', () => { const p: Plugin | undefined = store.get('plugins', id); if (!p) throw new RemoteError('error', 'Plugin not found'); return store.update('plugins', id, { kind: 'installed', enabled: true }, 'plugin', L('Installed', '已安装')) }),
  },
  settings: {
    update: (patch: Partial<Settings>) => W('settings.update', () => { store.patchRoot({ settings: { ...s().settings, ...patch } }) }),
  },
  knowledgePage: {
    ask: (q: string) => W('knowledgePage.ask', () => ({ question: q, answer: L('Seven of twelve onboarding interviews mention SSO as a prerequisite to inviting teammates.', '十二场引导访谈中有七场提到，邀请队友之前必须先配置 SSO。'), sources: [{ title: L('Onboarding interview notes', '引导访谈笔记'), id: 'pg-research' }, { title: L('Churn survey draft', '流失问卷草稿'), id: 'pg-ret' }] })),
    saveAsPage: (title: Text, body: Text) => W('knowledgePage.saveAsPage', () => { const p: Page = { ...base('pg'), spaceId: spaceId(), title, icon: '💡', blocks: [{ id: store.nextId('b'), type: 'p', text: body }], comments: [], audience: 'space' }; return store.insert('pages', p, 'page', L('Saved an answer as a page', '把回答保存为页面')) }),
  },

  ...workDomain,
  ...entryActions,
  ...personalDomain,
  ...orgActions,
  ...spaceDomain,

  /** Lab-only controls. */
  dev: {
    resetDemo: () => { store.resetDemo(); resumeRuns() },
    enterFirstRun: () => { store.enterFirstRun() },
    undo: (token: string) => store.undo(token),
  },
}
export type Actions = typeof actions
