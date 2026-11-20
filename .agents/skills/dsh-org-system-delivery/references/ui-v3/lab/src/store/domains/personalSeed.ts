/** Pure parts of the personal domain (types, week math, seed). No store import, so seed.ts can use it without an import cycle. */
import type { Base, Collections, ChannelMessage, Id, Project, Task, Text } from '../types.ts'

const HOUR = 3600_000
const L = (en: string, zh: string): Text => ({ en, zh })

/** The Inbox project that Home capture and message-to-task conversions land in (flow C3). */
export const INBOX_PROJECT_ID = 'p-inbox'

export type BlockKind = 'task' | 'event' | 'focus'
/** A time block on the Planner grid. `proposed` blocks come from agents and wait for the owner to accept. */
export interface PlanBlock extends Base {
  spaceId: Id
  ownerId: Id
  title: Text
  /** Epoch ms, local time, snapped to 15 minutes. */
  start: number
  end: number
  kind: BlockKind
  taskId?: Id
  state: 'scheduled' | 'proposed'
  proposedById?: Id
  reason?: Text
}

/** A cited source of an Ask answer. */
export interface AskSource { id: Id; type: 'page' | 'task' | 'story'; title: Text; snippet: Text; route: string }
export interface AskResult { question: string; answer: Text | null; sources: AskSource[] }

/** Monday (or `weekStartsOn`) 00:00 of the week containing `ts`. */
export function weekStart(ts: number, weekStartsOn: 0 | 1 = 1): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  const shift = (d.getDay() - weekStartsOn + 7) % 7
  d.setDate(d.getDate() - shift)
  return d.getTime()
}

