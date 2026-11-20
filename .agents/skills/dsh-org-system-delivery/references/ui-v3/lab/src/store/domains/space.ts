/**
 * Space domain extensions (flows B1-B6): databases with typed properties and saved views, member credentials
 * (temporary password, first sign-in), mounts with sync state, page extras (resolve comment, hard delete) and Space delete.
 * Spread into `actions` as `spaceExt`; the base Remote methods (`space.createSpace`, `space.createPage`, ...) stay in actions.ts.
 * Status per method is documented where the real Remote is missing:
 *  - ui-gap: Remote exists, no UI today (`renameSpace`, `setArchived`, `resetPassword`, `addProperty`, hard delete of a page).
 *  - be-gap: no Remote (`deleteSpace`, `updateRow`, `resolveComment`).
 */
import { store } from '../core.ts'
import { RemoteError, type Id, type Loc, type Member, type MemberRole, type Page, type Space, type State, type Text } from '../types.ts'

const L = (en: string, zh: string): Loc => ({ en, zh })
const now = (): number => Date.now()
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const s = (): State => store.state
const spaceId = (): Id => s().currentSpaceId ?? ''
const me = (): Id => s().meId
const SPACE = 'sp-moonloom'
const DAY = 86_400_000
const dayIso = (n: number): string => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)

export type PropKind = 'text' | 'number' | 'select' | 'multiselect' | 'date' | 'checkbox' | 'person' | 'url'
export type OptionTone = 'neutral' | 'info' | 'success' | 'warn' | 'danger' | 'agent'
export interface SelectOpt { id: Id; label: Text; tone: OptionTone }
export interface DbProp { id: Id; name: Text; kind: PropKind; options?: SelectOpt[]; /** The first text property is the row title. */ title?: boolean }
/** A bilingual `Loc` appears only in seed rows; typed values are plain strings. */
export type DbValue = string | number | boolean | string[] | Loc | null
export interface DbRow { id: Id; createdAt: number; values: Record<Id, DbValue> }
export type ViewKind = 'table' | 'board' | 'calendar' | 'timeline' | 'gallery' | 'form'
export interface DbView {
  id: Id; name: Text; kind: ViewKind
  /** Board: select property that defines the columns. */
  groupBy?: Id
  /** Calendar / timeline: date property placing a row. */
  dateProp?: Id
  sortBy?: Id; sortDir?: 'asc' | 'desc'
  filterProp?: Id; filterValue?: string
  /** Form: properties asked, in order. */
  formProps?: Id[]
}
export interface Database { id: Id; spaceId: Id; name: Text; description: Text; icon: string; props: DbProp[]; views: DbView[]; rows: DbRow[]; createdAt: number; updatedAt: number }
export interface Credential { password: string; mustChange: boolean }
/** State added to `State.sp`; absent in older snapshots, so readers go through `getSp()` / `useSp` selectors. */
export interface SpState { databases: Database[]; credentials: Record<Id, Credential> }

