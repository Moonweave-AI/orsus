/**
 * ChatView (P26): a 720px column. Human messages are a soft right-aligned block, agent text has no bubble and uses
 * the real MarkdownText. Tool groups, reasoning, approvals, questions, plans, deliverables and per-turn usage sit
 * inline. Lands in `ui-chat`.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { MarkdownText } from '@prim/markdown/MarkdownText.tsx'
import { TextShimmer } from '@prim/TextShimmer.tsx'
import { Avatar, Button, IconChevronRight, IconCopy, IconPaperclip, IconArrowDown, Tooltip, toast } from '../../ds/index.ts'
import { IconBranch, IconThumbDown, IconThumbUp, IconFileText, IconAt } from '../ui-conversation/icons.tsx'
import { ToolCallTree } from '../ui-tool/ToolCallTree.tsx'
import { useMarkdownLabels } from '../ui-tool/labels.ts'
import { ApprovalLine } from '../ui-approval/ApprovalPanel.tsx'
import { QuestionReplyView } from '../ui-user-questions/QuestionComposer.tsx'
import { PlanCard } from '../ui-user-questions/PlanReviewPanel.tsx'
import { SpecRecord } from '../ui-user-questions/SpecReviewPanel.tsx'
import { ScheduleCreateCard } from '../ui-schedule/ScheduleCreateCard.tsx'
import { EntityCard } from '../ui-deliverables/EntityCard.tsx'
import { ChangedFiles, PresentedFileCard } from '../ui-deliverables/ChangedFiles.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { fmtTokens } from '../../screens/conversation/model.ts'
import { isPending, type Att, type Item, type ScheduleDraft, type Tool, type Usage } from '../../store/domains/conversation.ts'
import css from './chat.module.css'

/** Who speaks a turn: the session agent, a channel member or the current person. */
export interface Speaker { id: string; name: string; kind: 'human' | 'agent' }

export interface ChatHandlers {
  onOpenFile: (path: string) => void
  onOpenReview: (path?: string) => void
  onOpenPlan: () => void
  onFork: () => void
  onRetryTool: (tool: Tool) => void
  /** Enable or discard a drafted automation (`ScheduleCreateCard`). */
  onSchedule?: (itemId: string, ok: boolean, edited?: Partial<ScheduleDraft>) => void
  /** Show "Open run" on agent turns; opens that agent's session as a child transcript. */
  onOpenRun?: (speaker: Speaker, itemId: string) => void
  /** Open a linked object (agent profile, automation, receipt). */
  onOpenHref?: (href: string) => void
}

export function AssistantMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  const labels = useMarkdownLabels()
  return <div className={css.md}><MarkdownText text={text} streaming={streaming} labels={labels} /></div>
}

export function ReasoningRow({ text, secs, live }: { text: string; secs: number; live: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className={css.reason}>
      <button type="button" className={css.reasonHead} aria-expanded={open} onClick={() => { setOpen((o) => !o) }}>
        <span className={css.chev} data-open={open ? '' : undefined}><IconChevronRight size={14} /></span>
        {live ? <TextShimmer active>{t('conv.thinking')}</TextShimmer> : <span>{t('conv.thought', { n: secs })}</span>}
      </button>
      {open && <p className={css.reasonBody}>{text}</p>}
    </div>
  )
}

export function TurnUsagePanel({ usage }: { usage: Usage }) {
  const t = useT(); const f = useFormat()
  const rows: [string, string][] = [[t('conv.usage.in'), fmtTokens(usage.inTok)], [t('conv.usage.out'), fmtTokens(usage.outTok)], [t('conv.usage.cache'), `${usage.cache}%`], [t('conv.usage.time'), `${usage.secs}s`], [t('conv.usage.tools'), f.num(usage.tools)], [t('conv.usage.cost'), f.money(usage.cost)]]
  return <dl className={css.usagePanel}>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
}

