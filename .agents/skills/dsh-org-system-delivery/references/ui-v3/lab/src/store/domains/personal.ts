/**
 * Personal / collaboration domain (Home, Inbox, Planner, Space chat, Ask). Wired into the shared actions with one
 * spread (`...personalDomain`) and into the seed with one call (`seedPersonal`). Namespaces that already exist in
 * actions.ts carry an `Ext` suffix so the spread never replaces them.
 */
import { store } from '../core.ts'
import { RemoteError, type Channel, type ChannelMessage, type Id, type InboxItem, type Project, type Task, type Text } from '../types.ts'

const now = (): number => Date.now()
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const L = (en: string, zh: string): Text => ({ en, zh })
const s = () => store.state
const spaceId = (): Id => s().currentSpaceId ?? ''
const me = (): Id => s().meId
const base = (prefix: string) => { const t = now(); return { id: store.nextId(prefix), createdAt: t, updatedAt: t, revision: 1 } }

export { INBOX_PROJECT_ID, weekStart, seedPersonal } from './personalSeed.ts'
export type { BlockKind, PlanBlock, AskSource, AskResult } from './personalSeed.ts'
import { INBOX_PROJECT_ID, type BlockKind, type PlanBlock, type AskResult, type AskSource } from './personalSeed.ts'

/* -------------------------------- Ask retrieval -------------------------------- */

const STOP = new Set(['the', 'and', 'for', 'are', 'was', 'what', 'why', 'how', 'who', 'does', 'did', 'with', 'about', 'from', 'that', 'this', 'have', 'has', 'our', 'your', 'can', 'will', 'into', 'when', 'where', 'which', 'their', 'them', 'they'])
function terms(q: string): string[] {
  const out = new Set<string>()
  for (const w of q.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!w) continue
    if (/[㐀-鿿]/.test(w)) { for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)) } else if (w.length >= 3 && !STOP.has(w)) out.add(w)
  }
  return [...out]
}
const plain = (x: Text): string => (typeof x === 'string' ? x : `${x.en}\n${x.zh}`)
const pick = (x: Text, lang: 'en' | 'zh'): string => (typeof x === 'string' ? x : x[lang])
function clip(text: string, n = 150): string { const t = text.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t }

function retrieve(q: string): AskSource[] {
  const ts = terms(q)
  if (ts.length === 0) return []
  const sid = spaceId()
  const scored: { src: AskSource; score: number }[] = []
  const score = (hay: string): number => { const h = hay.toLowerCase(); return ts.reduce((n, t) => n + (h.includes(t) ? 1 : 0), 0) }
  for (const p of s().c.pages) {
    if (p.spaceId !== sid || p.deletedAt) continue
    const blocks = p.blocks.map((b) => b.text)
    const sc = score(plain(p.title)) * 2 + score(blocks.map(plain).join('\n'))
    if (sc > 0) {
      const best = [...p.blocks].sort((a, b) => score(plain(b.text)) - score(plain(a.text)))[0]
      const snippet: Text = best ? L(clip(pick(best.text, 'en')), clip(pick(best.text, 'zh'))) : ''
      scored.push({ score: sc, src: { id: p.id, type: 'page', title: p.title, snippet, route: `/space/page/${p.id}` } })
    }
  }
  for (const t of s().c.tasks) {
    if (t.spaceId !== sid || t.deletedAt) continue
    const sc = score(plain(t.title)) * 2 + score(plain(t.description))
    if (sc > 1) scored.push({ score: sc - 0.5, src: { id: t.id, type: 'task', title: t.title, snippet: L(clip(pick(t.title, 'en')), clip(pick(t.title, 'zh'))), route: `/work/task/${t.id}` } })
  }
  for (const st of s().c.stories) {
    if (st.spaceId !== sid || st.deletedAt) continue
    const sc = score(plain(st.title)) * 2 + score(plain(st.summary))
    if (sc > 0) scored.push({ score: sc - 0.25, src: { id: st.id, type: 'story', title: st.title, snippet: L(clip(pick(st.summary, 'en')), clip(pick(st.summary, 'zh'))), route: '/signals' } })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.src)
}