const opt = (id: string, en: string, zh: string, tone: OptionTone): SelectOpt => ({ id, label: L(en, zh), tone })
function buildRoadmap(): Database {
  const props: DbProp[] = [
    { id: 'name', name: L('Name', '名称'), kind: 'text', title: true },
    { id: 'status', name: L('Status', '状态'), kind: 'select', options: [opt('idea', 'Idea', '想法', 'neutral'), opt('planned', 'Planned', '已排期', 'info'), opt('building', 'Building', '进行中', 'warn'), opt('shipped', 'Shipped', '已发布', 'success')] },
    { id: 'owner', name: L('Owner', '负责人'), kind: 'person' },
    { id: 'due', name: L('Target date', '目标日期'), kind: 'date' },
    { id: 'effort', name: L('Effort (days)', '工作量（天）'), kind: 'number' },
    { id: 'area', name: L('Area', '领域'), kind: 'multiselect', options: [opt('web', 'Web', '网页端', 'info'), opt('api', 'API', '接口', 'agent'), opt('docs', 'Docs', '文档', 'neutral')] },
    { id: 'public', name: L('Public', '对外公开'), kind: 'checkbox' },
  ]
  const r = (id: string, name: Loc, status: string, owner: string, due: number, effort: number, area: string[], pub: boolean, age: number): DbRow => ({ id, createdAt: now() - age * DAY, values: { name, status, owner, due: dayIso(due), effort, area, public: pub } })
  return {
    id: 'db-roadmap', spaceId: SPACE, name: L('Atlas roadmap', 'Atlas 路线图'), description: L('Everything planned for Atlas 2.0, by status and target date.', 'Atlas 2.0 的全部计划，按状态与目标日期整理。'), icon: '🗺️', props, createdAt: now() - 40 * DAY, updatedAt: now() - DAY,
    rows: [
      r('rw1', L('SSO with SAML', '支持 SAML 单点登录'), 'building', 'm-alex', 6, 8, ['web', 'api'], true, 20),
      r('rw2', L('Rollback runbook', '回滚预案'), 'planned', 'm-alex', 12, 3, ['docs'], false, 18),
      r('rw3', L('Onboarding checklist', '引导清单'), 'building', 'm-mei', 3, 5, ['web'], true, 15),
      r('rw4', L('Usage dashboard', '用量看板'), 'planned', 'm-priya', 18, 6, ['web', 'api'], true, 12),
      r('rw5', L('Audit log export', '审计日志导出'), 'idea', 'm-tomas', 30, 4, ['api'], false, 9),
      r('rw6', L('Billing migration', '计费迁移'), 'shipped', 'm-alex', -5, 10, ['api'], false, 40),
      r('rw7', L('Brand refresh', '品牌焕新'), 'shipped', 'm-mei', -12, 7, ['web', 'docs'], true, 50),
      r('rw8', L('Public changelog', '公开更新日志'), 'planned', 'm-priya', 9, 2, ['docs'], true, 5),
    ],
    views: [
      { id: 'v-table', name: L('All items', '全部条目'), kind: 'table', sortBy: 'due', sortDir: 'asc' },
      { id: 'v-board', name: L('By status', '按状态'), kind: 'board', groupBy: 'status' },
      { id: 'v-cal', name: L('Calendar', '日历'), kind: 'calendar', dateProp: 'due' },
      { id: 'v-time', name: L('Timeline', '时间线'), kind: 'timeline', dateProp: 'due' },
      { id: 'v-gal', name: L('Gallery', '图库'), kind: 'gallery' },
      { id: 'v-form', name: L('Suggest an item', '提交建议'), kind: 'form', formProps: ['name', 'area', 'effort'] },
    ],
  }
}
function buildInterviews(): Database {
  const props: DbProp[] = [
    { id: 'name', name: L('Company', '公司'), kind: 'text', title: true },
    { id: 'stage', name: L('Stage', '阶段'), kind: 'select', options: [opt('sched', 'Scheduled', '已约', 'info'), opt('done', 'Done', '已完成', 'success'), opt('follow', 'Follow up', '待跟进', 'warn')] },
    { id: 'date', name: L('Date', '日期'), kind: 'date' },
    { id: 'link', name: L('Recording', '录音'), kind: 'url' },
  ]
  const rows: DbRow[] = [['Northwind', 'done', -9], ['Contoso', 'done', -7], ['Fabrikam', 'follow', -3], ['Tailspin', 'sched', 4]].map(([n, st, d], i) => ({ id: `iv${i}`, createdAt: now() - 12 * DAY, values: { name: n as string, stage: st as string, date: dayIso(d as number), link: st === 'done' ? 'https://rec.example.com/' + String(n).toLowerCase() : null } }))
  return { id: 'db-interviews', spaceId: SPACE, name: L('Customer interviews', '客户访谈'), description: L('Who we talked to and what is next.', '访谈了谁，下一步是什么。'), icon: '🎙️', props, rows, createdAt: now() - 30 * DAY, updatedAt: now() - 3 * DAY, views: [{ id: 'v-i-table', name: L('All', '全部'), kind: 'table', sortBy: 'date', sortDir: 'desc' }, { id: 'v-i-board', name: L('By stage', '按阶段'), kind: 'board', groupBy: 'stage' }] }
}
const DEFAULT_SP: SpState = { databases: [buildRoadmap(), buildInterviews()], credentials: {} }
/** Current Space-extension state (seed defaults until the first write). */
export function getSp(sp: SpState | undefined = s().sp): SpState { return sp ?? DEFAULT_SP }
const putSp = (patch: Partial<SpState>): void => { store.patchRoot({ sp: { ...getSp(), ...patch } }) }
const mustDb = (id: Id): Database => { const d = getSp().databases.find((x) => x.id === id); if (!d) throw new RemoteError('error', 'Database not found'); return d }
const putDb = (db: Database): void => { putSp({ databases: getSp().databases.map((x) => (x.id === db.id ? { ...db, updatedAt: now() } : x)) }) }
const mustSpace = (id: Id): Space => { const sp = store.get('spaces', id); if (!sp) throw new RemoteError('error', 'Space not found'); return sp }
const mustMember = (id: Id): Member => { const m = store.get('members', id); if (!m) throw new RemoteError('error', 'Member not found'); return m }
const base = (prefix: string) => { const t = now(); return { id: store.nextId(prefix), createdAt: t, updatedAt: t, revision: 1 } }
const tempPassword = (): string => 'moon-' + Math.random().toString(36).slice(2, 8)