export function RunningStatus({ since }: { since: number }) {
  const t = useT()
  const [secs, setSecs] = useState(0)
  useEffect(() => { const id = setInterval(() => { setSecs(Math.round((Date.now() - since) / 1000)) }, 1000); return () => { clearInterval(id) } }, [since])
  return <div className={css.running} role="status" aria-live="polite"><span className={css.pulse} /><TextShimmer active>{t('conv.working')}</TextShimmer><span>{secs}s</span></div>
}

function Attachment({ a }: { a: Att }) {
  const Icon = a.kind === 'ref-session' ? IconAt : a.kind === 'ref-file' ? IconFileText : IconPaperclip
  return <span className={css.chip}><Icon size={12} /><span>{a.name}</span></span>
}

/**
 * A person's message. Own messages are a soft block aligned to the right; other people's messages sit on the left under
 * their identity row. `actions` renders after the time (copy is always offered).
 */
export function UserMessage({ text, at, atts, speaker, mine = true, actions }: { text: string; at?: number; atts?: Att[]; speaker?: Speaker; mine?: boolean; actions?: ReactNode }) {
  const t = useT(); const f = useFormat()
  return (
    <div className={css.user} data-mine={mine ? '' : undefined}>
      {!mine && speaker && <div className={css.turnHead}><Avatar kind={speaker.kind} name={speaker.name} size={24} /><strong>{speaker.name}</strong>{at != null && at > 0 && <time dateTime={new Date(at).toISOString()}>{f.date(at, 'time')}</time>}</div>}
      {atts && atts.length > 0 && <div className={css.atts}>{atts.map((a) => <Attachment key={a.id} a={a} />)}</div>}
      <div className={css.userBlock}>{text}</div>
      <div className={css.userMeta}>{mine && at != null && at > 0 && <time dateTime={new Date(at).toISOString()} title={f.date(at, 'datetime')}>{f.date(at, 'time')}</time>}
        <Tooltip label={t('conv.copy')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.copy')} icon={<IconCopy size={14} />} onClick={() => { void navigator.clipboard?.writeText(text).catch(() => undefined); toast({ title: t('conv.copied'), tone: 'success' }) }} /></Tooltip>{actions}</div>
    </div>
  )
}

/**
 * An assistant turn: identity row (avatar, name, time, optional "Open run") over a body column with no box.
 * Reused by the conversation window, channels, child transcripts and Ask answers.
 */
export function AssistantTurn({ speaker, at, onOpenRun, trailing, children }: { speaker: Speaker; at?: number; onOpenRun?: () => void; trailing?: ReactNode; children: ReactNode }) {
  const t = useT(); const f = useFormat()
  return (
    <section className={css.turn} aria-label={speaker.name} data-speaker={speaker.id}>
      <div className={css.turnHead}>
        <Avatar kind={speaker.kind} name={speaker.name} size={24} /><strong>{speaker.name}</strong>
        {at != null && at > 0 && <time dateTime={new Date(at).toISOString()}>{f.date(at, 'time')}</time>}
        <span className={css.turnSpacer} />
        {onOpenRun && <Button size="sm" variant="ghost" className={css.runBtn ?? ''} icon={<IconBranch size={14} />} onClick={onOpenRun}>{t('conv.openRun')}</Button>}
        {trailing}
      </div>
      <div className={css.turnBody}>{children}</div>
    </section>
  )
}

function AssistantMessage({ item, onFork }: { item: Extract<Item, { kind: 'assistant' }>; onFork: () => void }) {
  const t = useT(); const f = useFormat(); const lang = useLang()
  const [fb, setFb] = useState<'up' | 'down' | null>(null)
  const [usage, setUsage] = useState(false)
  const text = loc(item.text, lang)
  return (
    <div className={css.assistant} data-streaming={item.streaming ? '' : undefined}>
      <AssistantMarkdown text={text} streaming={!!item.streaming} />
      {!item.streaming && (
        <div className={css.acts}>
          <Tooltip label={t('conv.copy')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.copy')} icon={<IconCopy size={14} />} onClick={() => { void navigator.clipboard?.writeText(text).catch(() => undefined); toast({ title: t('conv.copied'), tone: 'success' }) }} /></Tooltip>
          <Tooltip label={t('conv.fb.good')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.fb.good')} aria-pressed={fb === 'up'} icon={<IconThumbUp size={14} />} onClick={() => { setFb(fb === 'up' ? null : 'up'); if (fb !== 'up') toast({ title: t('conv.fb.thanks'), tone: 'success' }) }} /></Tooltip>
          <Tooltip label={t('conv.fb.bad')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.fb.bad')} aria-pressed={fb === 'down'} icon={<IconThumbDown size={14} />} onClick={() => { setFb(fb === 'down' ? null : 'down'); if (fb !== 'down') toast({ title: t('conv.fb.thanks'), tone: 'success' }) }} /></Tooltip>
          <Tooltip label={t('conv.fork')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.fork')} icon={<IconBranch size={14} />} onClick={onFork} /></Tooltip>
          {item.usage && <button type="button" className={css.usageBtn} aria-expanded={usage} onClick={() => { setUsage((u) => !u) }}>{t('conv.usage.summary', { tok: fmtTokens(item.usage.inTok + item.usage.outTok), secs: item.usage.secs })}</button>}
          <time dateTime={new Date(item.at).toISOString()} title={f.date(item.at, 'datetime')}>{f.date(item.at, 'time')}</time>
        </div>
      )}
      {usage && item.usage && <TurnUsagePanel usage={item.usage} />}
    </div>
  )
}

export function ChatView({ items, live, runStart, agent, speakers, meId, handlers, turnTrailing, userActions, onNearBottom }: {
  items: Item[]; live: boolean; runStart: number
  /** Default speaker of assistant items without an author. */
  agent: Speaker
  /** Speakers by person id, for items that carry an `authorId`. */
  speakers?: Record<string, Speaker>
  /** Person id of the viewer; their messages are right-aligned. */
  meId?: string
  handlers: ChatHandlers
  /** Extra controls on the identity row of an agent turn. */
  turnTrailing?: (speaker: Speaker, itemId: string) => ReactNode
  userActions?: (item: Extract<Item, { kind: 'user' }>) => ReactNode
  onNearBottom?: (near: boolean) => void
}) {
  const t = useT(); const f = useFormat(); const lang = useLang()
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const last = items[items.length - 1]
  const sig = items.length + ':' + (last?.kind === 'assistant' ? loc(last.text, lang).length : last?.kind === 'tools' ? last.tools.map((x) => x.status + (x.output?.length ?? 0)).join() : '')
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (pinned.current) el.scrollTop = el.scrollHeight
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (near) { pinned.current = true; setAway(false) }
  }, [sig, agent.id])
  const onScroll = (): void => { const el = ref.current; if (!el) return; const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80; pinned.current = near; setAway(!near); onNearBottom?.(near) }
  const jump = (): void => { const el = ref.current; if (el) { el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) } }
  let prevDay = ''
  const nodes: JSX.Element[] = []
  let turn: { key: string; speaker: Speaker; at: number; body: JSX.Element[] } | null = null
  const flush = (): void => { if (turn) { const tn = turn; nodes.push(<AssistantTurn key={'turn-' + tn.key} speaker={tn.speaker} at={tn.at} {...(handlers.onOpenRun && tn.speaker.kind === 'agent' ? { onOpenRun: () => { handlers.onOpenRun?.(tn.speaker, tn.key) } } : {})} trailing={turnTrailing?.(tn.speaker, tn.key)}>{tn.body}</AssistantTurn>); turn = null } }
  const speakerOf = (it: Item): Speaker => (it.authorId ? speakers?.[it.authorId] : undefined) ?? agent
  const firstAt = items.reduce<number>((v, x) => v || ('at' in x ? x.at : 0), 0)
  if (firstAt) { prevDay = f.date(firstAt, 'long'); nodes.push(<div key="day-first" className={css.day}>{prevDay}</div>) }
  for (const it of items) {
    const at = 'at' in it ? it.at : 0
    const day = at ? f.date(at, 'long') : ''
    if (at && day !== prevDay) { prevDay = day; flush(); nodes.push(<div key={'day-' + it.id} className={css.day}>{day}</div>) }
    if (it.kind === 'user') {
      flush()
      const mine = !it.authorId || it.authorId === meId
      nodes.push(<Fragment key={it.id}><UserMessage text={loc(it.text, lang)} at={it.at} {...(it.atts ? { atts: it.atts } : {})} {...(it.authorId && speakers?.[it.authorId] ? { speaker: speakers[it.authorId] as Speaker } : {})} mine={mine} actions={userActions?.(it)} /></Fragment>)
      continue
    }
    let body: JSX.Element | null = null
    switch (it.kind) {
      case 'reasoning': body = <ReasoningRow text={loc(it.text, lang)} secs={it.secs} live={!!it.live} />; break
      case 'tools': body = <ToolCallTree tools={it.tools} live={live && it === last} onOpenFile={handlers.onOpenFile} onOpenDiff={(p) => { handlers.onOpenReview(p) }} onRetry={handlers.onRetryTool} />; break
      case 'assistant': body = <AssistantMessage item={it} onFork={handlers.onFork} />; break
      case 'approval': body = <ApprovalLine req={it.req} agent={speakerOf(it).name} />; break
      case 'question': body = it.q.state === 'pending' ? <div className={css.notice} role="status">{t('conv.question.waiting')}</div> : <QuestionReplyView q={it.q} />; break
      case 'plan': body = it.plan.state === 'pending' ? <div className={css.notice} role="status">{t('conv.plan.waiting')}</div> : <PlanCard plan={it.plan} onOpen={handlers.onOpenPlan} />; break
      case 'spec': body = <SpecRecord spec={it.spec} />; break
      case 'schedule': body = <ScheduleCreateCard draft={it.draft} {...(handlers.onSchedule ? { onDecide: (ok: boolean, edited?: Partial<ScheduleDraft>) => { handlers.onSchedule?.(it.id, ok, edited) } } : {})} {...(handlers.onOpenHref && it.draft.automationId && !items.some((x) => x.kind === 'entity' && x.card.id === it.draft.automationId) ? { onOpen: () => { handlers.onOpenHref?.('/automations/' + it.draft.automationId) } } : {})} />; break
      case 'entity': body = <EntityCard card={it.card} {...(handlers.onOpenHref ? { onOpen: () => { handlers.onOpenHref?.(it.card.href) } } : {})} />; break
      case 'deliverables': body = <>{it.files.length > 0 && <ChangedFiles files={it.files} onReview={handlers.onOpenReview} onOpen={handlers.onOpenFile} />}{it.presented.map((p) => <PresentedFileCard key={p.name} file={p} onOpen={() => { handlers.onOpenFile('docs/export-ordering.md') }} />)}</>; break
      case 'notice': body = <div className={css.notice} data-tone={it.tone} role="status">{loc(it.text, lang)}</div>; break
    }
    const sp = speakerOf(it)
    if (turn && turn.speaker.id !== sp.id) flush()
    if (!turn) turn = { key: it.id, speaker: sp, at, body: [] }
    turn.body.push(<Fragment key={it.id}>{body}</Fragment>)
  }
  flush()
  const waiting = items.some((i) => isPending(i))
  const streamingText = last?.kind === 'assistant' && last.streaming
  return (
    <div className={css.root}>
      <div className={css.scroll} ref={ref} onScroll={onScroll} role="log" aria-label={t('conv.transcript')} aria-live="off">
        <div className={css.col}>
          {nodes}
          {live && !streamingText && !waiting && <RunningStatus since={runStart} />}
        </div>
      </div>
      {away && <Button className={css.jump} size="sm" variant="secondary" icon={<IconArrowDown size={14} />} onClick={jump}>{t('conv.jump')}</Button>}
    </div>
  )
}
