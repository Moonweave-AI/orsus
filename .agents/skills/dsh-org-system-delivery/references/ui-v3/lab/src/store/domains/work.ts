/**
 * Work / automation / insight domain actions (projects, task lifecycle fixes, automations, goals, signals, dashboards).
 * Wired into the shared actions object with one spread (`...workDomain`). Names follow the real Remote methods;
 * namespaces that already exist in actions.ts carry an `Ext` suffix so the spread never replaces them.
 */
import { store } from '../core.ts'
import { RemoteError, type Automation, type DashCard, type Id, type Milestone, type Objective, type Project, type Run, type Task, type TaskStatus, type Text } from '../types.ts'

const now = (): number => Date.now()
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const L = (en: string, zh: string): Text => ({ en, zh })
const s = () => store.state
const spaceId = (): Id => s().currentSpaceId ?? ''
const me = (): Id => s().meId
const base = (prefix: string) => { const t = now(); return { id: store.nextId(prefix), createdAt: t, updatedAt: t, revision: 1 } }
const day = (n: number): string => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

function mustProject(id: Id): Project { const p = store.get('projects', id); if (!p) throw new RemoteError('error', 'Project not found'); return p }
function mustTask(id: Id): Task { const t = store.get('tasks', id); if (!t) throw new RemoteError('error', 'Task not found'); return t }
function mustAutomation(id: Id): Automation { const a = store.get('automations', id); if (!a) throw new RemoteError('error', 'Automation not found'); return a }
function mustObjective(id: Id): Objective { const o = store.get('objectives', id); if (!o) throw new RemoteError('error', 'Objective not found'); return o }

/** Unique 2-4 letter project key; Latin letters of the name when present, otherwise `P` + a counter. */
function projectKey(name: string): string {
  const taken = new Set(s().c.projects.map((p) => p.key))
  const latin = name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase()
  let key = latin.length >= 2 ? latin : 'PRJ'
  for (let i = 2; taken.has(key); i++) key = (latin.length >= 2 ? latin : 'PRJ').slice(0, 3) + i
  return key
}

export interface AutomationSpec {
  kind: 'schedule' | 'rule'
  /** Schedule: preset id (`daily`, `weekdays`, `weekly`, `monthly`, `hourly`) or custom text. Rule: event id. */
  trigger: string
  /** Time of day (`HH:mm`) for schedules; threshold text for rules. */
  at?: string
  condition?: string
  action: string
  channel?: string
}
export interface DryRunResult { ok: boolean; wouldRun: number; samples: Text[]; needsApproval: boolean; warnings: Text[]; ms: number }

const TRIGGER_TEXT: Record<string, Text> = {
  hourly: L('Every hour', '每小时'), daily: L('Every day', '每天'), weekdays: L('Weekdays', '工作日'), weekly: L('Every Monday', '每周一'), monthly: L('Day 1 of each month', '每月 1 日'),
  'refund-large': L('When a refund request is above the limit', '当退款申请超过限额时'), 'task-review': L('When a task enters review', '当任务进入评审时'),
  'kr-risk': L('When a key result drops to at-risk', '当关键结果降为有风险时'), 'signal-urgent': L('When an urgent signal arrives', '当出现紧急信号时'), 'run-failed': L('When an agent run fails', '当智能体运行失败时'),
}
/** Sentence form of a spec, used for the saved `when` text and the live preview. */
export function composeWhen(spec: AutomationSpec): Text {
  const base = TRIGGER_TEXT[spec.trigger] ?? spec.trigger
  const at = spec.at ? (typeof base === 'string' ? `${base} ${spec.at}` : { en: `${base.en} ${spec.at}`, zh: `${base.zh} ${spec.at}` }) : base
  if (!spec.condition) return at
  return typeof at === 'string' ? `${at}, ${spec.condition}` : { en: `${at.en}, ${spec.condition}`, zh: `${at.zh}，${spec.condition}` }
}

