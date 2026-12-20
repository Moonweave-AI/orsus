/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Standalone Automations page: recurring schedules & event triggers, structured Trigger & Action cards, live per-step ActionReceipt logs, and SettingItem-based editor. */
import { useState, type ReactNode } from 'react'
import { AlertTriangle, Check, ChevronLeft, Clock, Copy, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import {
  Dialog, IconCloseOutlineRegular, IconSearchOutlineRegular, Toast, kit,
  PageHeader, Skeleton, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { AutomationDraft, AutomationHistoryEntry, AutomationItem, CustomizeController, CustomizeModel, Outcome } from './controller.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import { useOutcomeNotice } from './outcome-notice.ts'
import css from './Automations.module.css'

const {
  Badge, Chip, ErrorState, I, KeyHintBar, Menu, OverlayPanel, PageFrame, PeekFrame,
  PersonAvatar, PersonPicker, ResizeHandle, Segmented, SelectMenu, SettingCard, SettingItem, Switch, useResizable,
} = kit

type AutoFilter = 'all' | 'scheduled' | 'event' | 'manual'
type TriggerCardKind = 'schedule' | 'chat' | 'webhook' | 'workspace'
type ActionCardKind = 'ask-resident' | 'http' | 'mcp-call' | 'notify'
type ChatSource = 'wechat' | 'qq' | 'space-chat' | 'all'
type WorkspaceEventKind = 'record.created' | 'record.status.changed' | 'record.due' | 'mention'
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

function httpPreset(
  key: 'qq-onebot' | 'wecom' | 'feishu' | 'custom',
  t: CustomizeT,
): { readonly method: HttpMethod; readonly url: string; readonly body: string } {
  switch (key) {
    case 'qq-onebot':
      return {
        method: 'POST',
        url: 'http://127.0.0.1:3000/send_group_msg',
        body: JSON.stringify({ group_id: 123456789, message: t('autoPresetMessageSample') }, null, 2),
      }
    case 'wecom':
      return {
        method: 'POST',
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=YOUR_KEY',
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: t('autoPresetUpdateSample') } }, null, 2),
      }
    case 'feishu':
      return {
        method: 'POST',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/YOUR_KEY',
        body: JSON.stringify({ msg_type: 'text', content: { text: t('autoPresetUpdateSample') } }, null, 2),
      }
    case 'custom':
      return {
        method: 'POST',
        url: 'https://api.example.com/webhook',
        body: JSON.stringify({ event: 'automation', status: 'ok' }, null, 2),
      }
  }
}

function originUrl(): string {
  return typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'http://127.0.0.1:3080'
}

function ownerName(model: CustomizeModel, id: string): string {
  return model.agents.find(agent => agent.id === id)?.name ?? id
}

function projectName(model: CustomizeModel, id: string | undefined): string | undefined {
  if (id === undefined) return undefined
  return model.projects.find(project => project.id === id)?.name ?? id
}

