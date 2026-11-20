/**
 * ChatView (P26): a 720px column. Human messages are a soft right-aligned block, agent text has no bubble and uses
 * the real MarkdownText. Tool groups, reasoning, approvals, questions, plans, deliverables and per-turn usage sit
 * inline. Lands in `ui-chat`.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MarkdownText } from '@prim/markdown/MarkdownText.tsx'
import { TextShimmer } from '@prim/TextShimmer.tsx'
import { Avatar, Button, IconChevronRight, IconCopy, IconPaperclip, IconArrowDown, Tooltip, toast } from '../../ds/index.ts'
import { IconBranch, IconThumbDown, IconThumbUp, IconFileText, IconAt } from '../ui-conversation/icons.tsx'
import { ToolCallTree } from '../ui-tool/ToolCallTree.tsx'
import { useMarkdownLabels } from '../ui-tool/labels.ts'
import { ApprovalLine } from '../ui-approval/ApprovalPanel.tsx'
import { QuestionReplyView } from '../ui-user-questions/QuestionComposer.tsx'
import { PlanCard } from '../ui-user-questions/PlanReviewPanel.tsx'
import { ChangedFiles, PresentedFileCard } from '../ui-deliverables/ChangedFiles.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { fmtTokens } from '../../screens/conversation/model.ts'
import type { Att, Item, Tool, Usage } from '../../store/domains/conversation.ts'
import css from './chat.module.css'

export interface ChatHandlers {
  onOpenFile: (path: string) => void
  onOpenReview: (path?: string) => void
  onOpenPlan: () => void
  onFork: () => void
  onRetryTool: (tool: Tool) => void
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

function UserMessage({ item }: { item: Extract<Item, { kind: 'user' }> }) {
  const t = useT(); const f = useFormat(); const lang = useLang()
  const text = loc(item.text, lang)
  return (
    <div className={css.user}>
      {item.atts && item.atts.length > 0 && <div className={css.atts}>{item.atts.map((a) => <Attachment key={a.id} a={a} />)}</div>}
      <div className={css.userBlock}>{text}</div>
      <div className={css.userMeta}><time dateTime={new Date(item.at).toISOString()} title={f.date(item.at, 'datetime')}>{f.date(item.at, 'time')}</time>
        <Tooltip label={t('conv.copy')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.copy')} icon={<IconCopy size={14} />} onClick={() => { void navigator.clipboard?.writeText(text).catch(() => undefined); toast({ title: t('conv.copied'), tone: 'success' }) }} /></Tooltip></div>
    </div>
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

export function ChatView({ items, live, runStart, agent, handlers, onNearBottom }: { items: Item[]; live: boolean; runStart: number; agent: string; handlers: ChatHandlers; onNearBottom?: (near: boolean) => void }) {
  const t = useT(); const f = useFormat(); const lang = useLang()
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const last = items[items.length - 1]
  const sig = items.length + ':' + (last?.kind === 'assistant' ? loc(last.text, lang).length : last?.kind === 'tools' ? last.tools.map((x) => x.status + (x.output?.length ?? 0)).join() : '')
  useLayoutEffect(() => { const el = ref.current; if (el && pinned.current) el.scrollTop = el.scrollHeight }, [sig])
  const onScroll = (): void => { const el = ref.current; if (!el) return; const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80; pinned.current = near; setAway(!near); onNearBottom?.(near) }
  const jump = (): void => { const el = ref.current; if (el) { el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) } }
  let prevDay = ''
  let agentShown = false
  const nodes = items.map((it) => {
    const day = f.date(it.kind === 'reasoning' ? 0 : ('at' in it ? it.at : 0), 'long')
    const showDay = it.kind !== 'reasoning' && 'at' in it && day !== prevDay
    if (showDay) prevDay = day
    if (it.kind === 'user') agentShown = false
    const needHead = it.kind !== 'user' && !agentShown
    if (it.kind !== 'user') agentShown = true
    const head = needHead ? <div className={css.turnHead}><Avatar kind="agent" name={agent} size={20} /><strong>{agent}</strong>{'at' in it && <time dateTime={new Date(it.at).toISOString()}>{f.date(it.at, 'time')}</time>}</div> : null
    let body: JSX.Element | null = null
    switch (it.kind) {
      case 'user': body = <UserMessage item={it} />; break
      case 'reasoning': body = <ReasoningRow text={loc(it.text, lang)} secs={it.secs} live={!!it.live} />; break
      case 'tools': body = <ToolCallTree tools={it.tools} live={live && it === last} onOpenFile={handlers.onOpenFile} onOpenDiff={(p) => { handlers.onOpenReview(p) }} onRetry={handlers.onRetryTool} />; break
      case 'assistant': body = <AssistantMessage item={it} onFork={handlers.onFork} />; break
      case 'approval': body = <ApprovalLine req={it.req} agent={agent} />; break
      case 'question': body = it.q.state === 'pending' ? <div className={css.notice} role="status">{t('conv.question.waiting')}</div> : <QuestionReplyView q={it.q} />; break
      case 'plan': body = it.plan.state === 'pending' ? <div className={css.notice} role="status">{t('conv.plan.waiting')}</div> : <PlanCard plan={it.plan} onOpen={handlers.onOpenPlan} />; break
      case 'deliverables': body = <><ChangedFiles files={it.files} onReview={handlers.onOpenReview} onOpen={handlers.onOpenFile} />{it.presented.map((p) => <PresentedFileCard key={p.name} file={p} onOpen={() => { handlers.onOpenFile('docs/export-ordering.md') }} />)}</>; break
      case 'notice': body = <div className={css.notice} data-tone={it.tone} role="status">{loc(it.text, lang)}</div>; break
    }
    return <Fragment key={it.id}>{showDay && <div className={css.day}>{day}</div>}{head}{body}</Fragment>
  })
  const waiting = items.some((i) => (i.kind === 'approval' && i.req.state === 'pending') || (i.kind === 'question' && i.q.state === 'pending') || (i.kind === 'plan' && i.plan.state === 'pending'))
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