function compose(sources: AskSource[]): Text {
  const bits = sources.slice(0, 2)
  const en = bits.map((b, i) => `${pick(b.snippet, 'en')} [${i + 1}]`).join(' ')
  const zh = bits.map((b, i) => `${pick(b.snippet, 'zh')} [${i + 1}]`).join(' ')
  return L(`From ${sources.length === 1 ? 'one source' : `${sources.length} sources`} in this Space: ${en}`, `根据此 Space 中的 ${sources.length} 个来源：${zh}`)
}

const AGENT_REPLIES: Record<string, Text> = {
  'a-weft': L('Looking into it. I will post the sources here when I have them.', '正在查。找到来源后我会贴在这里。'),
  'a-warp': L('Noted. I will update the build status here.', '收到。我会在这里更新构建状态。'),
  'a-bobbin': L('Understood. I will prepare it and flag anything that needs a human.', '明白。我会准备好，并标出需要人工处理的部分。'),
  'a-shuttle': L('On it. I will escalate if it involves money or legal.', '处理中。涉及资金或法务时我会升级。'),
  'a-spindle': L('Got it. A draft will follow for your edit.', '好的。稍后给你一份草稿供修改。'),
}

function mustMessage(id: Id): ChannelMessage { const m = store.get('messages', id); if (!m) throw new RemoteError('error', 'Message not found'); return m }