/** Adds the Inbox project, planner blocks and richer channel history to the demo Space. */
export function seedPersonal(c: Collections, at: number, space: Id): void {
  const mk = (id: string, ageH = 0): Base => ({ id, createdAt: at - ageH * HOUR, updatedAt: at - ageH * HOUR, revision: 1 })
  const project: Project = { ...mk(INBOX_PROJECT_ID, 24 * 60), spaceId: space, key: 'INB', name: L('Inbox', '收集箱'), goal: L('Quick captures waiting to be sorted into projects.', '等待分拣到项目中的随手记录。'), ownerId: 'm-lin', memberIds: ['m-lin'], health: 'on-track', state: 'active', milestones: [] }
  c.projects = [...c.projects, project]
  const cap = (id: string, n: number, en: string, zh: string, ageH: number): Task => ({ ...mk(id, ageH), spaceId: space, key: `INB-${n}`, title: L(en, zh), description: '', projectId: INBOX_PROJECT_ID, creatorId: 'm-lin', status: 'todo', priority: 'medium', labels: [], plan: [], comments: [] })
  c.tasks = [...c.tasks, cap('t-cap1', 1, 'Ask Mei whether totals should align right', '问问苏梅合计是否要右对齐', 5), cap('t-cap2', 2, 'Book the Northwind renewal call', '预约 Northwind 续约电话', 27)]

  const mon = weekStart(at)
  const when = (dayOff: number, h: number, m = 0): number => { const d = new Date(mon); d.setDate(d.getDate() + dayOff); d.setHours(h, m, 0, 0); return d.getTime() }
  const blk = (id: string, title: Text, dayOff: number, sh: number, sm: number, eh: number, em: number, kind: PlanBlock['kind'], extra: Partial<PlanBlock> = {}): PlanBlock => ({ ...mk(id, 24 * 3), spaceId: space, ownerId: 'm-lin', title, start: when(dayOff, sh, sm), end: when(dayOff, eh, em), kind, state: 'scheduled', ...extra })
  c.blocks = [
    blk('b-1', L('Weekly sync', '每周同步'), 0, 9, 30, 10, 0, 'event'),
    blk('b-2', L('Draft a survey for churned users', '起草流失用户问卷'), 1, 10, 0, 11, 30, 'task', { taskId: 't-19' }),
    blk('b-3', L('Focus: Q4 planning', '专注：第四季度规划'), 2, 14, 0, 15, 30, 'focus'),
    blk('b-4', L('Investor call', '投资人电话'), 2, 15, 0, 16, 0, 'event'),
    blk('b-5', L('Standup', '站会'), 3, 9, 0, 9, 30, 'event'),
    blk('b-6', L('Offboarding checklist for Spindle', '纱锭下线交接清单'), 3, 11, 0, 12, 30, 'task', { taskId: 't-30' }),
    blk('b-7', L('Design review with Mei', '与苏梅的设计评审'), 3, 16, 0, 17, 0, 'event'),
    blk('b-8', L('Launch readiness check', '发布就绪检查'), 4, 10, 0, 11, 0, 'event'),
    blk('b-p1', L('Review the interview synthesis readout', '评审访谈综合报告'), 3, 14, 0, 15, 0, 'task', { state: 'proposed', proposedById: 'a-weft', taskId: 't-17', reason: L('The synthesis finishes at 13:30 and you asked to review it before Friday.', '综合报告 13:30 完成，而你希望在周五前评审。') }),
    blk('b-p2', L('Post the September close entries', '过账九月关账分录'), 4, 13, 0, 14, 0, 'task', { state: 'proposed', proposedById: 'a-bobbin', taskId: 't-25', reason: L('Three entries need a human to post before the books can close.', '有三笔分录需要人工过账，账簿才能关闭。') }),
  ]

  const ago = (h: number): { createdAt: number; updatedAt: number; at: number } => ({ createdAt: at - h * HOUR, updatedAt: at - h * HOUR, at: at - h * HOUR })
  const cm = (id: string, ch: string, by: string, en: string, zh: string, ageH: number, extra: Partial<ChannelMessage> = {}): ChannelMessage => ({ id, revision: 1, ...ago(ageH), channelId: ch, authorId: by, body: L(en, zh), ...extra })
  c.messages = [
    ...c.messages,
    cm('cm8', 'ch-launch', 'a-warp', 'Release candidate 2.0-rc1 is built and green: 214 tests passed, 0 failed.', '发布候选版 2.0-rc1 已构建且全部通过：214 个测试通过，0 个失败。', 3.4),
    cm('cm9', 'ch-launch', 'a-spindle', 'The release notes draft is ready for review. I kept the tone close to the brand guide.', '发布说明草稿已就绪，可以评审。语气我尽量贴近品牌指南。', 3.1, { taskId: 't-1' }),
    cm('cm10', 'ch-launch', 'm-lin', 'Great. Warp, please hold the push until I have read the notes.', '很好。经线，请在我读完说明前先不要推送。', 2.6),
    cm('cm11', 'ch-launch', 'a-warp', 'Holding. I will wait for your approval in the Inbox.', '已暂停。我会在收件箱等你批准。', 2.55),
    cm('cm12', 'ch-agents', 'a-bobbin', 'The Stripe payout reconciliation failed once with a 429. I retried twice.', 'Stripe 结算对账因 429 失败了一次，我已重试两次。', 7, { card: { kind: 'reassign', toId: 'm-tomas', reason: L('Needs a human to check the API quota', '需要人工检查 API 配额') } }),
    cm('cm13', 'ch-agents', 'a-weft', 'Seven of twelve interviews mention SSO as a prerequisite. Sources are on the research page.', '十二场访谈中有七场提到 SSO 是前提。来源在研究页面。', 5),
    cm('cm14', 'ch-agents', 'm-lin', 'Thanks Weft. Please add the quotes to the readout.', '谢谢纬线。请把引述加进报告。', 4.8),
    cm('cm15', 'ch-ops', 'm-tomas', 'I will post the three close entries on Friday morning.', '我周五上午过账那三笔关账分录。', 9),
  ]
  c.channels = c.channels.map((ch) => (ch.id === 'ch-launch' ? { ...ch, unread: 3 } : ch.id === 'ch-agents' ? { ...ch, unread: 1 } : ch))
}