export interface DbDraft { name: Text; icon?: string; description?: Text; props: { name: string; kind: PropKind; options?: string[] }[] }
const TONES: OptionTone[] = ['info', 'success', 'warn', 'agent', 'danger', 'neutral']

/** Plain text of a cell value (bilingual seed values use English for ordering and filtering). */
export function dbText(v: DbValue | undefined): string { return v == null ? '' : typeof v === 'object' && !Array.isArray(v) ? v.en : Array.isArray(v) ? v.join(', ') : String(v) }

/** Query result of `dataQuery`: rows after the view's filter and sort. */
export function applyView(db: Database, view: DbView | undefined): DbRow[] {
  let rows = db.rows
  if (view?.filterProp && view.filterValue) { const f = view.filterValue.toLowerCase(); rows = rows.filter((r) => { const v = r.values[view.filterProp as string]; return Array.isArray(v) ? v.some((x) => x.toLowerCase() === f) : dbText(v).toLowerCase().includes(f) }) }
  if (view?.sortBy) {
    const k = view.sortBy; const dir = view.sortDir === 'desc' ? -1 : 1
    rows = [...rows].sort((a, b) => { const x = a.values[k] ?? ''; const y = b.values[k] ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : dbText(x).localeCompare(dbText(y), 'en', { numeric: true })) * dir })
  }
  return rows
}