export const personalDomain = {
  homePage: {
    /** Quick capture (C3): the task lands in the Inbox project, unassigned, to triage later. */
    capture: (title: Text, description: Text = '') => W('space.uiSpaceNewTask', () => {
      if (!store.get('projects', INBOX_PROJECT_ID)) {
        const p: Project = { ...base(INBOX_PROJECT_ID), id: INBOX_PROJECT_ID, spaceId: spaceId(), key: 'INB', name: L('Inbox', '收集箱'), goal: L('Quick captures waiting to be sorted into projects.', '等待分拣到项目中的随手记录。'), ownerId: me(), memberIds: [me()], health: 'on-track', state: 'active', milestones: [] }
        store.insert('projects', p, 'project', L('Created the Inbox project', '创建了收集箱项目'))
      }
      const n = s().c.tasks.filter((t) => t.projectId === INBOX_PROJECT_ID).reduce((m, t) => Math.max(m, Number(t.key.split('-')[1]) || 0), 0) + 1
      const t: Task = { ...base('t'), spaceId: spaceId(), key: `INB-${n}`, title, description, projectId: INBOX_PROJECT_ID, creatorId: me(), status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] }
      return store.insert('tasks', t, 'task', L('Captured a task', '快速记录了任务'))
    }),
  },

  plannerPage: {
    listBlocks: () => R('plannerPage.listBlocks', () => (s().c.blocks ?? []).filter((b) => b.spaceId === spaceId() && !b.deletedAt)),
    createBlock: (a: { title: Text; start: number; end: number; kind: BlockKind; taskId?: Id }) => W('plannerPage.createBlock', () => {
      const b: PlanBlock = { ...base('b'), spaceId: spaceId(), ownerId: me(), title: a.title, start: a.start, end: a.end, kind: a.kind, state: 'scheduled', ...(a.taskId ? { taskId: a.taskId } : {}) }
      return store.insert('blocks', b, 'block', L('Scheduled a block', '安排了时间块'))
    }),
    updateBlock: (id: Id, patch: Partial<Pick<PlanBlock, 'title' | 'start' | 'end' | 'kind'>>, expectedRevision?: number) => W('plannerPage.updateBlock', () => store.update('blocks', id, patch, 'block', L('Moved a block', '调整了时间块'), expectedRevision != null ? { expectedRevision } : {})),
    deleteBlock: (id: Id) => W('plannerPage.deleteBlock', () => store.softDelete('blocks', id, 'block')),
    acceptProposal: (id: Id) => W('plannerPage.acceptProposal', () => store.update('blocks', id, { state: 'scheduled' }, 'block', L('Accepted a proposed block', '接受了建议的时间块'), { verb: 'accepted' })),
    dismissProposal: (id: Id) => W('plannerPage.dismissProposal', () => store.softDelete('blocks', id, 'block')),
    scheduleTask: (taskId: Id, start: number, minutes = 60) => W('plannerPage.scheduleTask', () => {
      const t = store.get('tasks', taskId)
      if (!t) throw new RemoteError('error', 'Task not found')
      const b: PlanBlock = { ...base('b'), spaceId: spaceId(), ownerId: me(), title: t.title, start, end: start + minutes * 60_000, kind: 'task', state: 'scheduled', taskId }
      return store.insert('blocks', b, 'block', L('Scheduled a task', '安排了任务'))
    }),
  },

  inboxExt: {
    /** Undo a decision or snooze by restoring the item's previous state. */
    restore: (id: Id, prev: Pick<InboxItem, 'state' | 'needsYou' | 'laterUntil'>) => W('inbox.reopen', () => {
      const { laterUntil, ...rest } = prev
      return store.update('inbox', id, { ...rest, ...(laterUntil != null ? { laterUntil } : {}) } as Partial<InboxItem>, 'inbox', L('Undid the last change', '撤销了上一次处理'), { verb: 'restored' })
    }),
  },

  chatExt: {
    markRead: (channelId: Id) => W('chatPage.markRead', () => { const ch = store.get('channels', channelId); if (ch && ch.unread > 0) store.update('channels', channelId, { unread: 0 }, 'channel', L('Read', '已读'), { quiet: true }) }),
    /** Channel creation has no Remote today (be-gap): name uniqueness is enforced here as the Host would. */
    createChannel: (a: { name: string; topic: string; memberIds: Id[] }) => W('chatPage.createChannel', () => {
      const name = a.name.trim().toLowerCase()
      if (s().c.channels.some((c) => c.spaceId === spaceId() && !c.deletedAt && (typeof c.name === 'string' ? c.name : c.name.en) === name)) throw new RemoteError('conflict', 'A channel with this name already exists')
      const c: Channel = { ...base('ch'), spaceId: spaceId(), name, topic: a.topic.trim(), memberIds: [...new Set([me(), ...a.memberIds])], unread: 0 }
      return store.insert('channels', c, 'channel', L('Created a channel', '创建了频道'))
    }),
    /** Simulates the mentioned agent answering in the channel. */
    agentReply: (channelId: Id, agentId: Id) => W('chatPage.post', () => {
      const m: ChannelMessage = { ...base('cm'), channelId, authorId: agentId, body: AGENT_REPLIES[agentId] ?? L('On it.', '处理中。'), at: now() }
      return store.insert('messages', m, 'message', L('Agent replied', '智能体已回复'))
    }),
    /** Message to task: the task lands in the Inbox project with the message as its title. */
    toTask: (messageId: Id) => W('chatPage.convertToTask', () => {
      const m = mustMessage(messageId)
      const n = s().c.tasks.filter((t) => t.projectId === INBOX_PROJECT_ID).reduce((x, t) => Math.max(x, Number(t.key.split('-')[1]) || 0), 0) + 1
      const t: Task = { ...base('t'), spaceId: spaceId(), key: `INB-${n}`, title: m.body, description: '', projectId: INBOX_PROJECT_ID, creatorId: me(), status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] }
      store.insert('tasks', t, 'task', L('Created from a message', '由消息创建'))
      store.update('messages', messageId, { taskId: t.id }, 'message', L('Converted to a task', '已转为任务'))
      return t
    }),
  },

  knowledgeExt: {
    ask: (q: string) => W('knowledgePage.ask', (): AskResult => {
      const sources = retrieve(q)
      return { question: q, answer: sources.length > 0 ? compose(sources) : null, sources }
    }),
    makeTask: (q: string, answer: Text) => W('space.uiSpaceNewTask', () => {
      const n = s().c.tasks.filter((t) => t.projectId === INBOX_PROJECT_ID).reduce((x, t) => Math.max(x, Number(t.key.split('-')[1]) || 0), 0) + 1
      const t: Task = { ...base('t'), spaceId: spaceId(), key: `INB-${n}`, title: q, description: answer, projectId: INBOX_PROJECT_ID, creatorId: me(), status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] }
      return store.insert('tasks', t, 'task', L('Made a task from an answer', '由回答创建了任务'))
    }),
  },
}
