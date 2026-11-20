/** Shared helpers for Home, Inbox and Planner: kind metadata, evidence, optional-method detection, error reporting. */
import { useMemo, useSyncExternalStore, type ComponentType } from 'react'
import { IconAlert, IconBriefcase, IconChat, IconClock, IconEdit, IconFlag, IconShield, IconSparkle, IconUser, toast, type IconProps } from '../../ds/index.ts'
import { shared } from '../../shared.ts'
import { t } from '../../i18n/index.ts'
import { isRemoteError, useStore, type InboxItem, type InboxKind, type Text } from '../../store/index.ts'

export const KIND_ORDER: InboxKind[] = ['approval', 'requisition', 'proposal', 'draft', 'alert', 'mention', 'assignment', 'reminder', 'brief']
export const KIND_ICON: Record<InboxKind, ComponentType<IconProps>> = { approval: IconShield, requisition: IconBriefcase, proposal: IconFlag, draft: IconEdit, alert: IconAlert, mention: IconChat, assignment: IconUser, reminder: IconClock, brief: IconSparkle }
/** Categorical hue per kind, used for icon tiles and chips. */
export const KIND_HUE: Record<InboxKind, string> = { approval: 'amber', requisition: 'violet', proposal: 'indigo', draft: 'sky', alert: 'rose', mention: 'teal', assignment: 'emerald', reminder: 'orange', brief: 'fuchsia' }
/** Kinds that ask for a yes/no decision; the rest are acknowledged with Done. */
export const DECISION_KINDS: ReadonlySet<InboxKind> = new Set<InboxKind>(['approval', 'requisition', 'proposal', 'draft'])
export const isDecision = (k: InboxKind): boolean => DECISION_KINDS.has(k)

/** An item as shown: a snoozed item whose time has passed is open again. */
export function effectiveState(i: InboxItem, now = Date.now()): InboxItem['state'] { return i.state === 'later' && (i.laterUntil ?? 0) <= now ? 'open' : i.state }

/** True while the Host (or the simulator) provides the optional Remote method. */
export function useHasMethod(method: string): boolean {
  return useSyncExternalStore(shared.sim.subscribe, () => !shared.sim.state.missing.includes(method))
}

export function useInboxItems(): InboxItem[] {
  const all = useStore((s) => s.c.inbox)
  const spaceId = useStore((s) => s.currentSpaceId)
  return useMemo(() => all.filter((i) => i.spaceId === spaceId && !i.deletedAt).sort((a, b) => b.createdAt - a.createdAt), [all, spaceId])
}

/** Presets for Later: hours from now. */
export function laterPresets(now = new Date()): { id: 'hour' | 'evening' | 'tomorrow' | 'week'; hours: number }[] {
  const at = (days: number, h: number): number => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return (d.getTime() - now.getTime()) / 3600_000 }
  const evening = now.getHours() < 17 ? at(0, 18) : at(1, 18)
  const week = (() => { const d = new Date(now); const shift = ((8 - d.getDay()) % 7) || 7; return at(shift, 9) })()
  return [{ id: 'hour', hours: 1 }, { id: 'evening', hours: evening }, { id: 'tomorrow', hours: at(1, 9) }, { id: 'week', hours: week }]
}

export function reportError(ns: 'inbox' | 'planner', e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  const body = t(`${ns}.error.${kind === 'error' ? (ns === 'inbox' ? 'generic' : 'save') : kind}`)
  toast({ title: t(ns === 'inbox' ? 'inbox.error.title' : 'planner.error.save'), body, tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' && kind !== 'conflict' ? { action: { label: t(`${ns}.retry`), onClick: retry } } : {}) })
}

export interface EvidenceBlock { title: string; lines: Text[]; mono?: string }
const L = (en: string, zh: string): Text => ({ en, zh })
/** Hand-written evidence for items whose reference is not a store object. */
export const STATIC_EVIDENCE: Record<string, Text[]> = {
  'i-4': [L('Customer Northwind was charged twice on 3 Nov (invoice INV-2041).', '客户 Northwind 于 11 月 3 日被重复扣款（发票 INV-2041）。'), L('Refund is $480, above the $200 limit Shuttle may approve alone.', '退款 480 美元，超过飞梭可自行批准的 200 美元上限。'), L('No earlier refunds for this customer.', '该客户此前没有退款记录。')],
  'i-5': [L('Draft follows the brand voice guide: plain, warm, precise.', '草稿遵循品牌语气指南：平实、温暖、精确。'), L('All 14 changelog entries link to merged pull requests.', '14 条更新日志均链接到已合并的拉取请求。'), L('One claim needs a human check: “zero downtime upgrade”.', '有一处说法需要人工确认：“零停机升级”。')],
  'i-9': [L('Q4 forecast shows monthly burn up 9% against plan.', '第四季度预测显示月度支出比计划增加 9%。'), L('Runway moves from 15.2 to 13.8 months.', '可支撑时间从 15.2 个月降到 13.8 个月。'), L('Largest driver: agent usage on the support queue.', '最大原因：客服队列上的智能体用量。')],
  'i-13': [L('Adds one rule: never contact customers directly.', '新增一条规则：绝不直接联系客户。'), L('Triggered by two drafts that were sent without review last month.', '起因是上个月有两份草稿未经审阅就被发出。')],
  'i-8': [L('6 tasks are due this week, 2 are waiting for review.', '本周有 6 项任务到期，2 项在等评审。'), L('Shuttle is on probation; its decision is due in 18 days.', '飞梭在试用期，决定还有 18 天。')],
  'i-10': [L('Eleven of fourteen controls have evidence attached.', '十四项控制中有十一项已附证据。'), L('Missing: access reviews, vendor list, backup test.', '缺少：权限复核、供应商清单、备份测试。')],
  'i-6': [L('Posted in #launch two hours ago, no reply yet.', '两小时前发在 #launch，尚无人回复。')],
  'i-7': [L('Assigned by Alex. Due in 2 days, high priority.', '由 Alex 分配，2 天后到期，高优先级。')],
  'i-11': [L('Excerpts are anonymised.', '摘录已匿名化。'), L('Consent forms are attached to the research page.', '知情同意书已附在研究页面。')],
  'i-14': [L('Scorecard: accuracy 86, escalation 91, tone 78.', '评分卡：准确度 86，升级 91，语气 78。')],
  'i-12': [L('Mei: “Totals should align right.”', '苏梅：“合计应右对齐。”')],
  'i-15': [L('9 tasks done, 2 automations failed once, 3 new signals.', '完成 9 项任务，2 个自动化各失败一次，新增 3 条信号。')],
}