export const spaceDomain = {
  spaceExt: {
    // ---------------- Space settings (B3) ----------------
    /** `space.attachMount`: the new link starts unsynced until `syncMount` runs. */
    attachMount: (id: Id, path: string) => W('space.attachMount', () => {
      const sp = mustSpace(id)
      if (!path.trim()) throw new RemoteError('error', 'Enter a folder path')
      if (sp.mounts.some((m) => m.path === path.trim())) throw new RemoteError('error', 'This folder is already linked')
      return store.update('spaces', id, { mounts: [...sp.mounts, { id: store.nextId('mt'), path: path.trim(), synced: false }] }, 'space', L('Linked a folder', '关联了文件夹'))
    }),
    /** Re-index a linked folder (simulated; a few hundred ms longer than other writes). */
    syncMount: (id: Id, mountId: Id) => W('space.mounts', async () => {
      const sp = mustSpace(id)
      await new Promise((r) => setTimeout(r, 700))
      return store.update('spaces', id, { mounts: sp.mounts.map((m) => (m.id === mountId ? { ...m, synced: true } : m)) }, 'space', L('Synced a folder', '同步了文件夹'), { quiet: true })
    }),
    /** be-gap: Space deletion has no Remote; soft deletes with a 8s undo and moves to another Space. */
    deleteSpace: (id: Id) => W('space.deleteSpace', () => {
      const res = store.softDelete('spaces', id, 'space')
      if (s().currentSpaceId === id) store.patchRoot({ currentSpaceId: s().c.spaces.find((x) => x.id !== id && !x.deletedAt && !x.archivedAt)?.id ?? null })
      return res
    }),
    undeleteSpace: (id: Id) => W('space.deleteSpace', () => { store.restore('spaces', id, 'space') }),

    /** After `createSpace`: adds the signed-in person as the Space's owner member (the base Remote only records `ownerId`). */
    claimOwner: (id: Id) => W('space.claimOwner', () => {
      const acc = s().account
      const m: Member = { ...base('m'), spaceId: id, name: acc?.name ?? 'You', email: acc?.email ?? '', title: '', role: 'owner', hue: acc?.hue ?? 255, lastSeenAt: now() }
      return store.insert('members', m, 'member', L('Created the Space', '创建了 Space'))
    }),

    // ---------------- members (B4) ----------------
    /** `space.inviteMember` with a temporary password; the invitee signs in with it once and must choose their own. */
    inviteMember: (a: { name: string; email: string; role: MemberRole; password: string }) => W('space.inviteMember', () => {
      if (!a.email.includes('@')) throw new RemoteError('error', 'Enter a valid email')
      if (s().c.members.some((m) => m.spaceId === spaceId() && !m.deletedAt && m.email.toLowerCase() === a.email.toLowerCase())) throw new RemoteError('error', 'This email is already a member')
      const m: Member = { ...base('m'), spaceId: spaceId(), name: a.name, email: a.email, title: '', role: a.role, hue: Math.round(Math.random() * 360), lastSeenAt: 0, invitedAt: now() }
      store.insert('members', m, 'member', L('Invited a member', '邀请了成员'))
      putSp({ credentials: { ...getSp().credentials, [m.id]: { password: a.password, mustChange: true } } })
      return m
    }),
    /** ui-gap: `space.resetPassword` exists; returns the new temporary password. */
    resetPassword: (id: Id) => W('space.resetPassword', () => {
      mustMember(id)
      const temporary = tempPassword()
      putSp({ credentials: { ...getSp().credentials, [id]: { password: temporary, mustChange: true } } })
      return { temporary }
    }),
    generatePassword: tempPassword,
    undoRemove: (id: Id) => W('space.removeMember', () => { store.restore('members', id, 'member') }),
    /** `space.login` for an invitee: wrong password fails; a temporary password requires a new one next. */
    login: (a: { email: string; password: string }) => W('space.login', () => {
      const m = s().c.members.find((x) => x.email.toLowerCase() === a.email.trim().toLowerCase() && !x.deletedAt)
      const cred = m ? getSp().credentials[m.id] : undefined
      if (!m || !cred || cred.password !== a.password) throw new RemoteError('error', 'Wrong email or password')
      return { memberId: m.id, spaceId: m.spaceId, mustChange: cred.mustChange }
    }),
    setPassword: (memberId: Id, password: string) => W('space.setPassword', () => {
      if (password.length < 8) throw new RemoteError('error', 'Use at least 8 characters')
      const m = mustMember(memberId)
      putSp({ credentials: { ...getSp().credentials, [memberId]: { password, mustChange: false } } })
      store.update('members', memberId, { lastSeenAt: now() }, 'member', L('Signed in for the first time', '首次登录'), { quiet: true })
      store.patchRoot({ currentSpaceId: m.spaceId })
    }),

    // ---------------- pages (B5) ----------------
    createPage: (a: { title: string; parentId?: Id; template?: 'blank' | 'meeting' | 'plan' }) => W('space.createPage', () => {
      const bl = (type: Page['blocks'][number]['type'], text: Text, extra: Partial<Page['blocks'][number]> = {}) => ({ id: store.nextId('b'), type, text, ...extra })
      const blocks = a.template === 'meeting'
        ? [bl('h', L('Agenda', '议程')), bl('ul', L('Topic one', '议题一')), bl('h', L('Notes', '记录')), bl('p', ''), bl('h', L('Action items', '待办事项')), bl('todo', L('Owner and next step', '负责人与下一步'))]
        : a.template === 'plan'
          ? [bl('h', L('Goal', '目标')), bl('p', ''), bl('callout', L('Write the success measure first.', '先写下成功的衡量标准。')), bl('h', L('Steps', '步骤')), bl('ol', L('First step', '第一步'))]
          : []
      const p: Page = { ...base('pg'), spaceId: spaceId(), title: a.title, icon: '📄', blocks, comments: [], audience: 'space', ...(a.parentId ? { parentId: a.parentId } : {}) }
      return store.insert('pages', p, 'page', L('Created the page', '创建了页面'))
    }),
    /** be-gap: the Remote set has no resolve; simulated on the comment's `resolved` flag. */
    resolveComment: (id: Id, commentId: Id, resolved: boolean) => W('space.resolveComment', () => {
      const p = store.get('pages', id)
      if (!p) throw new RemoteError('error', 'Page not found')
      return store.update('pages', id, { comments: p.comments.map((c) => (c.id === commentId ? { ...c, resolved } : c)) }, 'page', resolved ? L('Resolved a comment', '解决了一条评论') : L('Reopened a comment', '重新打开了评论'), { quiet: true })
    }),
    /** ui-gap: hard delete of a trashed page (the trash screen exposes it with hold-to-confirm). */
    purgePage: (id: Id) => W('space.purgePage', () => { store.purge('pages', id) }),
    pageLink: (id: Id) => `https://space.cantilune.app/p/${id.replace(/[^a-z0-9]/gi, '').slice(0, 10)}`,

    // ---------------- databases (B6) ----------------
    listDatabases: () => R('space.listDatabases', () => getSp().databases.filter((d) => d.spaceId === spaceId())),
    defineDatabase: (d: DbDraft) => W('space.defineDatabase', () => {
      if (!(typeof d.name === 'string' ? d.name : d.name.en).trim()) throw new RemoteError('error', 'Name the database')
      const props: DbProp[] = [{ id: 'name', name: L('Name', '名称'), kind: 'text', title: true }, ...d.props.map((p, i): DbProp => ({ id: store.nextId('pr'), name: p.name, kind: p.kind, ...(p.kind === 'select' || p.kind === 'multiselect' ? { options: (p.options ?? []).map((o, j) => ({ id: store.nextId('op'), label: o, tone: TONES[(i + j) % TONES.length] as OptionTone })) } : {}) }))]
      const db: Database = { id: store.nextId('db'), spaceId: spaceId(), name: d.name, description: d.description ?? '', icon: d.icon ?? '🗂️', props, rows: [], createdAt: now(), updatedAt: now(), views: [{ id: store.nextId('vw'), name: L('Table', '表格'), kind: 'table' }] }
      putSp({ databases: [...getSp().databases, db] })
      return db
    }),
    /** ui-gap: `space.addProperty` exists; the schema editor is new UI. */
    addProperty: (dbId: Id, p: { name: string; kind: PropKind; options?: string[] }) => W('space.addProperty', () => {
      const db = mustDb(dbId)
      if (!p.name.trim()) throw new RemoteError('error', 'Name the property')
      const prop: DbProp = { id: store.nextId('pr'), name: p.name.trim(), kind: p.kind, ...(p.kind === 'select' || p.kind === 'multiselect' ? { options: (p.options ?? []).map((o, j) => ({ id: store.nextId('op'), label: o, tone: TONES[j % TONES.length] as OptionTone })) } : {}) }
      putDb({ ...db, props: [...db.props, prop] })
      return prop
    }),
    /** Create or update a saved view (upsert by id). */
    saveView: (dbId: Id, view: Omit<DbView, 'id'> & { id?: Id }) => W('space.saveView', () => {
      const db = mustDb(dbId)
      const v: DbView = { ...view, id: view.id ?? store.nextId('vw') }
      putDb({ ...db, views: db.views.some((x) => x.id === v.id) ? db.views.map((x) => (x.id === v.id ? v : x)) : [...db.views, v] })
      return v
    }),
    deleteView: (dbId: Id, viewId: Id) => W('space.saveView', () => { const db = mustDb(dbId); if (db.views.length <= 1) throw new RemoteError('error', 'A database needs at least one view'); putDb({ ...db, views: db.views.filter((v) => v.id !== viewId) }) }),
    dataQuery: (dbId: Id, viewId?: Id) => R('space.dataQuery', () => { const db = mustDb(dbId); return applyView(db, db.views.find((v) => v.id === viewId)) }),
    /** Add a row from a form view or the table's New row. */
    submitForm: (dbId: Id, values: Record<Id, DbValue>) => W('space.submitForm', () => {
      const db = mustDb(dbId)
      const title = db.props.find((p) => p.title)
      if (title && !dbText(values[title.id]).trim()) throw new RemoteError('error', 'Enter a name')
      const row: DbRow = { id: store.nextId('row'), createdAt: now(), values }
      putDb({ ...db, rows: [...db.rows, row] })
      return row
    }),
    /** be-gap: editing an existing row has no named Remote in the inventory; simulated for inline edits and board drags. */
    updateRow: (dbId: Id, rowId: Id, values: Record<Id, DbValue>) => W('space.updateRow', () => { const db = mustDb(dbId); putDb({ ...db, rows: db.rows.map((r) => (r.id === rowId ? { ...r, values: { ...r.values, ...values } } : r)) }) }),
    deleteRow: (dbId: Id, rowId: Id) => W('space.updateRow', () => { const db = mustDb(dbId); putDb({ ...db, rows: db.rows.filter((r) => r.id !== rowId) }) }),
  },
}