export const workDomain = {
  // ---------------- projects (C1, C2) ----------------
  projectsExt: {
    create: (a: { name: string; goal?: string; ownerId: Id; memberIds: Id[]; folder?: string }) => W('space.saveProject', () => {
      const members = [...new Set([a.ownerId, ...a.memberIds])]
      const p: Project = { ...base('p'), spaceId: spaceId(), key: projectKey(a.name), name: a.name, goal: a.goal ?? '', ownerId: a.ownerId, memberIds: members, health: 'on-track', state: 'active', milestones: [], ...(a.folder ? { folder: a.folder } : {}) }
      return store.insert('projects', p, 'project', L('Created the project', '创建了项目'))
    }),
    /** `space.applyProject`: persists edits with an optional optimistic revision check. */
    update: (id: Id, patch: Partial<Pick<Project, 'name' | 'goal' | 'ownerId' | 'memberIds' | 'roles' | 'health' | 'milestones' | 'folder'>>, expectedRevision?: number) => W('space.applyProject', () =>
      store.update('projects', id, patch, 'project', L('Edited the project', '编辑了项目'), expectedRevision != null ? { expectedRevision } : {})),
    addMilestone: (id: Id, title: string, due: string) => W('space.applyProject', () => {
      const p = mustProject(id)
      const m: Milestone = { id: store.nextId('ms'), title, due, done: false }
      return store.update('projects', id, { milestones: [...p.milestones, m] }, 'project', L('Added a milestone', '添加了里程碑'))
    }),
    toggleMilestone: (id: Id, msId: Id) => W('space.applyProject', () => {
      const p = mustProject(id)
      return store.update('projects', id, { milestones: p.milestones.map((m) => (m.id === msId ? { ...m, done: !m.done } : m)) }, 'project', L('Updated a milestone', '更新了里程碑'))
    }),
    /** Undo for a just-created project: soft delete with an undo token. */
    discard: (id: Id) => W('space.saveProject', () => store.softDelete('projects', id, 'project')),
    undiscard: (id: Id) => W('space.saveProject', () => { store.restore('projects', id, 'project') }),
    /** be-gap: no Remote archives a project today; soft archive with undo. */
    archive: (id: Id) => W('space.setProjectArchived', () => store.archive('projects', id, 'project')),
    restore: (id: Id) => W('space.setProjectArchived', () => { store.restore('projects', id, 'project') }),
    /** `space.graphOverview`: nodes and edges for the graph view. */
    graph: (id: Id) => R('space.graphOverview', () => {
      const p = mustProject(id)
      const tasks = s().c.tasks.filter((t) => t.projectId === id && !t.deletedAt)
      return { project: p, tasks }
    }),
  },

  // ---------------- task lifecycle (C5, C6, C7) ----------------
  taskExt: {
    /** Board drop: moving to review creates a pending review, moving to done accepts it, leaving done clears the acceptance. */
    move: (id: Id, status: TaskStatus, expectedRevision?: number) => W('space.transitionTask', () => {
      const t = mustTask(id)
      if (t.status === status) return t
      const patch: Partial<Task> = { status }
      if (status === 'review' && t.assigneeId) patch.review = { state: 'pending', evidence: t.review?.evidence ?? [L('Owner marked this ready for review.', '负责人标记为可评审。')], files: t.review?.files ?? 0, additions: t.review?.additions ?? 0, deletions: t.review?.deletions ?? 0 }
      if (status === 'done' && t.review) patch.review = { ...t.review, state: 'accepted' }
      if (status !== 'done' && status !== 'review' && t.review?.state === 'accepted') delete patch.review
      return store.update('tasks', id, patch, 'task', L('Moved the task', '移动了任务'), { ...(expectedRevision != null ? { expectedRevision } : {}), verb: status === 'done' ? 'completed' : 'updated' })
    }),
    /** Reopen a done or cancelled task. The acceptance is cleared so a task never shows Done with a re-acceptance banner (C6). */
    reopen: (id: Id, reason?: string) => W('space.reopenTask', () => {
      const t = mustTask(id)
      const out = store.update('tasks', id, { status: t.assigneeId?.startsWith('a-') ? 'doing' : 'todo', review: undefined }, 'task', L('Reopened the task', '重新打开了任务'), { verb: 'reopened' })
      if (reason) store.update('tasks', id, { comments: [...out.comments, { id: store.nextId('cm'), authorId: me(), at: now(), body: reason }] }, 'task', L('Commented', '发表了评论'), { verb: 'commented' })
      return out
    }),
    /** Cancel with undo token: status returns to its previous value. */
    cancel: (id: Id) => W('space.cancelTask', () => {
      const t = mustTask(id)
      const prev = t.status
      store.update('tasks', id, { status: 'cancelled' }, 'task', L('Cancelled the task', '取消了任务'), { verb: 'cancelled' })
      return { prev }
    }),
    stopRun: (id: Id) => W('space.cancelTask', () => {
      const t = mustTask(id)
      if (!t.run || t.run.status !== 'running') return t
      const run: Run = { ...t.run, status: 'cancelled', finishedAt: now() }
      return store.update('tasks', id, { run, status: 'todo' }, 'task', L('Stopped the run', '停止了运行'), { verb: 'stopped' })
    }),
    /** Add a plan step by hand (the assignee draft is optional). */
    addPlanItem: (id: Id, title: string) => W('space.savePlan', () => {
      const t = mustTask(id)
      return store.update('tasks', id, { plan: [...t.plan, { id: store.nextId('pi'), title, status: 'accepted' as const }] }, 'task', L('Updated the plan', '更新了计划'))
    }),
  },

  // ---------------- automations (F1, F2) ----------------
  automationsPage: {
    save: (a: { id?: Id; name: string; spec: AutomationSpec; whoId: Id; needsApproval: boolean; enabled?: boolean }, expectedRevision?: number) => W('automationsPage.save', () => {
      const when = composeWhen(a.spec)
      const what: Text = a.spec.channel ? `${a.spec.action} → ${a.spec.channel}` : a.spec.action
      const specRec: Record<string, string> = { trigger: a.spec.trigger, action: a.spec.action, ...(a.spec.at ? { at: a.spec.at } : {}), ...(a.spec.condition ? { condition: a.spec.condition } : {}), ...(a.spec.channel ? { channel: a.spec.channel } : {}) }
      if (a.id) {
        return store.update('automations', a.id, { kind: a.spec.kind, name: a.name, when, what, whoId: a.whoId, needsApproval: a.needsApproval, spec: specRec, ...(a.enabled != null ? { enabled: a.enabled } : {}) }, 'automation', L('Edited the automation', '编辑了自动化'), expectedRevision != null ? { expectedRevision } : {})
      }
      const x: Automation = { ...base('au'), spaceId: spaceId(), kind: a.spec.kind, name: a.name, when, what, whoId: a.whoId, needsApproval: a.needsApproval, enabled: a.enabled ?? true, spec: specRec, ...(a.spec.kind === 'schedule' ? { nextRunAt: now() + 3600_000 } : {}) }
      return store.insert('automations', x, 'automation', L('Created an automation', '创建了自动化'))
    }),
    setEnabled: (id: Id, enabled: boolean) => W('schedule.update', () => store.update('automations', id, { enabled, ...(enabled ? { nextRunAt: now() + 3600_000 } : {}) }, 'automation', enabled ? L('Enabled the automation', '启用了自动化') : L('Paused the automation', '暂停了自动化'), { verb: enabled ? 'enabled' : 'paused' })),
    /** Dry run: evaluates the spec against current data and reports what would happen; nothing is changed. */
    test: (a: { spec: AutomationSpec; whoId: Id; needsApproval: boolean }) => R('automationsPage.test', (): DryRunResult => {
      const warnings: Text[] = []
      let wouldRun = 1
      const samples: Text[] = []
      const t = s().c.tasks.filter((x) => !x.deletedAt)
      if (a.spec.kind === 'rule') {
        if (a.spec.trigger === 'task-review') { const n = t.filter((x) => x.status === 'review'); wouldRun = n.length; for (const x of n.slice(0, 3)) samples.push(x.title) }
        else if (a.spec.trigger === 'kr-risk') { const n = s().c.objectives.filter((o) => o.confidence !== 'on-track'); wouldRun = n.length; for (const x of n.slice(0, 3)) samples.push(x.title) }
        else if (a.spec.trigger === 'signal-urgent') { const n = s().c.stories.filter((x) => x.severity === 'urgent'); wouldRun = n.length; for (const x of n.slice(0, 3)) samples.push(x.title) }
        else if (a.spec.trigger === 'refund-large') { wouldRun = 2; samples.push(L('Refund of $480 (order 1042)', '480 美元退款（订单 1042）'), L('Refund of $260 (order 1031)', '260 美元退款（订单 1031）')) }
        else { wouldRun = 1; samples.push(L('Last agent run that failed: Stripe payout reconciliation', '最近一次失败的运行：Stripe 结算对账')) }
        if (wouldRun === 0) warnings.push(L('No recent event matches this trigger.', '最近没有事件符合这个触发条件。'))
      } else {
        samples.push(L(`Next run: ${day(1)} ${a.spec.at ?? '09:00'}`, `下次运行：${day(1)} ${a.spec.at ?? '09:00'}`))
        if (a.spec.trigger === 'hourly') warnings.push(L('Hourly runs may exceed the agent budget.', '每小时运行可能超出智能体预算。'))
      }
      if (!a.spec.action.trim()) warnings.push(L('The action is empty.', '操作内容为空。'))
      const who = s().c.residents.find((r) => r.id === a.whoId)
      if (who?.paused) warnings.push(L('The selected agent is paused.', '所选智能体已暂停。'))
      return { ok: warnings.length === 0, wouldRun, samples, needsApproval: a.needsApproval, warnings, ms: 380 + Math.round(Math.random() * 300) }
    }),
    /** Remote `automationsPage/deleteRule`: soft delete with undo token. */
    deleteRule: (id: Id) => W('automationsPage.deleteRule', () => store.softDelete('automations', id, 'automation')),
    restore: (id: Id) => W('automationsPage.deleteRule', () => { store.restore('automations', id, 'automation') }),
    revisions: (id: Id) => R('schedule.history', () => s().revisions[id] ?? []),
    restoreRevision: (id: Id, revId: Id) => W('schedule.update', () => {
      const r = (s().revisions[id] ?? []).find((x) => x.id === revId)
      if (!r) throw new RemoteError('error', 'Revision not found')
      const b = r.before as Automation
      return store.update('automations', id, { name: b.name, when: b.when, what: b.what, whoId: b.whoId, needsApproval: b.needsApproval, ...(b.spec ? { spec: b.spec } : {}) }, 'automation', L(`Restored revision ${r.rev}`, `恢复到版本 ${r.rev}`), { verb: 'restored' })
    }),
    /** Records a manual run in the history (the "Run now" button). */
    runNow: (id: Id) => W('schedule.test', () => {
      const a = mustAutomation(id)
      const ok = Math.random() > 0.15
      const entry = { ...base('ar'), automationId: id, at: now(), status: ok ? ('ok' as const) : ('failed' as const), ms: 900 + Math.round(Math.random() * 1500), summary: ok ? L('Manual run finished.', '手动运行完成。') : L('Manual run failed: the agent timed out.', '手动运行失败：智能体超时。') }
      store.insert('automationRuns', entry, 'automation-run', L('Manual run', '手动运行'))
      store.update('automations', id, { lastStatus: ok ? 'ok' : 'failed' }, 'automation', L('Manual run', '手动运行'), { quiet: true })
      return { ...entry, name: a.name }
    }),
  },

  // ---------------- goals (F3) ----------------
  goalsExt: {
    updateKeyResult: (oid: Id, krId: Id, patch: Partial<{ title: Text; target: number; unit: string }>) => W('goalsPage.updateKeyResult', () => {
      const o = mustObjective(oid)
      return store.update('objectives', oid, { krs: o.krs.map((k) => (k.id === krId ? { ...k, ...patch } : k)) }, 'objective', L('Edited a key result', '编辑了关键结果'))
    }),
    removeKeyResult: (oid: Id, krId: Id) => W('goalsPage.removeKeyResult', () => {
      const o = mustObjective(oid)
      return store.update('objectives', oid, { krs: o.krs.filter((k) => k.id !== krId) }, 'objective', L('Removed a key result', '移除了关键结果'))
    }),
    restoreObjective: (id: Id) => W('goalsPage.removeObjective', () => { store.restore('objectives', id, 'objective') }),
    setOwner: (oid: Id, ownerId: Id) => W('goalsPage.updateObjective', () => store.update('objectives', oid, { ownerId }, 'objective', L('Changed the owner', '更换了负责人'))),
  },

  // ---------------- signals (G1) ----------------
  signalsExt: {
    /** Turn a story into a task linked to an optional project and assignee; the story keeps a link to it. */
    makeTask: (id: Id, opts?: { projectId?: Id | undefined; assigneeId?: Id | undefined }) => W('space.saveTask', () => {
      const st = store.get('stories', id)
      if (!st) throw new RemoteError('error', 'Story not found')
      const sp = spaceId()
      const proj = opts?.projectId ? s().c.projects.find((p) => p.id === opts.projectId) : undefined
      const prefix = proj?.key ?? 'SIG'
      const n = s().c.tasks.filter((x) => x.key.startsWith(`${prefix}-`)).length + 1
      const t: Task = {
        ...base('t'),
        spaceId: sp,
        key: `${prefix}-${n}`,
        title: st.title,
        description: st.summary,
        projectId: proj?.id ?? '',
        ...(opts?.assigneeId ? { assigneeId: opts.assigneeId } : {}),
        creatorId: me(),
        status: 'todo',
        priority: st.severity === 'urgent' ? 'urgent' : st.severity === 'watch' ? 'high' : 'medium',
        labels: [L('Signal', '信号')],
        plan: [],
        comments: [],
      }
      store.insert('tasks', t, 'task', L('Created from a signal', '由信号创建'))
      store.update('stories', id, { taskId: t.id }, 'story', L('Made a task', '转成了任务'), { quiet: true })
      return t
    }),
    /** Soft-dismiss a noisy signal so it leaves the active feed (returns undo token). */
    dismiss: (id: Id) => W('signalsPage.dismiss', () => store.softDelete('stories', id, 'story')),
    /** Flag an active objective as at-risk based on a signal. */
    flagGoalRisk: (storyId: Id, objectiveId: Id) => W('goalsPage.updateObjective', () => {
      const st = store.get('stories', storyId)
      const obj = store.get('objectives', objectiveId)
      if (!st || !obj) throw new RemoteError('error', 'Signal or objective not found')
      return store.update('objectives', objectiveId, { confidence: 'at-risk' }, 'objective', L('Flagged at risk from signal', '由信号标记为存在风险'))
    }),
  },

  // ---------------- dashboards (G2) ----------------
  dashboardExt: {
    remove: (id: Id) => W('dashboardPage.remove', () => store.softDelete('dashboards', id, 'dashboard')),
    restore: (id: Id) => W('dashboardPage.remove', () => { store.restore('dashboards', id, 'dashboard') }),
    /** Cards are saved with the dashboard (`dashboardPage.save`); this helper builds a card with a stable id. */
    newCard: (card: Omit<DashCard, 'id'>): DashCard => ({ id: store.nextId('dc'), ...card }),
  },
}
export type WorkDomain = typeof workDomain