function formatShortTime(stamp: number): string {
  return new Date(stamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function isManualAutomation(item: AutomationItem, t: CustomizeT): boolean {
  const lower = item.cadence.trim().toLowerCase()
  return lower === 'manual' || lower === t('kindManual').toLowerCase()
}

function nextRunLabel(item: AutomationItem, t: CustomizeT): string {
  if (!item.on) return t('paused')
  if (item.kind === 'automation' || isManualAutomation(item, t)) return item.cadence
  const match = /(\d{1,2}:\d{2})/.exec(item.cadence)
  const time = match?.[1] ?? '09:00'
  const next = new Date(Date.now() + 86_400_000)
  return `${next.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`
}

const WEEKDAYS: readonly { readonly id: string; readonly key: CustomizeKey }[] = [
  { id: 'Mon', key: 'monShort' },
  { id: 'Tue', key: 'tueShort' },
  { id: 'Wed', key: 'wedShort' },
  { id: 'Thu', key: 'thuShort' },
  { id: 'Fri', key: 'friShort' },
  { id: 'Sat', key: 'satShort' },
  { id: 'Sun', key: 'sunShort' },
]

function buildNextThree(freq: 'daily' | 'weekly' | 'custom', days: readonly string[], time: string): string[] {
  const out: string[] = []
  const now = new Date()
  for (let offset = 1; offset <= 21 && out.length < 3; offset++) {
    const d = new Date(now.getTime() + offset * 86_400_000)
    const dayName = WEEKDAYS[(d.getDay() + 6) % 7]?.id
    if (dayName === undefined) continue
    if (freq === 'weekly' && days.length > 0 && !days.includes(dayName)) continue
    out.push(`${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`)
  }
  return out
}

function AutomationRowsSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.autoGrid} aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3, 4, 5].map(row => (
        <div key={row} className={css.autoCard}>
          <div className={css.sk}>
            <Skeleton height={32} width={32} radius={8} />
            <div className={css.skText}>
              <Skeleton height={13} width={130 + (row % 2) * 32} />
              <Skeleton height={10} width={180 + (row % 3) * 24} />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * Responsive Bento card grid of recurring schedules and event-driven automations.
 * @param props - copy, model, search query, optional type filter, selection, and callbacks.
 * @returns the automation Bento cards or empty state.
 */
export function AutomationsTab({
  t, model, q, filter = 'all', sel, onOpen, onToggle,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly q: string
  readonly filter?: AutoFilter
  readonly sel: string
  readonly onOpen: (id: string) => void
  readonly onNew?: (() => void) | undefined
  readonly onToggle: (item: AutomationItem, on: boolean) => void
}): ReactNode {
  const list = model.automations.filter((item) => {
    const manual = isManualAutomation(item, t)
    if (filter === 'scheduled' && (item.kind !== 'schedule' || manual)) return false
    if (filter === 'event' && item.kind !== 'automation') return false
    if (filter === 'manual' && !manual) return false
    return q === '' || [item.title, item.cadence, ownerName(model, item.owner)].some(text => text.toLowerCase().includes(q.toLowerCase()))
  })
  if (model.automations.length === 0) {
    return <EmptyState icon={<Clock size={20} />} title={t('noAutomationsYet')} body={t('automationsEmptyHint')} />
  }
  if (list.length === 0) {
    return <EmptyState icon={<Clock size={20} />} title={q === '' ? t('noMatches') : t('noAutomationsMatch', { q })} body={t('tryAnotherKeywordOrCreate')} />
  }
  return (
    <div className={css.autoGrid} role="table" aria-label={t('automations')}>
      {list.map((item) => {
        const last = item.history[0]
        const ownerAgent = model.agents.find(agent => agent.id === item.owner)
        const owner = ownerAgent?.name ?? item.owner
        const proj = projectName(model, item.project)
        const manual = isManualAutomation(item, t)
        const kindLabel = item.kind === 'automation' ? t('filterEvent') : manual ? t('filterManual') : t('filterScheduled')
        return (
          <article key={`${item.kind}:${item.id}`} className={css.autoCard} role="row" data-sel={sel === item.id} data-dim={!item.on}>
            <div className={css.autoCardTop}>
              <button type="button" className={css.autoOpen} role="cell" aria-label={item.title} aria-expanded={sel === item.id} onClick={() => { onOpen(item.id) }}>
                <PersonAvatar id={item.owner} kind="agent" name={owner} avatar={ownerAgent?.avatar} size={32} />
                <span className={css.shelfBody}>
                  <span className={css.shelfTop}>
                    <span className={css.shelfTitle}>{item.title}</span>
                  </span>
                  <span className={`${css.ds} ${css.trunc}`}>{proj === undefined ? owner : `${owner} · ${proj}`}</span>
                  {item.instruction !== undefined && item.instruction !== '' && (
                    <span className={css.cardDs}>{item.instruction}</span>
                  )}
                </span>
              </button>
              <div className={css.shelfAct}>
                <Switch label={t('enable', { name: item.title })} checked={item.on} onChange={(on) => { onToggle(item, on) }} />
              </div>
            </div>
            <div className={css.autoMetaGrid}>
              <div className={css.autoMetaItem}>
                <span className={css.autoMetaLabel}>{t('schedule')}</span>
                <span className={`${css.autoMetaVal} ${css.trunc}`}>{item.cadence}</span>
              </div>
              <div className={css.autoMetaItem}>
                <span className={css.autoMetaLabel}>{t('nextRun')}</span>
                <span className={`${css.autoMetaVal} ${css.tnum} ${css.trunc}`}>{nextRunLabel(item, t)}</span>
              </div>
            </div>
            <div className={css.autoCardFoot}>
              <Badge v="outline">{kindLabel}</Badge>
              {last === undefined ? (
                <span className={css.ds}>{t('neverRun')}</span>
              ) : (
                <span className={css.state} data-v={last.status === 'ok' ? 'success' : 'danger'}>
                  <I icon={last.status === 'ok' ? Check : AlertTriangle} size={13} />
                  <span>{last.status === 'ok' ? t('succeeded') : t('failed')}</span>
                  <span className={`${css.ds} ${css.tnum}`}>{formatShortTime(last.at)}</span>
                </span>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}

function ReceiptsList({ t, run }: { readonly t: CustomizeT; readonly run: AutomationHistoryEntry }): ReactNode {
  const receipts = run.receipts ?? []
  if (receipts.length === 0) return <p className={css.caption}>{t('autoNoReceipts')}</p>
  return (
    <div className={css.receiptList}>
      {receipts.map(receipt => (
        <div key={`${run.id}:${String(receipt.index)}`} className={css.receiptRow}>
          <Badge v={receipt.status === 'done' || receipt.status === 'delivered' ? 'accent' : receipt.status === 'failed' || receipt.status === 'denied' ? 'danger' : 'warning'}>
            {`#${String(receipt.index + 1)} ${receipt.kind}`}
          </Badge>
          <div className={css.grow}>
            <div className={css.nm}>
              <span>{receipt.status}</span>
              {receipt.durationMs !== undefined && <span className={`${css.caption} ${css.tnum}`}>{t('autoDurationMs', { n: receipt.durationMs })}</span>}
            </div>
            {receipt.detail !== undefined && receipt.detail !== '' && <div className={css.ds}>{receipt.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

function RunPage({
  t, item, run, onBack, onRunNow,
}: {
  readonly t: CustomizeT
  readonly item: AutomationItem
  readonly run: AutomationHistoryEntry
  readonly onBack: () => void
  readonly onRunNow: () => void
}): ReactNode {
  return (
    <>
      <Button variant="ghost" size="sm" icon={<ChevronLeft size={16} />} onClick={onBack}>{t('back')}</Button>
      <h2 className={css.title}>{t('runLog')}</h2>
      {run.status === 'failed' && (
        <div className={css.banner} data-v="danger" role="alert">
          <I icon={AlertTriangle} size={14} />
          <span className={css.grow}>{t('runFailedBanner')}</span>
          <Button variant="secondary" size="xs" onClick={onRunNow}>{t('retry')}</Button>
        </div>
      )}
      <div className={css.peekCard}>
        <div className={css.props}>
          <div className={css.k}>{t('status')}</div>
          <div className={css.v}>{run.outcome ?? (run.status === 'ok' ? t('succeeded') : t('failed'))}</div>
          <div className={css.k}>{t('schedule')}</div>
          <div className={css.v}>{run.manual === true ? t('manual') : t('scheduled')}</div>
          <div className={css.k}>{t('lastResult')}</div>
          <div className={`${css.v} ${css.tnum}`}>{new Date(run.at).toLocaleString()}</div>
        </div>
      </div>
      <div className={css.peekSec}>
        <div className={css.sectionLabel}>{t('autoActionReceipts')}</div>
        <ReceiptsList t={t} run={run} />
      </div>
      <pre className={css.pre}>{`${item.title}\n${run.outcome ?? (run.status === 'ok' ? t('succeeded') : t('failed'))} · ${new Date(run.at).toISOString()}`}</pre>
    </>
  )
}

/**
 * Detail peek of one schedule or automation, including live per-step ActionReceipt logs.
 * @param props - item, model, and callbacks.
 * @returns the peek frame.
 */
export function AutomationPeek({
  t, model, item, onClose, onToggle, onRunNow, onEdit, onDuplicate, onDelete,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly item: AutomationItem
  readonly onClose: () => void
  readonly onToggle: (on: boolean) => void
  readonly onRunNow: () => void
  readonly onEdit: () => void
  readonly onDuplicate?: () => void
  readonly onDelete: () => void
}): ReactNode {
  const [activeRun, setActiveRun] = useState<AutomationHistoryEntry | null>(null)
  const ownerAgent = model.agents.find(agent => agent.id === item.owner)
  const owner = ownerAgent?.name ?? item.owner
  const proj = projectName(model, item.project)
  const overlapText = item.overlap === 'skip' ? t('skipThisRun') : item.overlap === 'queue' ? t('queueIt') : t('runAlongside')
  const latestRun = item.history[0]
  return (
    <PeekFrame onClose={onClose} footer={<KeyHintBar hints={[{ keys: ['Esc'], label: t('close') }]} />}>
      {activeRun !== null ? (
        <RunPage t={t} item={item} run={activeRun} onBack={() => { setActiveRun(null) }} onRunNow={onRunNow} />
      ) : (
        <>
          <h2 className={css.title}>{item.title}</h2>
          <div className={css.actions}>
            <Button variant="secondary" size="sm" icon={<Play size={16} />} onClick={onRunNow}>{t('runNow')}</Button>
            <Button variant="secondary" size="sm" icon={item.on ? <Pause size={16} /> : <Play size={16} />} onClick={() => { onToggle(!item.on) }}>{item.on ? t('pause') : t('resume')}</Button>
            <Button size="sm" variant="ghost" icon={<Pencil size={16} />} onClick={onEdit}>{t('edit')}</Button>
            {onDuplicate !== undefined && <Button size="sm" variant="ghost" icon={<Copy size={16} />} onClick={onDuplicate}>{t('duplicate')}</Button>}
          </div>
          <div className={css.peekCard}>
            <div className={css.props}>
              <div className={css.k}>{t('owner')}</div><div className={css.v}><PersonAvatar id={item.owner} kind="agent" name={owner} avatar={ownerAgent?.avatar} size={20} />{owner}</div>
              <div className={css.k}>{t('schedule')}</div><div className={css.v}>{item.cadence}</div>
              <div className={css.k}>{t('nextRun')}</div><div className={`${css.v} ${css.tnum}`}>{nextRunLabel(item, t)}</div>
              {proj !== undefined && <><div className={css.k}>{t('project')}</div><div className={css.v}>{proj}</div></>}
              <div className={css.k}>{t('ifStillRunning')}</div><div className={css.v}>{overlapText}</div>
              <div className={css.k}>{t('onFailure')}</div><div className={css.v}>{item.notify ? t('notifyMeInbox') : t('doNotNotify')}</div>
            </div>
          </div>
          {item.instruction !== undefined && item.instruction !== '' && (
            <div className={css.peekSec}>
              <div className={css.sectionLabel}>{t('instruction')}</div>
              <pre className={css.pre}>{item.instruction}</pre>
            </div>
          )}
          {latestRun?.receipts !== undefined && latestRun.receipts.length > 0 && (
            <div className={css.peekSec}>
              <div className={css.sectionLabel}>{t('autoActionReceipts')}</div>
              <ReceiptsList t={t} run={latestRun} />
            </div>
          )}
          <div className={css.peekSec}>
            <div className={css.sectionLabel}>{t('runHistory')}</div>
            {item.history.length === 0 ? <p className={css.body}>{t('notRunYet')}</p> : (
              <div className={css.list}>
                {item.history.map(entry => (
                  <button key={entry.id} type="button" className={css.runBtn} onClick={() => { setActiveRun(entry) }}>
                    <I icon={entry.status === 'ok' ? Check : AlertTriangle} size={14} />
                    <span className={css.grow}>{entry.status === 'ok' ? t('succeeded') : t('failed')} · {entry.manual === true ? t('manual') : t('scheduled')}</span>
                    <span className={`${css.ds} ${css.tnum}`}>{formatShortTime(entry.at)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={css.foot}><Button variant="danger" size="sm" icon={<Trash2 size={16} />} onClick={onDelete}>{t('delete')}</Button></div>
        </>
      )}
    </PeekFrame>
  )
}

function inferInitialTrigger(item: AutomationItem | undefined): TriggerCardKind {
  if (item === undefined || item.kind === 'schedule') return 'schedule'
  const specKind = item.triggerSpec?.['kind']
  if (specKind === 'chat.message' || item.cadence.startsWith('chat.message')) return 'chat'
  if (specKind === 'webhook' || item.cadence.startsWith('webhook:')) return 'webhook'
  return 'workspace'
}

function inferInitialAction(item: AutomationItem | undefined, hasAgents: boolean): ActionCardKind {
  const first = item?.actions?.[0]?.['kind']
  if (first === 'http' || first === 'mcp-call' || first === 'notify') return first
  if (first === 'ask-resident') return 'ask-resident'
  return hasAgents ? 'ask-resident' : 'notify'
}

/**
 * Dialog for creating or editing a schedule or automation with structured Trigger and Action cards.
 * Stays open with an inline danger banner when saving fails.
 * @param props - copy, model, optional existing item, and callbacks.
 * @returns the dialog.
 */
export function AutomationEditor({
  t, model, item, onClose, onSave,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly item: AutomationItem | undefined
  readonly onClose: () => void
  readonly onSave: (draft: AutomationDraft) => Promise<Outcome> | void
}): ReactNode {
  const hasAgents = model.agents.length > 0
  const [triggerCard, setTriggerCard] = useState<TriggerCardKind>(() => inferInitialTrigger(item))
  const [actionCard, setActionCard] = useState<ActionCardKind>(() => inferInitialAction(item, hasAgents))
  const [title, setTitle] = useState(item?.title ?? '')
  const [owner, setOwner] = useState(() => (item?.owner !== undefined && model.agents.some(a => a.id === item.owner) ? item.owner : (model.agents[0]?.id ?? '')))
  const [freq, setFreq] = useState<'daily' | 'weekly' | 'custom'>(item === undefined ? 'weekly' : 'custom')
  const [days, setDays] = useState<string[]>(['Mon'])
  const [time, setTime] = useState('09:00')
  const [cadence, setCadence] = useState(item?.cadence ?? '')
  const [chatSource, setChatSource] = useState<ChatSource>('wechat')
  const [chatChannel, setChatChannel] = useState('')
  const [chatKeyword, setChatKeyword] = useState('')
  const [webhookSlug, setWebhookSlug] = useState(() => {
    const raw = item?.triggerSpec?.['hook']
    if (typeof raw === 'string' && raw !== '') return raw
    if (item?.cadence.startsWith('webhook:') === true) return item.cadence.slice('webhook:'.length)
    return 'deploy'
  })
  const [workspaceEvt, setWorkspaceEvt] = useState<WorkspaceEventKind>('record.created')
  const [project, setProject] = useState(item?.project ?? '')
  const [instruction, setInstruction] = useState(item?.instruction ?? '')
  const [httpMethod, setHttpMethod] = useState<HttpMethod>(() => {
    const m = item?.actions?.[0]?.['method']
    return m === 'GET' || m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE' ? m : 'POST'
  })
  const [httpUrl, setHttpUrl] = useState(() => {
    const u = item?.actions?.[0]?.['url']
    return typeof u === 'string' ? u : ''
  })
  const [httpBody, setHttpBody] = useState(() => {
    const b = item?.actions?.[0]?.['body']
    return typeof b === 'string' ? b : ''
  })
  const [mcpServer, setMcpServer] = useState(() => {
    const s = item?.actions?.[0]?.['server']
    return typeof s === 'string' ? s : ''
  })
  const [mcpTool, setMcpTool] = useState(() => {
    const s = item?.actions?.[0]?.['tool']
    return typeof s === 'string' ? s : ''
  })
  const [mcpArgs, setMcpArgs] = useState(() => {
    const a = item?.actions?.[0]?.['args']
    return a !== undefined ? JSON.stringify(a, null, 2) : '{}'
  })
  const [overlap, setOverlap] = useState<'skip' | 'queue' | 'allow'>(item?.overlap ?? 'skip')
  const [notify, setNotify] = useState(item?.notify ?? true)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [copiedWebhook, setCopiedWebhook] = useState(false)

  const resolvedCadence = (() => {
    if (triggerCard === 'schedule') {
      return freq !== 'custom'
        ? (freq === 'daily' ? `Daily ${time}` : `${days.join(', ')} ${time}`)
        : cadence.trim()
    }
    if (triggerCard === 'chat') {
      const ch = chatChannel.trim()
      if (ch !== '') return `chat.message:${chatSource === 'all' ? ch : `${chatSource}:${ch}`}`
      return chatSource === 'all' ? 'chat.message' : `chat.message:${chatSource}`
    }
    if (triggerCard === 'webhook') {
      const slugVal = webhookSlug.trim()
      return slugVal === '' ? '' : `webhook:${slugVal}`
    }
    return workspaceEvt
  })()

  const parsedMcpArgs = (() => {
    if (actionCard !== 'mcp-call') return {}
    try {
      const val: unknown = JSON.parse(mcpArgs.trim() || '{}')
      return typeof val === 'object' && val !== null && !Array.isArray(val) ? val as Record<string, JsonValue> : null
    } catch (_error) {
      return null
    }
  })()

  const actionValid = actionCard === 'ask-resident'
    ? hasAgents && owner !== ''
    : actionCard === 'http'
      ? /^https?:\/\/.+/i.test(httpUrl.trim())
      : actionCard === 'mcp-call'
        ? mcpServer.trim() !== '' && mcpTool.trim() !== '' && parsedMcpArgs !== null
        : true

  const valid = title.trim() !== '' && resolvedCadence !== '' && actionValid && !busy
  const kind: 'schedule' | 'automation' = triggerCard === 'schedule' ? 'schedule' : 'automation'

  const buildTriggerSpec = (): Readonly<Record<string, JsonValue>> | undefined => {
    if (triggerCard === 'schedule') return undefined
    if (triggerCard === 'chat') {
      const ch = chatChannel.trim()
      const channel = ch !== '' ? (chatSource === 'all' ? ch : `${chatSource}:${ch}`) : (chatSource === 'all' ? undefined : chatSource)
      return channel === undefined ? { kind: 'chat.message' } : { kind: 'chat.message', channel }
    }
    if (triggerCard === 'webhook') {
      return { kind: 'webhook', hook: webhookSlug.trim() }
    }
    if (workspaceEvt === 'record.due') return { kind: 'record.due', leadMinutes: 60 }
    return { kind: workspaceEvt }
  }

  const buildActions = (): readonly Readonly<Record<string, JsonValue>>[] => {
    const trimmedInstr = instruction.trim() || title.trim()
    if (actionCard === 'ask-resident' && owner !== '') {
      return [{ kind: 'ask-resident', resident: owner, instruction: trimmedInstr, autonomyCap: 2, budgetCap: 1 }]
    }
    if (actionCard === 'http') {
      const bodyTrim = httpBody.trim()
      return [{ kind: 'http', method: httpMethod, url: httpUrl.trim(), ...(bodyTrim === '' ? {} : { body: bodyTrim }) }]
    }
    if (actionCard === 'mcp-call' && parsedMcpArgs !== null) {
      return [{ kind: 'mcp-call', server: mcpServer.trim(), tool: mcpTool.trim(), args: parsedMcpArgs }]
    }
    return [{ kind: 'notify', to: [], text: trimmedInstr }]
  }

  const save = (): void => {
    if (!valid) return
    const triggerSpec = buildTriggerSpec()
    const actions = buildActions()
    const keyword = chatKeyword.trim()
    const conditions: Readonly<Record<string, JsonValue>> | undefined = triggerCard === 'chat' && keyword !== ''
      ? { kind: 'property', propertyId: 'text', op: 'contains', value: keyword }
      : undefined
    const draft: AutomationDraft = {
      kind,
      title: title.trim(),
      ...(owner !== '' ? { owner } : {}),
      cadence: resolvedCadence,
      overlap,
      notify,
      ...(project === '' ? {} : { project }),
      ...(instruction.trim() === '' ? {} : { instruction: instruction.trim() }),
      ...(triggerSpec === undefined ? {} : { triggerSpec }),
      actions,
      ...(conditions === undefined ? {} : { conditions }),
      approveExternal: actionCard === 'http' || actionCard === 'mcp-call',
    }
    setBusy(true)
    setSubmitError(null)
    const maybe = onSave(draft)
    if (maybe !== undefined && typeof maybe.then === 'function') {
      void maybe.then((outcome) => {
        setBusy(false)
        if (outcome.ok) onClose()
        else setSubmitError(t(outcome.key))
      })
    } else {
      setBusy(false)
      onClose()
    }
  }

  const toggleDay = (id: string): void => {
    setDays(current => current.includes(id) ? (current.length > 1 ? current.filter(d => d !== id) : current) : [...current, id])
  }
  const nextThree = triggerCard === 'schedule' && freq !== 'custom' ? buildNextThree(freq, days, time) : []
  const webhookEndpoint = `${originUrl()}/api/automations/webhooks/${webhookSlug.trim() || 'hook'}`

  const applyPreset = (key: 'qq-onebot' | 'wecom' | 'feishu' | 'custom'): void => {
    const preset = httpPreset(key, t)
    setHttpMethod(preset.method)
    setHttpUrl(preset.url)
    setHttpBody(preset.body)
  }

  return (
    <Dialog title={item === undefined ? t('newAutomation') : t('editAutomation')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" aria-label={item === undefined ? t('create') : t('save')} disabled={!valid} onClick={save}>{item === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={AlertTriangle} size={14} />
            <span>{submitError}</span>
          </div>
        )}
        <SettingCard>
          <SettingItem
            label={t('name')}
            control={<div className={css.editorControl}><kit.Input aria-label={t('name')} value={title} onChange={(event) => { setTitle(event.target.value) }} /></div>}
          />
          {item === undefined && (
            <div className={css.cardBlock}>
              <div className={css.fieldLabel}>{t('triggerType')}</div>
              <div className={css.triggerGrid} role="group" aria-label={t('triggerType')}>
                {([
                  ['schedule', t('autoTriggerSchedule')],
                  ['chat', t('autoTriggerChat')],
                  ['webhook', t('autoTriggerWebhook')],
                  ['workspace', t('autoTriggerWorkspace')],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={css.triggerCard}
                    aria-pressed={triggerCard === id}
                    onClick={() => { setTriggerCard(id) }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {triggerCard === 'schedule' && (
            <>
              <SettingItem
                label={t('frequency')}
                control={(
                  <div className={css.fitSeg}>
                    <Segmented
                      variant="light"
                      value={freq}
                      onChange={setFreq}
                      items={[
                        { id: 'daily', label: t('freqDaily') },
                        { id: 'weekly', label: t('freqWeekly') },
                        { id: 'custom', label: t('freqCustom') },
                      ]}
                    />
                  </div>
                )}
              />
              {freq === 'weekly' && (
                <SettingItem
                  label={t('weekdays')}
                  control={(
                    <div className={css.days}>
                      {WEEKDAYS.map(day => (
                        <button
                          key={day.id}
                          type="button"
                          className={css.dayBtn}
                          aria-pressed={days.includes(day.id)}
                          onClick={() => { toggleDay(day.id) }}
                        >
                          {t(day.key)}
                        </button>
                      ))}
                    </div>
                  )}
                />
              )}
              {freq !== 'custom' ? (
                <SettingItem
                  label={t('cadence')}
                  hint={nextThree.length > 0 ? `${t('nextThree')} ${nextThree.join(' · ')}` : undefined}
                  control={<div className={css.editorControl}><kit.Input aria-label={t('cadence')} value={time} onChange={(event) => { setTime(event.target.value) }} /></div>}
                />
              ) : (
                <SettingItem
                  label={t('cadence')}
                  control={<div className={css.editorControl}><kit.Input aria-label={t('cadence')} value={cadence} onChange={(event) => { setCadence(event.target.value) }} /></div>}
                />
              )}
            </>
          )}
          {triggerCard === 'chat' && (
            <>
              <SettingItem
                label={t('autoChatSource')}
                control={(
                  <Segmented
                    variant="light"
                    aria-label={t('autoChatSource')}
                    value={chatSource}
                    onChange={setChatSource}
                    items={[
                      { id: 'wechat', label: t('autoChatSourceWechat') },
                      { id: 'qq', label: t('autoChatSourceQq') },
                      { id: 'space-chat', label: t('autoChatSourceSpace') },
                      { id: 'all', label: t('autoChatSourceAll') },
                    ]}
                  />
                )}
              />
              <SettingItem
                label={t('autoChatChannel')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoChatChannel')} value={chatChannel} onChange={(event) => { setChatChannel(event.target.value) }} placeholder={t('autoChatChannelPlaceholder')} /></div>}
              />
              <SettingItem
                label={t('autoChatKeyword')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoChatKeyword')} value={chatKeyword} onChange={(event) => { setChatKeyword(event.target.value) }} placeholder={t('autoChatKeywordPlaceholder')} /></div>}
              />
            </>
          )}
          {triggerCard === 'webhook' && (
            <>
              <SettingItem
                label={t('autoWebhookSlug')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoWebhookSlug')} value={webhookSlug} onChange={(event) => { setWebhookSlug(event.target.value) }} placeholder={t('autoWebhookSlugPlaceholder')} /></div>}
              />
              <div className={css.cardBlock}>
                <div className={css.channelUrl}>
                  <code>{t('autoWebhookPostEndpoint', { url: webhookEndpoint })}</code>
                  <Button size="xs" variant="ghost" icon={<Copy size={14} />} onClick={() => {
                    const clip = typeof navigator !== 'undefined' ? (navigator as { readonly clipboard?: Clipboard }).clipboard : undefined
                    if (clip !== undefined) void clip.writeText(webhookEndpoint)
                    setCopiedWebhook(true)
                  }}>{copiedWebhook ? t('copied') : t('copy')}</Button>
                </div>
              </div>
            </>
          )}
          {triggerCard === 'workspace' && (
            <SettingItem
              label={t('autoWorkspaceEvent')}
              control={(
                <div className={css.editorControl}>
                  <SelectMenu
                    ariaLabel={t('autoWorkspaceEvent')}
                    value={workspaceEvt}
                    options={[
                      { id: 'record.created', label: t('autoEvtRecordCreated') },
                      { id: 'record.status.changed', label: t('autoEvtStatusChanged') },
                      { id: 'record.due', label: t('autoEvtRecordDue') },
                      { id: 'mention', label: t('autoEvtMention') },
                    ]}
                    onChange={(val) => { setWorkspaceEvt(val) }}
                  />
                </div>
              )}
            />
          )}
        </SettingCard>

        <SettingCard>
          <div className={css.cardBlock}>
            <div className={css.fieldLabel}>{t('autoActionType')}</div>
            <div className={css.triggerGrid} role="group" aria-label={t('autoActionType')}>
              {([
                ['ask-resident', t('autoActAskAgent'), !hasAgents],
                ['http', t('autoActHttp'), false],
                ['mcp-call', t('autoActMcp'), false],
                ['notify', t('autoActNotify'), false],
              ] as const).map(([id, label, disabled]) => (
                <button
                  key={id}
                  type="button"
                  className={css.triggerCard}
                  aria-pressed={actionCard === id}
                  disabled={disabled}
                  onClick={() => { setActionCard(id) }}
                >
                  {label}
                </button>
              ))}
            </div>
            {!hasAgents && (
              <div className={css.banner} role="status">{t('autoNoAgentsWarning')}</div>
            )}
          </div>
          {actionCard === 'ask-resident' && hasAgents && (
            <SettingItem
              label={t('owner')}
              control={(
                <div className={css.editorControl}>
                  <PersonPicker
                    ariaLabel={t('owner')}
                    people={model.agents.map(agent => ({
                      id: agent.id,
                      name: agent.name,
                      kind: 'agent' as const,
                      ...(agent.avatar === undefined ? {} : { avatar: agent.avatar }),
                    }))}
                    value={owner || null}
                    onChange={(picked) => { if (picked !== null) setOwner(picked) }}
                  />
                </div>
              )}
            />
          )}
          {actionCard === 'http' && (
            <>
              <div className={css.cardBlock}>
                <div className={css.chips} role="group" aria-label={t('autoHttpPresets')}>
                  <Chip on={false} onClick={() => { applyPreset('qq-onebot') }}>{t('autoPresetQqOnebot')}</Chip>
                  <Chip on={false} onClick={() => { applyPreset('wecom') }}>{t('autoPresetWecom')}</Chip>
                  <Chip on={false} onClick={() => { applyPreset('feishu') }}>{t('autoPresetFeishu')}</Chip>
                  <Chip on={false} onClick={() => { applyPreset('custom') }}>{t('autoPresetCustomJson')}</Chip>
                </div>
              </div>
              <SettingItem
                label={t('autoHttpMethod')}
                control={(
                  <div className={css.editorControl}>
                    <SelectMenu
                      ariaLabel={t('autoHttpMethod')}
                      value={httpMethod}
                      options={(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] as const).map(m => ({ id: m, label: m }))}
                      onChange={(m) => { setHttpMethod(m) }}
                    />
                  </div>
                )}
              />
              <SettingItem
                label={t('autoHttpUrl')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoHttpUrl')} value={httpUrl} onChange={(event) => { setHttpUrl(event.target.value) }} placeholder={t('autoHttpUrlPlaceholder')} /></div>}
              />
              <div className={css.cardBlock}>
                <kit.Field label={t('autoHttpBody')}>
                  <textarea className={css.area} rows={4} value={httpBody} onChange={(event) => { setHttpBody(event.target.value) }} aria-label={t('autoHttpBody')} />
                </kit.Field>
              </div>
            </>
          )}
          {actionCard === 'mcp-call' && (
            <>
              <SettingItem
                label={t('autoMcpServer')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoMcpServer')} value={mcpServer} onChange={(event) => { setMcpServer(event.target.value) }} /></div>}
              />
              <SettingItem
                label={t('autoMcpTool')}
                control={<div className={css.editorControl}><kit.Input aria-label={t('autoMcpTool')} value={mcpTool} onChange={(event) => { setMcpTool(event.target.value) }} /></div>}
              />
              <div className={css.cardBlock}>
                <kit.Field label={t('autoMcpArgs')} {...(parsedMcpArgs === null ? { error: t('invalidJson') } : {})}>
                  <textarea className={css.area} rows={3} value={mcpArgs} onChange={(event) => { setMcpArgs(event.target.value) }} aria-label={t('autoMcpArgs')} />
                </kit.Field>
              </div>
            </>
          )}
          {model.projects.length > 0 && (
            <SettingItem
              label={t('project')}
              control={(
                <div className={css.editorControl}>
                  <SelectMenu
                    ariaLabel={t('project')}
                    value={project}
                    options={[{ id: '', label: '—' }, ...model.projects.map(proj => ({ id: proj.id, label: proj.name }))]}
                    onChange={setProject}
                  />
                </div>
              )}
            />
          )}
          <SettingItem
            label={t('overlapPolicy')}
            control={(
              <div className={css.chips} role="group" aria-label={t('ifStillRunning')}>
                {(['skip', 'queue', 'allow'] as const).map(mode => (
                  <Chip key={mode} on={overlap === mode} onClick={() => { setOverlap(mode) }}>
                    {mode === 'skip' ? t('skipThisRun') : mode === 'queue' ? t('queueIt') : t('runAlongside')}
                  </Chip>
                ))}
              </div>
            )}
          />
          <SettingItem
            label={t('failureAlerts')}
            description={t('notifyMeInbox')}
            control={<Switch label={t('notifyMeInbox')} checked={notify} onChange={setNotify} />}
          />
        </SettingCard>
        {(actionCard === 'ask-resident' || actionCard === 'notify') && (
          <kit.Field label={actionCard === 'notify' ? t('autoNotifyText') : t('instruction')}>
            <textarea className={css.area} rows={4} value={instruction} onChange={(event) => { setInstruction(event.target.value) }} aria-label={actionCard === 'notify' ? t('autoNotifyText') : t('instruction')} />
          </kit.Field>
        )}
      </div>
    </Dialog>
  )
}

/** Props of the standalone {@link AutomationsPage}. */
export interface AutomationsPageProps {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
  readonly commands: CustomizeController
}

type AutoDialog =
  | { readonly kind: 'edit'; readonly item?: AutomationItem }
  | { readonly kind: 'delete'; readonly item: AutomationItem }

/**
 * First-class Automations page registered in the left sidebar navigation.
 * @param props - localized copy, reactive workspace model hook, and controller commands.
 * @returns the standalone Automations page.
 */
export function AutomationsPage({ t, useModel, commands }: AutomationsPageProps): ReactNode {
  const model = useModel(state => state)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<AutoFilter>('all')
  const [sel, setSel] = useState('')
  const [dialog, setDialog] = useState<AutoDialog | null>(null)
  const { notice, setNotice, report, run } = useOutcomeNotice(t)
  const selAuto = model.automations.find(item => item.id === sel)
  const peekResize = useResizable({ id: 'automations-peek', initial: 440, min: 320, max: 760, edge: 'start', maxRatio: 0.5 })
  const moreItems = [
    { id: 'pauseAll', label: t('pauseAll'), icon: Pause, onSelect: () => { for (const item of model.automations) if (item.on) void run(commands.setAutomationActive(item.kind, item.id, false), t('allPaused')) } },
    { id: 'resumeAll', label: t('resumeAll'), icon: Play, onSelect: () => { for (const item of model.automations) if (!item.on) void run(commands.setAutomationActive(item.kind, item.id, true), t('allResumed')) } },
  ]
  const headerActions = (
    <div className={css.headActions}>
      {model.automations.length > 0 && (
        <Menu
          trigger={triggerProps => <Button {...triggerProps} variant="ghost" size="sm" icon={<MoreHorizontal size={16} />} aria-label={t('moreActions')} />}
          items={moreItems}
        />
      )}
      <Button variant="primary" icon={<Plus size={16} />} kbd="N" aria-label={t('newAutomation')} onClick={() => { setDialog({ kind: 'edit' }) }}>{t('newAutomation')}</Button>
    </div>
  )
  let body: ReactNode
  if (model.status === 'error') {
    body = <ErrorState title={t('couldNotLoadCustomize')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  } else if (model.status === 'loading') {
    body = <AutomationRowsSkeleton label={t('loading')} />
  } else {
    body = (
      <AutomationsTab
        t={t}
        model={model}
        q={q}
        filter={filter}
        sel={sel}
        onOpen={(id) => { setSel(sel === id ? '' : id) }}
        onToggle={(item, on) => { void run(commands.setAutomationActive(item.kind, item.id, on), on ? t('resumed') : t('paused')) }}
      />
    )
  }
  return (
    <div className={css.cz} data-automation-page="">
      <div className={css.mainPane} role="region" aria-label={t('automations')}>
        <PageFrame
          width="wide"
          className={css.in}
          style={{ boxSizing: 'border-box' }}
          footer={<div data-auto-hintbar=""><KeyHintBar hints={[{ keys: ['N'], label: t('newAutomation') }]} /></div>}
        >
          <PageHeader title={t('automations')} subtitle={t('letAnAgentStartOnASchedule')} actions={headerActions} />
          {!model.online && <div className={css.banner} data-v="warning" role="status">{t('youAreOfflineChangesSync')}</div>}
          {model.automations.length > 0 && (
            <div className={css.bar}>
              <div className={css.input}>
                <I icon={IconSearchOutlineRegular} />
                <input aria-label={t('search')} placeholder={t('searchAutomations')} value={q} onChange={(event) => { setQ(event.target.value) }} />
                {q !== '' && <button type="button" className={css.clear} aria-label={t('clearSearch')} onClick={() => { setQ('') }}><I icon={IconCloseOutlineRegular} size={14} /></button>}
              </div>
              <span className={css.grow} />
              <div className={css.chips} role="group" aria-label={t('filters')}>
                {([
                  ['all', t('all')],
                  ['scheduled', t('filterScheduled')],
                  ['event', t('filterEvent')],
                  ['manual', t('filterManual')],
                ] as const).map(([id, label]) => (
                  <Chip key={id} on={filter === id} onClick={() => { setFilter(id) }}>{label}</Chip>
                ))}
              </div>
            </div>
          )}
          {body}
        </PageFrame>
      </div>
      {selAuto !== undefined && (
        <OverlayPanel open onClose={() => { setSel('') }} dockKey="peek.automations" width={peekResize.size} innerRef={peekResize.pane} label={t('automations')}>
          <AutomationPeek
            t={t}
            model={model}
            item={selAuto}
            onClose={() => { setSel('') }}
            onToggle={(on) => { void run(commands.setAutomationActive(selAuto.kind, selAuto.id, on), on ? t('resumed') : t('paused')) }}
            onRunNow={() => { void run(commands.runNow(selAuto.kind, selAuto.id), t('runStarted')) }}
            onEdit={() => { setDialog({ kind: 'edit', item: selAuto }) }}
            onDuplicate={() => {
              void run(commands.saveAutomation({
                kind: selAuto.kind,
                title: t('copyTitle', { title: selAuto.title }),
                owner: selAuto.owner,
                cadence: selAuto.cadence,
                project: selAuto.project,
                instruction: selAuto.instruction,
                overlap: selAuto.overlap,
                notify: selAuto.notify,
                triggerSpec: selAuto.triggerSpec,
                actions: selAuto.actions,
              }, undefined), t('duplicated'))
            }}
            onDelete={() => { setDialog({ kind: 'delete', item: selAuto }) }}
          />
          <ResizeHandle edge="start" dragging={peekResize.dragging} {...peekResize.handleProps} />
        </OverlayPanel>
      )}
      {dialog?.kind === 'edit' && (
        <AutomationEditor
          t={t}
          model={model}
          item={dialog.item}
          onClose={() => { setDialog(null) }}
          onSave={draft => run(commands.saveAutomation(draft, dialog.item), dialog.item === undefined ? t('automationCreated') : t('automationSaved'))}
        />
      )}
      {dialog?.kind === 'delete' && (
        <Dialog title={t('deleteAutomation', { name: dialog.item.title })} size="sm" closeLabel={t('close')} onClose={() => { setDialog(null) }}
          footer={<><Button variant="ghost" onClick={() => { setDialog(null) }}>{t('cancel')}</Button><Button variant="danger" onClick={() => { const { item } = dialog; setDialog(null); setSel(''); void run(commands.deleteAutomationItem(item.kind, item.id), t('automationDeleted')) }}>{t('delete')}</Button></>}>
          <ul className={css.cons}><li>{t('deleteAutomationConfirm')}</li></ul>
        </Dialog>
      )}
      {notice !== null && (
        <Toast
          text={notice.text}
          {...notice.tone === 'danger' ? { icon: <AlertTriangle size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
          {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }}
          onDone={() => { setNotice(null) }}
        />
      )}
    </div>
  )
}
