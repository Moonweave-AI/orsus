/**
 * Expanded declarative rich layout primitives for Intelligent Markdown surfaces:
 * callout/admonition, timeline/steps/roadmap, interactive data-table/comparison-matrix,
 * responsive recursive grid/bento/columns, accessible accordion/details, structured diff,
 * keyboard-navigable carousel, and interactive follow-up action buttons.
 */

import { ArrowUpRight, CircleX, FileText, Info, Lightbulb, TriangleAlert } from 'lucide-react'
import { useCallback, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { diffLines } from 'diff'
import { scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import { Button } from '../Button.tsx'
import { writeClipboard } from '../clipboard.ts'
import { IconButton } from '../IconButton.tsx'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular } from '../icons/index.tsx'
import { chipRef, EntityChip } from '../EntitySurfaceContext.tsx'
import { figureValue } from './figure-value.ts'
import { useMarkdownDelegate, type MarkdownActionPromptHandler, type MarkdownUrlFilter } from './MarkdownDelegate.tsx'
import type { IntelligentUiLabels } from './locales.ts'
import css from './IntelligentWidgets.module.css'
import { asBoolean, asNumber, asString, asStringArray, isRecord, safeHttpUrl, type JsonRecord } from './widget-values.ts'

/** Maximum nesting depth permitted for recursive `grid` / `bento` / `columns` layouts. */
export const MAX_WIDGET_DEPTH = 4

/** Initial visible row count per `data-table` page before expanding. */
export const DATA_TABLE_PAGE_ROWS = 200

/** Hard ceiling on normalized `data-table` rows retained per payload. */
export const MAX_DATA_TABLE_ROWS = 5000

/** Initial visible line count per `diff` widget before expanding. */
export const DIFF_PAGE_ROWS = 200

/** Hard ceiling on parsed `diff` lines retained per payload. */
export const MAX_DIFF_LINES = 5000

/** Synchronous edit-graph ceiling for `diffLines` before falling back to full replacement. */
const MAX_DIFF_EDIT_LENGTH = 256

/**
 * Filter a sanitized widget HTTP(S) URL through the nearest {@link MarkdownUrlFilter}, when present.
 * @param href - validated HTTP(S) URL.
 * @param filterUrl - optional caller URL filter from `MarkdownDelegate`.
 * @returns accepted HTTP(S) URL, or undefined when refused.
 */
export function applyWidgetUrlFilter(href: string | undefined, filterUrl: MarkdownUrlFilter | undefined): string | undefined {
  if (href === undefined) return undefined
  if (filterUrl === undefined) return href
  const decision = filterUrl(href)
  if (decision === false || decision === undefined) return undefined
  if (decision === true) return href
  return safeHttpUrl(decision)
}

/**
 * Build a click handler that delegates unmodified primary clicks to `MarkdownDelegate.openExternalLink`.
 * @param href - validated destination URL.
 * @returns click handler, or undefined when native anchor behavior applies.
 */
export function useExternalClick(href: string | undefined): ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined {
  const { openExternalLink } = useMarkdownDelegate()
  return useMemo(() => {
    if (href === undefined || openExternalLink === undefined) return undefined
    return (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      openExternalLink(href)
    }
  }, [href, openExternalLink])
}

/** Small external-link arrow glyph shared across widget links and citation pills. */
export function ExternalArrow() {
  return <ArrowUpRight size={12} aria-hidden="true" />
}

/**
 * External HTTP(S) link respecting `MarkdownDelegate.filterUrl` and `MarkdownDelegate.openExternalLink`.
 * Renders inert readable text when the enclosing delegate refuses the URL.
 * @param props - destination URL, visible label, optional class name, and optional trailing arrow toggle.
 * @returns anchor or inert span.
 */
export function SafeExternalAnchor({
  href,
  label,
  className,
  showArrow = true,
}: {
  readonly href: string
  readonly label: string
  readonly className?: string | undefined
  readonly showArrow?: boolean | undefined
}) {
  const { filterUrl } = useMarkdownDelegate()
  const allowedHref = applyWidgetUrlFilter(href, filterUrl)
  const onClick = useExternalClick(allowedHref)
  if (allowedHref === undefined) {
    return <span className={className}>{label}</span>
  }
  return (
    <a href={allowedHref} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>
      {showArrow ? (
        <>
          <span>{label}</span>
          <ExternalArrow />
        </>
      ) : (
        label
      )}
    </a>
  )
}

/**
 * Untrusted remote HTTP(S) widget image gated by `MarkdownDelegate.holdRemoteImages`.
 * @param props - validated remote image URL, alt text, and optional image class name.
 * @returns held activation button or lazy image element.
 */
export function WidgetRemoteImage({
  src,
  alt,
  className,
}: {
  readonly src: string
  readonly alt: string
  readonly className?: string | undefined
}) {
  const { holdRemoteImages } = useMarkdownDelegate()
  const [approvedSrc, setApprovedSrc] = useState<string | undefined>(undefined)
  if (holdRemoteImages !== undefined && approvedSrc !== src) {
    let host = ''
    try {
      host = new URL(src).host
    } catch {
      return null
    }
    return (
      <button
        type="button"
        className={css.heldWidgetImage}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setApprovedSrc(src)
        }}
      >
        {holdRemoteImages(host, alt)}
      </button>
    )
  }
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  )
}

function WidgetRowsCapBar({
  hiddenCount,
  canShowMore,
  onShowMore,
  labels,
}: {
  readonly hiddenCount: number
  readonly canShowMore: boolean
  readonly onShowMore: () => void
  readonly labels: IntelligentUiLabels
}) {
  if (hiddenCount <= 0) return null
  return (
    <div className={css.rowsCapBar} data-rows-cap="true">
      <span className={css.rowsCapText}>{labels.hiddenRows(hiddenCount)}</span>
      {canShowMore && (
        <Button size="xs" variant="secondary" onClick={onShowMore}>
          {labels.showMoreRows}
        </Button>
      )}
    </div>
  )
}

function asRawString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function renderInlineChunk(chunk: string, keyPrefix: string): ReactNode[] {
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g
  const parts: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let keyIndex = 0
  while ((match = tokenRe.exec(chunk)) !== null) {
    if (match.index > lastIndex) parts.push(chunk.slice(lastIndex, match.index))
    const token = match[0]
    const key = `${keyPrefix}-${keyIndex}`
    keyIndex += 1
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={key} className={css.inlineCode}>{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>)
    } else {
      const linkMatch = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token)
      const href = safeHttpUrl(linkMatch?.[2])
      const linkText = linkMatch?.[1]
      if (href !== undefined && linkText !== undefined) {
        parts.push(
          <SafeExternalAnchor key={key} href={href} label={linkText} className={css.externalLink} showArrow={false} />,
        )
      } else {
        parts.push(token)
      }
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex < chunk.length) parts.push(chunk.slice(lastIndex))
  return parts
}

/**
 * Lightweight inline formatter for safe bold, italic, inline code, HTTP(S) links,
 * and entity references rendered as {@link EntityChip} pills inside widget copy.
 * @param source - inline Markdown or plain prose.
 * @returns formatted React nodes.
 */
export function renderInlineProse(source: string): ReactNode {
  if (source === '') return ''
  const entityMatches = scanEntityRefs(source, { includeShorthand: false })
  if (entityMatches.length === 0) {
    const plain = renderInlineChunk(source, 'inl')
    return plain.length === 1 ? plain[0] : plain
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < entityMatches.length; i += 1) {
    const match = entityMatches[i]
    if (match === undefined) continue
    if (match.start > cursor) {
      parts.push(...renderInlineChunk(source.slice(cursor, match.start), `inl-${i}`))
    }
    parts.push(
      <EntityChip
        key={`ent-${i}-${match.ref.kind}-${match.ref.id}`}
        {...chipRef(match.ref)}
        size="sm"
      />,
    )
    cursor = match.end
  }
  if (cursor < source.length) {
    parts.push(...renderInlineChunk(source.slice(cursor), 'inl-end'))
  }
  return parts.length === 1 ? parts[0] : parts
}

/** Follow-up buttons and caption that close a widget card. */
export function CardFooter({ spec, labels, onActionPrompt }: {
  readonly spec: { readonly actions: readonly ActionItemSpec[]; readonly caption?: string | undefined }
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  return (
    <>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </>
  )
}

/** Title row of a widget card, with an optional control at its end. */
export function CardHead({
  title, subtitle, right,
}: {
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly right?: ReactNode
}) {
  if (title === undefined && subtitle === undefined && right === undefined) return null
  return (
    <div className={css.cardHeader}>
      <div className={css.cardTitleGroup}>
        {title !== undefined && <h4 className={css.cardTitle}>{title}</h4>}
        {subtitle !== undefined && <p className={css.cardSubtitle}>{subtitle}</p>}
      </div>
      {right}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*  Interactive Follow-Up Action Buttons (standalone block & card footer)     */
/* -------------------------------------------------------------------------- */

/** One declarative follow-up prompt action button. */
export interface ActionItemSpec {
  /** Stable identifier for the action button. */
  readonly id: string
  /** Visible button label. */
  readonly label: string
  /** Prompt text delivered to `onActionPrompt` or copied to clipboard. */
  readonly prompt: string
  /** Optional short helper description shown beneath the label in stacked mode. */
  readonly description?: string | undefined
  /** Visual emphasis variant. */
  readonly variant: 'primary' | 'secondary' | 'ghost'
}

/** Standalone `actions` / `action` widget specification. */
export interface ActionsSpec {
  /** Discriminant tag. */
  readonly kind: 'actions'
  /** Optional card title. */
  readonly title?: string | undefined
  /** Optional card subtitle. */
  readonly subtitle?: string | undefined
  /** Optional card footer caption. */
  readonly caption?: string | undefined
  /** Horizontal pill row or vertical stacked button list. */
  readonly layout: 'row' | 'stack'
  /** Ordered follow-up actions. */
  readonly items: readonly ActionItemSpec[]
}

/**
 * Parse an optional `actions` array attached to any widget specification.
 * @param value - Raw JSON field value.
 * @returns Normalized non-empty action list, or an empty list when omitted/invalid.
 */
export function parseActionItems(value: unknown): readonly ActionItemSpec[] {
  if (!Array.isArray(value)) return []
  const out: ActionItemSpec[] = []
  for (let i = 0; i < value.length; i += 1) {
    const entry: unknown = value[i]
    if (typeof entry === 'string' && entry.trim() !== '') {
      const trimmed = entry.trim()
      out.push({ id: `act-${i}`, label: trimmed, prompt: trimmed, variant: 'secondary' })
      continue
    }
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['title']) ?? asString(entry['text'])
    const prompt = asString(entry['prompt']) ?? asString(entry['message']) ?? asString(entry['query']) ?? label
    if (label === undefined || prompt === undefined) continue
    const rawVariant = asString(entry['variant'])?.toLowerCase()
    const variant = rawVariant === 'primary' || rawVariant === 'ghost' ? rawVariant : 'secondary'
    out.push({
      id: asString(entry['id']) ?? `act-${i}`,
      label,
      prompt,
      description: asString(entry['description']),
      variant,
    })
  }
  return out
}

/**
 * Parse a standalone `actions` / `action` widget JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link ActionsSpec}, or undefined when no valid action exists.
 */
export function parseActionsWidget(raw: JsonRecord): ActionsSpec | undefined {
  let items = parseActionItems(raw['items'] ?? raw['actions'] ?? raw['buttons'])
  if (items.length === 0) {
    const label = asString(raw['label']) ?? asString(raw['title'])
    const prompt = asString(raw['prompt']) ?? asString(raw['message']) ?? label
    if (label !== undefined && prompt !== undefined) {
      const rawVariant = asString(raw['variant'])?.toLowerCase()
      items = [{
        id: asString(raw['id']) ?? 'act-0',
        label,
        prompt,
        description: asString(raw['description']),
        variant: rawVariant === 'primary' || rawVariant === 'ghost' ? rawVariant : 'secondary',
      }]
    }
  }
  if (items.length === 0) return undefined
  const layout = asString(raw['layout'])?.toLowerCase() === 'stack' ? 'stack' : 'row'
  return {
    kind: 'actions',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    layout,
    items,
  }
}

/**
 * Render an interactive row or stack of follow-up action buttons.
 * Invokes `onActionPrompt` (prop or MarkdownDelegate) when supplied, falling back
 * to copying the prompt text with inline visual confirmation when absent.
 * @param props - Action list, layout mode, labels, and optional prompt callback.
 * @returns Action bar element, or null when empty.
 */
export function ActionButtonsBar({
  actions,
  labels,
  onActionPrompt,
  layout = 'row',
  footer = false,
}: {
  readonly actions: readonly ActionItemSpec[]
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
  readonly layout?: 'row' | 'stack' | undefined
  readonly footer?: boolean | undefined
}) {
  const delegate = useMarkdownDelegate()
  const resolvedHandler = onActionPrompt ?? delegate.onActionPrompt
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)

  const handleTrigger = useCallback((item: ActionItemSpec) => {
    if (resolvedHandler !== undefined) {
      resolvedHandler(item.prompt, { label: item.label, id: item.id })
      return
    }
    void writeClipboard(item.prompt).then((ok) => {
      if (!ok) return
      setCopiedId(item.id)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => { setCopiedId(null) }, 1400)
    })
  }, [resolvedHandler])

  if (actions.length === 0) return null

  return (
    <div
      className={footer ? css.actionsFooter : css.actionsBar}
      data-actions-layout={layout}
      data-intelligent-actions="true"
    >
      {actions.map((item) => {
        const isCopied = copiedId === item.id
        return (
          <Button
            key={item.id}
            size="sm"
            variant={item.variant}
            className={css.actionBtn}
            data-variant={item.variant}
            data-action-prompt={item.prompt}
            onClick={() => { handleTrigger(item) }}
          >
            <span className={css.actionBtnMain}>
              <span>{isCopied ? labels.actionCopied : item.label}</span>
              <span className={css.actionArrow} aria-hidden="true">{isCopied ? '✓' : '↗'}</span>
            </span>
            {layout === 'stack' && item.description !== undefined && (
              <span className={css.actionBtnDesc}>{item.description}</span>
            )}
          </Button>
        )
      })}
    </div>
  )
}

/**
 * Render a standalone `actions` / `action` follow-up prompt card.
 * @param props - Parsed actions spec, localized labels, and optional callback.
 * @returns Follow-up action card.
 */
export function ActionsWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: ActionsSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  return (
    <section className={css.card} data-intelligent-widget="actions">
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <ActionButtonsBar actions={spec.items} labels={labels} onActionPrompt={onActionPrompt} layout={spec.layout} />
      </div>
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: callout / admonition                                              */
/* -------------------------------------------------------------------------- */

/** Semantic visual tone for a callout / admonition block. */
export type CalloutVariant = 'info' | 'tip' | 'warning' | 'danger' | 'note'

/** Declarative `callout` / `admonition` widget specification. */
export interface CalloutSpec {
  /** Discriminant tag. */
  readonly kind: 'callout'
  /** Semantic callout variant. */
  readonly variant: CalloutVariant
  /** Optional explicit title; falls back to localized variant title. */
  readonly title?: string | undefined
  /** Body paragraphs. */
  readonly paragraphs: readonly string[]
  /** Optional bullet list lines. */
  readonly bullets: readonly string[]
  /** Optional footer follow-up actions. */
  readonly actions: readonly ActionItemSpec[]
}

function normalizeCalloutVariant(raw: unknown): CalloutVariant {
  switch (asString(raw)?.toLowerCase()) {
    case 'tip':
    case 'success':
    case 'hint':
      return 'tip'
    case 'warning':
    case 'warn':
    case 'caution':
      return 'warning'
    case 'danger':
    case 'error':
    case 'critical':
    case 'alert':
      return 'danger'
    case 'note':
    case 'neutral':
    case 'memo':
      return 'note'
    default:
      return 'info'
  }
}

function extractParagraphs(raw: JsonRecord): string[] {
  const field = raw['body'] ?? raw['content'] ?? raw['text'] ?? raw['message'] ?? raw['description']
  if (typeof field === 'string') {
    return field.split(/\r?\n\s*\r?\n/).map(p => p.trim()).filter(Boolean)
  }
  if (Array.isArray(field)) {
    const out: string[] = []
    for (const item of field) {
      if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
    }
    return out
  }
  return []
}

/**
 * Parse a `callout` / `admonition` JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link CalloutSpec}, or undefined when empty.
 */
export function parseCallout(raw: JsonRecord): CalloutSpec | undefined {
  const title = asString(raw['title']) ?? asString(raw['heading'])
  const paragraphs = extractParagraphs(raw)
  const bullets = asStringArray(raw['bullets']) ?? asStringArray(raw['items']) ?? []
  const actions = parseActionItems(raw['actions'])
  if (title === undefined && paragraphs.length === 0 && bullets.length === 0) return undefined
  return {
    kind: 'callout',
    variant: normalizeCalloutVariant(raw['variant'] ?? raw['tone'] ?? raw['level'] ?? raw['severity']),
    title,
    paragraphs,
    bullets,
    actions,
  }
}

function CalloutIcon({ variant }: { readonly variant: CalloutVariant }) {
  const Glyph = variant === 'tip' ? Lightbulb : variant === 'warning' ? TriangleAlert : variant === 'danger' ? CircleX
    : variant === 'note' ? FileText : Info
  return <Glyph size={16} className={css.calloutIcon} aria-hidden="true" />
}

function calloutDefaultTitle(variant: CalloutVariant, labels: IntelligentUiLabels): string {
  switch (variant) {
    case 'tip': return labels.calloutTip
    case 'warning': return labels.calloutWarning
    case 'danger': return labels.calloutDanger
    case 'note': return labels.calloutNote
    default: return labels.calloutInfo
  }
}

/**
 * Render a semantic callout / admonition block with accent stripe, icon, and inline formatting.
 * @param props - Parsed callout spec, localized labels, and optional action callback.
 * @returns Callout section element.
 */
export function CalloutWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: CalloutSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const heading = spec.title ?? calloutDefaultTitle(spec.variant, labels)
  return (
    <aside
      className={css.callout}
      data-intelligent-widget="callout"
      data-callout-variant={spec.variant}
      role="note"
    >
      <div className={css.calloutHeader}>
        <CalloutIcon variant={spec.variant} />
        <span className={css.calloutTitle}>{heading}</span>
      </div>
      <div className={css.calloutBody}>
        {spec.paragraphs.map((para, idx) => (
          <p key={idx} className={css.calloutParagraph}>{renderInlineProse(para)}</p>
        ))}
        {spec.bullets.length > 0 && (
          <ul className={css.entityBullets}>
            {spec.bullets.map((line, idx) => <li key={idx}>{renderInlineProse(line)}</li>)}
          </ul>
        )}
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
    </aside>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: timeline / steps / roadmap                                        */
/* -------------------------------------------------------------------------- */

/** Milestone lifecycle status inside a timeline widget. */
export type TimelineStatus = 'done' | 'active' | 'pending' | 'blocked'

/** One milestone or step item in a timeline / roadmap. */
export interface TimelineItemSpec {
  /** Stable item identifier. */
  readonly id: string
  /** Step title. */
  readonly title: string
  /** Lifecycle status. */
  readonly status: TimelineStatus
  /** Optional timestamp or date range label. */
  readonly date?: string | undefined
  /** Optional description text. */
  readonly description?: string | undefined
  /** Optional custom status badge override. */
  readonly badge?: string | undefined
  /** Optional detail bullets. */
  readonly bullets: readonly string[]
}

/** Declarative `timeline` / `steps` / `roadmap` widget specification. */
export interface TimelineSpec {
  /** Discriminant tag. */
  readonly kind: 'timeline'
  /** Optional title. */
  readonly title?: string | undefined
  /** Optional subtitle. */
  readonly subtitle?: string | undefined
  /** Optional footer caption. */
  readonly caption?: string | undefined
  /** Track direction. */
  readonly orientation: 'vertical' | 'horizontal'
  /** Ordered milestone items. */
  readonly items: readonly TimelineItemSpec[]
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

function normalizeTimelineStatus(raw: unknown): TimelineStatus {
  switch (asString(raw)?.toLowerCase()) {
    case 'done':
    case 'complete':
    case 'completed':
    case 'shipped':
    case 'finished':
      return 'done'
    case 'active':
    case 'in-progress':
    case 'in_progress':
    case 'progress':
    case 'current':
    case 'running':
      return 'active'
    case 'blocked':
    case 'failed':
    case 'error':
    case 'delayed':
    case 'at-risk':
      return 'blocked'
    default:
      return 'pending'
  }
}

/**
 * Parse a `timeline` / `steps` / `roadmap` JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link TimelineSpec}, or undefined when no items exist.
 */
export function parseTimeline(raw: JsonRecord): TimelineSpec | undefined {
  const rawItems = Array.isArray(raw['items'])
    ? raw['items']
    : Array.isArray(raw['steps'])
      ? raw['steps']
      : Array.isArray(raw['milestones'])
        ? raw['milestones']
        : Array.isArray(raw['events'])
          ? raw['events']
          : undefined
  if (rawItems === undefined || rawItems.length === 0) return undefined
  const items: TimelineItemSpec[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry: unknown = rawItems[i]
    if (typeof entry === 'string' && entry.trim() !== '') {
      items.push({ id: `step-${i}`, title: entry.trim(), status: 'pending', bullets: [] })
      continue
    }
    if (!isRecord(entry)) continue
    const title = asString(entry['title']) ?? asString(entry['label']) ?? asString(entry['name'])
    if (title === undefined) continue
    items.push({
      id: asString(entry['id']) ?? `step-${i}`,
      title,
      status: normalizeTimelineStatus(entry['status'] ?? entry['state']),
      date: asString(entry['date']) ?? asString(entry['timestamp']) ?? asString(entry['time']) ?? asString(entry['eta']),
      description: asString(entry['description']) ?? asString(entry['summary']) ?? asString(entry['detail']),
      badge: asString(entry['badge']),
      bullets: asStringArray(entry['bullets']) ?? asStringArray(entry['deliverables']) ?? [],
    })
  }
  if (items.length === 0) return undefined
  const orientationRaw = (asString(raw['orientation']) ?? asString(raw['direction']) ?? asString(raw['layout']))?.toLowerCase()
  const orientation = orientationRaw === 'horizontal' ? 'horizontal' : 'vertical'
  return {
    kind: 'timeline',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    orientation,
    items,
    actions: parseActionItems(raw['actions']),
  }
}

function timelineStatusLabel(status: TimelineStatus, labels: IntelligentUiLabels): string {
  switch (status) {
    case 'done': return labels.statusDone
    case 'active': return labels.statusActive
    case 'blocked': return labels.statusBlocked
    default: return labels.statusPending
  }
}

/**
 * Render a vertical or horizontal milestone timeline with status badges and timestamps.
 * @param props - Parsed timeline spec, localized labels, and optional action callback.
 * @returns Timeline card section.
 */
export function TimelineWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: TimelineSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  return (
    <section className={css.card} data-intelligent-widget="timeline" data-orientation={spec.orientation}>
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <ol className={css.timelineList} data-orientation={spec.orientation}>
          {spec.items.map((item, idx) => (
            <li key={item.id} className={css.timelineItem} data-status={item.status}>
              <div className={css.timelineRail} aria-hidden="true">
                <span className={css.timelineMarker} data-status={item.status}>
                  {item.status === 'done' ? '✓' : item.status === 'blocked' ? '!' : String(idx + 1)}
                </span>
                {idx < spec.items.length - 1 && <span className={css.timelineConnector} data-status={item.status} />}
              </div>
              <div className={css.timelineContent}>
                <div className={css.timelineTop}>
                  <span className={css.timelineTitle}>{item.title}</span>
                  <div className={css.timelineMeta}>
                    {item.date !== undefined && <span className={css.timelineDate}>{item.date}</span>}
                    <span className={css.statusBadge} data-status={item.status}>
                      {item.badge ?? timelineStatusLabel(item.status, labels)}
                    </span>
                  </div>
                </div>
                {item.description !== undefined && (
                  <p className={css.timelineDesc}>{renderInlineProse(item.description)}</p>
                )}
                {item.bullets.length > 0 && (
                  <ul className={css.entityBullets}>
                    {item.bullets.map((b, bIdx) => <li key={bIdx}>{renderInlineProse(b)}</li>)}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: data-table / comparison-matrix                                    */
/* -------------------------------------------------------------------------- */

/** Column schema for {@link DataTableSpec}. */
export interface DataTableColumnSpec {
  /** Field lookup key in object rows. */
  readonly key: string
  /** Visible column header label. */
  readonly label: string
  /** Cell horizontal alignment. */
  readonly align: 'left' | 'center' | 'right'
  /** Whether clicking the column header cycles sort order. */
  readonly sortable: boolean
  /** Optional cell format hint. */
  readonly format?: 'text' | 'number' | 'currency' | 'percent' | 'badge' | undefined
  /** Highlight this column as recommended/primary. */
  readonly highlight: boolean
}

/** Normalized cell value inside a data-table row. */
export interface DataTableCellSpec {
  /** Plain text / formatted display text. */
  readonly text: string
  /** Optional numeric value used for accurate numeric sorting. */
  readonly sortValue: number | string
  /** Optional inline badge label. */
  readonly badge?: string | undefined
  /** Optional semantic tone for badge/cell styling. */
  readonly tone?: 'accent' | 'success' | 'warn' | 'danger' | 'neutral' | undefined
}

/** One normalized row of a {@link DataTableSpec}. */
export interface DataTableRowSpec {
  /** Stable row key. */
  readonly id: string
  /** Highlight the entire row. */
  readonly highlight: boolean
  /** Ordered cell entries matching `columns`. */
  readonly cells: readonly DataTableCellSpec[]
}

/** Declarative `data-table` / `comparison-matrix` widget specification. */
export interface DataTableSpec {
  /** Discriminant tag. */
  readonly kind: 'data-table'
  /** Optional card title. */
  readonly title?: string | undefined
  /** Optional card subtitle. */
  readonly subtitle?: string | undefined
  /** Optional footer caption. */
  readonly caption?: string | undefined
  /** Show the live search/filter bar. */
  readonly searchable: boolean
  /** Table columns. */
  readonly columns: readonly DataTableColumnSpec[]
  /** Table rows. */
  readonly rows: readonly DataTableRowSpec[]
  /** Count of additional input rows omitted past {@link MAX_DATA_TABLE_ROWS}. */
  readonly omittedRows?: number | undefined
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

function normalizeCellTone(raw: unknown): DataTableCellSpec['tone'] {
  switch (asString(raw)?.toLowerCase()) {
    case 'accent':
    case 'primary':
    case 'highlight':
      return 'accent'
    case 'success':
    case 'good':
    case 'green':
      return 'success'
    case 'warn':
    case 'warning':
    case 'amber':
      return 'warn'
    case 'danger':
    case 'bad':
    case 'red':
      return 'danger'
    case 'neutral':
      return 'neutral'
    default:
      return undefined
  }
}

function normalizeTableCell(rawCell: unknown, col: DataTableColumnSpec): DataTableCellSpec {
  if (rawCell === null || rawCell === undefined) {
    return { text: '—', sortValue: '' }
  }
  if (typeof rawCell === 'number') {
    const formatted = col.format === 'percent' ? `${rawCell}%` : String(rawCell)
    return { text: formatted, sortValue: rawCell }
  }
  if (typeof rawCell === 'boolean') {
    return { text: rawCell ? '✓' : '—', sortValue: rawCell ? 1 : 0, tone: rawCell ? 'success' : 'neutral' }
  }
  if (typeof rawCell === 'string') {
    const num = figureValue(rawCell)
    return {
      text: rawCell,
      sortValue: num ?? rawCell.toLowerCase(),
      ...(col.format === 'badge' ? { badge: rawCell, tone: 'neutral' } : {}),
    }
  }
  if (isRecord(rawCell)) {
    const rawVal = rawCell['display'] ?? rawCell['text'] ?? rawCell['label'] ?? rawCell['value']
    const text = typeof rawVal === 'number'
      ? String(rawVal)
      : typeof rawVal === 'string'
        ? rawVal
        : ''
    const explicitNum = asNumber(rawCell['value'])
    const sortValue = explicitNum ?? figureValue(text) ?? text.toLowerCase()
    return {
      text,
      sortValue,
      badge: asString(rawCell['badge']),
      tone: normalizeCellTone(rawCell['tone'] ?? rawCell['status']),
    }
  }
  return { text: '', sortValue: '' }
}

/**
 * Parse a `data-table` / `comparison-matrix` JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link DataTableSpec}, or undefined when columns or rows are missing.
 */
export function parseDataTable(raw: JsonRecord): DataTableSpec | undefined {
  const rawCols = Array.isArray(raw['columns']) ? raw['columns'] : Array.isArray(raw['headers']) ? raw['headers'] : undefined
  const rawRows = Array.isArray(raw['rows'])
    ? raw['rows']
    : Array.isArray(raw['items'])
      ? raw['items']
      : Array.isArray(raw['data'])
        ? raw['data']
        : undefined
  if (rawCols === undefined || rawCols.length === 0 || rawRows === undefined) return undefined

  const tableSortable = asBoolean(raw['sortable']) ?? true
  const columns: DataTableColumnSpec[] = []
  for (let i = 0; i < rawCols.length; i += 1) {
    const entry: unknown = rawCols[i]
    if (typeof entry === 'string' && entry.trim() !== '') {
      const label = entry.trim()
      columns.push({ key: label, label, align: 'left', sortable: tableSortable, highlight: false })
    } else if (isRecord(entry)) {
      const label = asString(entry['label']) ?? asString(entry['title']) ?? asString(entry['key'])
      const key = asString(entry['key']) ?? asString(entry['id']) ?? label
      if (label === undefined || key === undefined) continue
      const alignRaw = asString(entry['align'])?.toLowerCase()
      const align = alignRaw === 'center' || alignRaw === 'right' ? alignRaw : 'left'
      const formatRaw = asString(entry['format'])?.toLowerCase()
      const format = formatRaw === 'number' || formatRaw === 'currency' || formatRaw === 'percent' || formatRaw === 'badge'
        ? formatRaw
        : undefined
      columns.push({
        key,
        label,
        align: format === 'number' || format === 'currency' || format === 'percent' ? (alignRaw === undefined ? 'right' : align) : align,
        sortable: asBoolean(entry['sortable']) ?? tableSortable,
        format,
        highlight: asBoolean(entry['highlight']) ?? asBoolean(entry['recommended']) ?? false,
      })
    }
  }
  if (columns.length === 0) return undefined

  const rows: DataTableRowSpec[] = []
  let omittedRows = 0
  for (let r = 0; r < rawRows.length; r += 1) {
    if (rows.length >= MAX_DATA_TABLE_ROWS) {
      omittedRows = rawRows.length - r
      break
    }
    const entry: unknown = rawRows[r]
    if (Array.isArray(entry)) {
      rows.push({
        id: `row-${r}`,
        highlight: false,
        cells: columns.map((col, cIdx) => normalizeTableCell(entry[cIdx], col)),
      })
    } else if (isRecord(entry)) {
      const cellsRecord = isRecord(entry['cells']) ? entry['cells'] : entry
      rows.push({
        id: asString(entry['id']) ?? `row-${r}`,
        highlight: asBoolean(entry['highlight']) ?? asBoolean(entry['recommended']) ?? asBoolean(entry['__highlight']) ?? false,
        cells: columns.map((col) => {
          const val = col.key in cellsRecord ? cellsRecord[col.key] : cellsRecord[col.label]
          return normalizeTableCell(val, col)
        }),
      })
    }
  }
  if (rows.length === 0) return undefined

  return {
    kind: 'data-table',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    searchable: asBoolean(raw['searchable']) ?? true,
    columns,
    rows,
    ...(omittedRows > 0 ? { omittedRows } : {}),
    actions: parseActionItems(raw['actions']),
  }
}

type SortState = { readonly colIndex: number; readonly dir: 'asc' | 'desc' } | null

/**
 * Render an interactive sortable, filterable data-table / comparison-matrix widget.
 * @param props - Parsed table spec, localized labels, and optional action callback.
 * @returns Data-table card section.
 */
export function DataTableWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: DataTableSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortState>(null)
  const [rowLimit, setRowLimit] = useState(DATA_TABLE_PAGE_ROWS)

  const toggleSort = useCallback((colIndex: number) => {
    setSort((current) => {
      if (current === null || current.colIndex !== colIndex) return { colIndex, dir: 'asc' }
      if (current.dir === 'asc') return { colIndex, dir: 'desc' }
      return null
    })
  }, [])

  const visibleRows = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    const filtered = trimmed === ''
      ? spec.rows
      : spec.rows.filter(row => row.cells.some(cell => (
        cell.text.toLowerCase().includes(trimmed)
        || (cell.badge !== undefined && cell.badge.toLowerCase().includes(trimmed))
      )))
    if (sort === null) return filtered
    const { colIndex, dir } = sort
    const mult = dir === 'asc' ? 1 : -1
    return [...filtered].sort((left, right) => {
      const a = left.cells[colIndex]?.sortValue ?? ''
      const b = right.cells[colIndex]?.sortValue ?? ''
      if (typeof a === 'number' && typeof b === 'number') return (a - b) * mult
      return String(a).localeCompare(String(b), undefined, { numeric: true }) * mult
    })
  }, [spec.rows, query, sort])

  const shownRows = useMemo(() => visibleRows.slice(0, rowLimit), [visibleRows, rowLimit])
  const remainingRows = Math.max(0, visibleRows.length - shownRows.length)
  const omittedRows = query.trim() === '' ? (spec.omittedRows ?? 0) : 0
  const hiddenCount = remainingRows + omittedRows

  return (
    <section className={css.card} data-intelligent-widget="data-table">
      <CardHead
        title={spec.title}
        subtitle={spec.subtitle}
        right={spec.searchable ? (
          <div className={css.tableSearchWrap}>
            <input
              type="search"
              className={css.tableSearchInput}
              value={query}
              placeholder={labels.searchPlaceholder}
              aria-label={labels.searchPlaceholder}
              onChange={(event) => {
                setQuery(event.target.value)
                setRowLimit(DATA_TABLE_PAGE_ROWS)
              }}
            />
            {query !== '' && (
              <span className={css.tableSearchClear}>
                <IconButton
                  icon={IconCloseOutlineRegular}
                  size="xs"
                  label={labels.clearFilter}
                  onClick={() => {
                    setQuery('')
                    setRowLimit(DATA_TABLE_PAGE_ROWS)
                  }}
                />
              </span>
            )}
          </div>
        ) : undefined}
      />
      <div className={css.dataTableScroll} tabIndex={0}>
        <table className={css.dataTable}>
          <thead>
            <tr>
              {spec.columns.map((col, idx) => {
                const isSorted = sort !== null && sort.colIndex === idx
                const ariaSort = isSorted
                  ? (sort.dir === 'asc' ? 'ascending' : 'descending')
                  : 'none'
                const sortIndicator = !isSorted ? '⇅' : sort.dir === 'asc' ? '▲' : '▼'
                const sortAria = isSorted
                  ? (sort.dir === 'asc' ? labels.sortAscending : labels.sortDescending)
                  : labels.sortUnsorted
                return (
                  <th
                    key={`${col.key}-${idx}`}
                    scope="col"
                    className={css.dataTableTh}
                    data-align={col.align}
                    data-highlight={col.highlight || undefined}
                    aria-sort={col.sortable ? ariaSort : undefined}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        className={css.sortBtn}
                        data-align={col.align}
                        aria-label={`${col.label} — ${sortAria}`}
                        onClick={() => { toggleSort(idx) }}
                      >
                        <span>{col.label}</span>
                        <span className={css.sortGlyph} data-active={isSorted || undefined} aria-hidden="true">
                          {sortIndicator}
                        </span>
                      </button>
                    ) : (
                      col.label
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {shownRows.length === 0 ? (
              <tr>
                <td colSpan={spec.columns.length} className={css.dataTableEmpty}>
                  {labels.noMatchingRows}
                </td>
              </tr>
            ) : (
              shownRows.map(row => (
                <tr key={row.id} className={css.dataTableTr} data-highlight={row.highlight || undefined}>
                  {row.cells.map((cell, cIdx) => {
                    const col = spec.columns[cIdx]
                    return (
                      <td
                        key={cIdx}
                        className={css.dataTableTd}
                        data-align={col?.align ?? 'left'}
                        data-highlight={col?.highlight || undefined}
                      >
                        <span className={css.dataCellInner}>
                          {cell.badge !== undefined && cell.badge === cell.text ? (
                            <span className={css.cellBadge} data-tone={cell.tone ?? 'neutral'}>{cell.badge}</span>
                          ) : (
                            <>
                              <span>{renderInlineProse(cell.text)}</span>
                              {cell.badge !== undefined && (
                                <span className={css.cellBadge} data-tone={cell.tone ?? 'neutral'}>{cell.badge}</span>
                              )}
                            </>
                          )}
                        </span>
                      </td>
                    )
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <WidgetRowsCapBar
        hiddenCount={hiddenCount}
        canShowMore={remainingRows > 0}
        onShowMore={() => { setRowLimit(n => n + DATA_TABLE_PAGE_ROWS) }}
        labels={labels}
      />
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: accordion / details                                               */
/* -------------------------------------------------------------------------- */

/** One collapsible section inside an accordion / details widget. */
export interface AccordionItemSpec {
  /** Stable section id. */
  readonly id: string
  /** Header summary text. */
  readonly title: string
  /** Optional subtitle shown beside or beneath the heading. */
  readonly subtitle?: string | undefined
  /** Optional badge pill on the header. */
  readonly badge?: string | undefined
  /** Body paragraphs. */
  readonly paragraphs: readonly string[]
  /** Optional bullet lines. */
  readonly bullets: readonly string[]
  /** Whether the section starts expanded. */
  readonly defaultOpen: boolean
}

/** Declarative `accordion` / `details` widget specification. */
export interface AccordionSpec {
  /** Discriminant tag. */
  readonly kind: 'accordion'
  /** Optional outer card title. */
  readonly title?: string | undefined
  /** Optional outer card subtitle. */
  readonly subtitle?: string | undefined
  /** Optional outer caption. */
  readonly caption?: string | undefined
  /** Allow multiple sections open simultaneously (default true). */
  readonly allowMultiple: boolean
  /** Ordered expandable sections. */
  readonly items: readonly AccordionItemSpec[]
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

/**
 * Parse an `accordion` / `details` JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link AccordionSpec}, or undefined when no sections exist.
 */
export function parseAccordion(raw: JsonRecord): AccordionSpec | undefined {
  const rawItems = Array.isArray(raw['items'])
    ? raw['items']
    : Array.isArray(raw['sections'])
      ? raw['sections']
      : undefined
  const items: AccordionItemSpec[] = []
  if (rawItems !== undefined) {
    for (let i = 0; i < rawItems.length; i += 1) {
      const entry: unknown = rawItems[i]
      if (!isRecord(entry)) continue
      const title = asString(entry['title']) ?? asString(entry['summary']) ?? asString(entry['heading']) ?? asString(entry['label'])
      if (title === undefined) continue
      items.push({
        id: asString(entry['id']) ?? `acc-${i}`,
        title,
        subtitle: asString(entry['subtitle']),
        badge: asString(entry['badge']),
        paragraphs: extractParagraphs(entry),
        bullets: asStringArray(entry['bullets']) ?? [],
        defaultOpen: asBoolean(entry['defaultOpen']) ?? asBoolean(entry['open']) ?? false,
      })
    }
  } else {
    const singleTitle = asString(raw['summary']) ?? asString(raw['title']) ?? asString(raw['heading'])
    const paragraphs = extractParagraphs(raw)
    const bullets = asStringArray(raw['bullets']) ?? []
    if (singleTitle !== undefined && (paragraphs.length > 0 || bullets.length > 0)) {
      items.push({
        id: asString(raw['id']) ?? 'acc-0',
        title: singleTitle,
        subtitle: asString(raw['subtitle']),
        badge: asString(raw['badge']),
        paragraphs,
        bullets,
        defaultOpen: asBoolean(raw['defaultOpen']) ?? asBoolean(raw['open']) ?? false,
      })
    }
  }
  if (items.length === 0) return undefined
  const singleMode = rawItems === undefined
  return {
    kind: 'accordion',
    title: singleMode ? undefined : asString(raw['title']),
    subtitle: singleMode ? undefined : asString(raw['subtitle']),
    caption: asString(raw['caption']),
    allowMultiple: asBoolean(raw['allowMultiple']) ?? true,
    items,
    actions: parseActionItems(raw['actions']),
  }
}

/**
 * Render an accessible expandable/collapsible accordion with keyboard roving focus.
 * @param props - Parsed accordion spec, localized labels, and optional action callback.
 * @returns Accordion card section.
 */
export function AccordionWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: AccordionSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const baseId = useId()
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => {
    const initial = new Set<string>()
    for (const item of spec.items) {
      if (item.defaultOpen) {
        initial.add(item.id)
        if (!spec.allowMultiple) break
      }
    }
    return initial
  })

  const toggle = useCallback((id: string) => {
    setOpenIds((current) => {
      const next = new Set(spec.allowMultiple ? current : [])
      if (current.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }, [spec.allowMultiple])

  const onHeaderKeyDown = useCallback((index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    const count = spec.items.length
    if (count <= 1) return
    let targetIndex: number | undefined
    if (event.key === 'ArrowDown') targetIndex = (index + 1) % count
    else if (event.key === 'ArrowUp') targetIndex = (index - 1 + count) % count
    else if (event.key === 'Home') targetIndex = 0
    else if (event.key === 'End') targetIndex = count - 1
    if (targetIndex !== undefined) {
      event.preventDefault()
      btnRefs.current[targetIndex]?.focus()
    }
  }, [spec.items.length])

  return (
    <section className={css.card} data-intelligent-widget="accordion">
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.accordionList}>
        {spec.items.map((item, idx) => {
          const isOpen = openIds.has(item.id)
          const triggerId = `${baseId}-trigger-${idx}`
          const panelId = `${baseId}-panel-${idx}`
          return (
            <div key={item.id} className={css.accordionItem} data-open={isOpen || undefined}>
              <button
                ref={(el) => { btnRefs.current[idx] = el }}
                type="button"
                id={triggerId}
                className={css.accordionTrigger}
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => { toggle(item.id) }}
                onKeyDown={(event) => { onHeaderKeyDown(idx, event) }}
              >
                <span className={css.accordionChevron} data-open={isOpen || undefined} aria-hidden="true">▸</span>
                <span className={css.accordionTitleWrap}>
                  <span className={css.accordionTitle}>{item.title}</span>
                  {item.subtitle !== undefined && <span className={css.accordionSubtitle}>{item.subtitle}</span>}
                </span>
                {item.badge !== undefined && <span className={css.flowBadge}>{item.badge}</span>}
              </button>
              {isOpen && (
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={triggerId}
                  className={css.accordionPanel}
                >
                  {item.paragraphs.map((para, pIdx) => (
                    <p key={pIdx} className={css.calloutParagraph}>{renderInlineProse(para)}</p>
                  ))}
                  {item.bullets.length > 0 && (
                    <ul className={css.entityBullets}>
                      {item.bullets.map((line, bIdx) => <li key={bIdx}>{renderInlineProse(line)}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: diff (unified & split before/after comparison card)               */
/* -------------------------------------------------------------------------- */

/** One structured line entry inside a {@link DiffSpec}. */
export interface DiffLineSpec {
  /** Change classification. */
  readonly kind: 'add' | 'remove' | 'context'
  /** Line content. */
  readonly text: string
  /** Optional 1-based line number on the before side. */
  readonly oldLine?: number | undefined
  /** Optional 1-based line number on the after side. */
  readonly newLine?: number | undefined
}

/** Declarative `diff` widget specification. */
export interface DiffSpec {
  /** Discriminant tag. */
  readonly kind: 'diff'
  /** Optional card title. */
  readonly title?: string | undefined
  /** Optional card subtitle. */
  readonly subtitle?: string | undefined
  /** Optional file path or comparison label. */
  readonly path?: string | undefined
  /** Optional caption. */
  readonly caption?: string | undefined
  /** Initial view layout (`unified` or `split`). */
  readonly defaultView: 'unified' | 'split'
  /** Optional before column label override. */
  readonly beforeLabel?: string | undefined
  /** Optional after column label override. */
  readonly afterLabel?: string | undefined
  /** Computed or explicit diff lines. */
  readonly lines: readonly DiffLineSpec[]
  /** Count of additional diff lines omitted past {@link MAX_DIFF_LINES}. */
  readonly omittedLines?: number | undefined
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

function normalizeDiffText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const lines: string[] = []
    for (const item of value) {
      if (typeof item === 'string') lines.push(item)
    }
    return lines.join('\n')
  }
  return undefined
}

function splitDiffSourceLines(text: string): string[] {
  if (text === '') return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function computeDiffLines(before: string, after: string): { lines: DiffLineSpec[]; omittedLines: number } {
  const rawBefore = splitDiffSourceLines(before)
  const rawAfter = splitDiffSourceLines(after)
  const beforeLines = rawBefore.slice(0, MAX_DIFF_LINES)
  const afterLines = rawAfter.slice(0, MAX_DIFF_LINES)
  let omittedLines = Math.max(0, rawBefore.length - beforeLines.length) + Math.max(0, rawAfter.length - afterLines.length)

  const cappedBefore = beforeLines.length > 0 ? `${beforeLines.join('\n')}\n` : ''
  const cappedAfter = afterLines.length > 0 ? `${afterLines.join('\n')}\n` : ''
  const parts = diffLines(cappedBefore, cappedAfter, { maxEditLength: MAX_DIFF_EDIT_LENGTH })

  const out: DiffLineSpec[] = []
  const pushBounded = (line: DiffLineSpec): void => {
    if (out.length < MAX_DIFF_LINES) out.push(line)
    else omittedLines += 1
  }

  if (parts === undefined) {
    let oldNum = 1
    for (const text of beforeLines) {
      pushBounded({ kind: 'remove', text, oldLine: oldNum })
      oldNum += 1
    }
    let newNum = 1
    for (const text of afterLines) {
      pushBounded({ kind: 'add', text, newLine: newNum })
      newNum += 1
    }
    return { lines: out, omittedLines }
  }

  let oldNum = 1
  let newNum = 1
  for (const part of parts) {
    const rawLines = splitDiffSourceLines(part.value)
    for (const text of rawLines) {
      if (part.added) {
        pushBounded({ kind: 'add', text, newLine: newNum })
        newNum += 1
      } else if (part.removed) {
        pushBounded({ kind: 'remove', text, oldLine: oldNum })
        oldNum += 1
      } else {
        pushBounded({ kind: 'context', text, oldLine: oldNum, newLine: newNum })
        oldNum += 1
        newNum += 1
      }
    }
  }
  return { lines: out, omittedLines }
}

/**
 * Parse a `diff` widget JSON record supporting either `before`/`after` inputs or explicit `lines`.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link DiffSpec}, or undefined when no diff content exists.
 */
export function parseDiff(raw: JsonRecord): DiffSpec | undefined {
  let lines: DiffLineSpec[] = []
  let omittedLines = 0
  const before = normalizeDiffText(raw['before'] ?? raw['old'] ?? raw['original'])
  const after = normalizeDiffText(raw['after'] ?? raw['new'] ?? raw['updated'])
  if (before !== undefined && after !== undefined) {
    const computed = computeDiffLines(before, after)
    lines = computed.lines
    omittedLines = computed.omittedLines
  } else if (Array.isArray(raw['lines'])) {
    const rawLines = raw['lines']
    let oldNum = 1
    let newNum = 1
    for (let idx = 0; idx < rawLines.length; idx += 1) {
      if (lines.length >= MAX_DIFF_LINES) {
        omittedLines = rawLines.length - idx
        break
      }
      const entry: unknown = rawLines[idx]
      if (typeof entry === 'string') {
        if (entry.startsWith('+')) {
          lines.push({ kind: 'add', text: entry.slice(1), newLine: newNum })
          newNum += 1
        } else if (entry.startsWith('-')) {
          lines.push({ kind: 'remove', text: entry.slice(1), oldLine: oldNum })
          oldNum += 1
        } else {
          lines.push({ kind: 'context', text: entry.startsWith(' ') ? entry.slice(1) : entry, oldLine: oldNum, newLine: newNum })
          oldNum += 1
          newNum += 1
        }
        continue
      }
      if (!isRecord(entry)) continue
      const text = asRawString(entry['text']) ?? asRawString(entry['content']) ?? asRawString(entry['line'])
      if (text === undefined) continue
      const rawKind = (asString(entry['kind']) ?? asString(entry['type']))?.toLowerCase()
      if (rawKind === 'add' || rawKind === 'added' || rawKind === 'insert') {
        const lineNum = asNumber(entry['newLine']) ?? newNum
        lines.push({ kind: 'add', text, newLine: lineNum })
        newNum = lineNum + 1
      } else if (rawKind === 'remove' || rawKind === 'removed' || rawKind === 'delete') {
        const lineNum = asNumber(entry['oldLine']) ?? oldNum
        lines.push({ kind: 'remove', text, oldLine: lineNum })
        oldNum = lineNum + 1
      } else {
        const oLine = asNumber(entry['oldLine']) ?? oldNum
        const nLine = asNumber(entry['newLine']) ?? newNum
        lines.push({ kind: 'context', text, oldLine: oLine, newLine: nLine })
        oldNum = oLine + 1
        newNum = nLine + 1
      }
    }
  }
  if (lines.length === 0) return undefined
  const viewRaw = (asString(raw['view']) ?? asString(raw['mode']))?.toLowerCase()
  return {
    kind: 'diff',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    path: asString(raw['path']) ?? asString(raw['file']) ?? asString(raw['filename']) ?? asString(raw['label']),
    caption: asString(raw['caption']),
    defaultView: viewRaw === 'split' ? 'split' : 'unified',
    beforeLabel: asString(raw['beforeLabel']),
    afterLabel: asString(raw['afterLabel']),
    lines,
    ...(omittedLines > 0 ? { omittedLines } : {}),
    actions: parseActionItems(raw['actions']),
  }
}

interface SplitDiffRow {
  readonly left?: DiffLineSpec | undefined
  readonly right?: DiffLineSpec | undefined
}

function buildSplitRows(lines: readonly DiffLineSpec[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let i = 0
  while (i < lines.length) {
    const cur = lines[i]
    if (cur === undefined) break
    if (cur.kind === 'context') {
      rows.push({ left: cur, right: cur })
      i += 1
      continue
    }
    const removed: DiffLineSpec[] = []
    const added: DiffLineSpec[] = []
    while (i < lines.length && lines[i]?.kind === 'remove') {
      const line = lines[i]
      if (line !== undefined) removed.push(line)
      i += 1
    }
    while (i < lines.length && lines[i]?.kind === 'add') {
      const line = lines[i]
      if (line !== undefined) added.push(line)
      i += 1
    }
    const pairCount = Math.max(removed.length, added.length)
    for (let p = 0; p < pairCount; p += 1) {
      rows.push({ left: removed[p], right: added[p] })
    }
  }
  return rows
}

/**
 * Render a structured before/after diff comparison card with Unified / Split view toggle.
 * @param props - Parsed diff spec, localized labels, and optional action callback.
 * @returns Diff card section.
 */
export function DiffWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: DiffSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const [view, setView] = useState<'unified' | 'split'>(spec.defaultView)
  const [rowLimit, setRowLimit] = useState(DIFF_PAGE_ROWS)
  const counts = useMemo(() => {
    let added = 0
    let removed = 0
    for (const line of spec.lines) {
      if (line.kind === 'add') added += 1
      else if (line.kind === 'remove') removed += 1
    }
    return { added, removed }
  }, [spec.lines])
  const splitRows = useMemo(() => (view === 'split' ? buildSplitRows(spec.lines) : []), [spec.lines, view])
  const shownUnified = useMemo(() => (view === 'unified' ? spec.lines.slice(0, rowLimit) : []), [spec.lines, view, rowLimit])
  const shownSplit = useMemo(() => (view === 'split' ? splitRows.slice(0, rowLimit) : []), [splitRows, view, rowLimit])
  const remainingRows = view === 'unified'
    ? Math.max(0, spec.lines.length - shownUnified.length)
    : Math.max(0, splitRows.length - shownSplit.length)
  const hiddenCount = remainingRows + (spec.omittedLines ?? 0)

  return (
    <section className={css.card} data-intelligent-widget="diff" data-diff-view={view}>
      <div className={css.cardHeader}>
        <div className={css.cardTitleGroup}>
          <div className={css.diffTitleRow}>
            {(spec.title ?? spec.path) !== undefined && (
              <h4 className={css.cardTitle}>{spec.title ?? spec.path}</h4>
            )}
            {spec.title !== undefined && spec.path !== undefined && (
              <code className={css.diffPath}>{spec.path}</code>
            )}
            <span className={css.diffStats}>
              <span className={css.diffStatAdd}>{`+${counts.added}`}</span>
              <span className={css.diffStatDel}>{`-${counts.removed}`}</span>
            </span>
          </div>
          {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
        </div>
        <div className={css.segmentedPill} role="group">
          <button
            type="button"
            className={css.segmentedBtn}
            aria-pressed={view === 'unified'}
            onClick={() => { setView('unified') }}
          >
            {labels.diffUnified}
          </button>
          <button
            type="button"
            className={css.segmentedBtn}
            aria-pressed={view === 'split'}
            onClick={() => { setView('split') }}
          >
            {labels.diffSplit}
          </button>
        </div>
      </div>

      {view === 'unified' ? (
        <div className={css.diffScroll}>
          <div className={css.diffUnified}>
            {shownUnified.map((line, idx) => (
              <div key={idx} className={css.diffRow} data-kind={line.kind}>
                <span className={css.diffLineNum}>{line.oldLine ?? ''}</span>
                <span className={css.diffLineNum}>{line.newLine ?? ''}</span>
                <span className={css.diffPrefix} aria-hidden="true">
                  {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}
                </span>
                <span className={css.diffCode}>{line.text}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className={css.diffScroll}>
          <div className={css.diffSplit}>
            <div className={css.diffSplitHead}>
              <span>{spec.beforeLabel ?? labels.diffBefore}</span>
              <span>{spec.afterLabel ?? labels.diffAfter}</span>
            </div>
            {shownSplit.map((pair, idx) => (
              <div key={idx} className={css.diffSplitRow}>
                <div className={css.diffSplitCell} data-kind={pair.left?.kind ?? 'empty'}>
                  <span className={css.diffLineNum}>{pair.left?.oldLine ?? ''}</span>
                  <span className={css.diffPrefix} aria-hidden="true">
                    {pair.left?.kind === 'remove' ? '−' : ' '}
                  </span>
                  <span className={css.diffCode}>{pair.left?.text ?? ''}</span>
                </div>
                <div className={css.diffSplitCell} data-kind={pair.right?.kind ?? 'empty'}>
                  <span className={css.diffLineNum}>{pair.right?.newLine ?? ''}</span>
                  <span className={css.diffPrefix} aria-hidden="true">
                    {pair.right?.kind === 'add' ? '+' : ' '}
                  </span>
                  <span className={css.diffCode}>{pair.right?.text ?? ''}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <WidgetRowsCapBar
        hiddenCount={hiddenCount}
        canShowMore={remainingRows > 0}
        onShowMore={() => { setRowLimit(n => n + DIFF_PAGE_ROWS) }}
        labels={labels}
      />
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: carousel                                                          */
/* -------------------------------------------------------------------------- */

/** One slide inside a {@link CarouselSpec}. */
export interface CarouselSlideSpec {
  /** Stable slide identifier. */
  readonly id: string
  /** Optional slide heading. */
  readonly title?: string | undefined
  /** Optional subtitle. */
  readonly subtitle?: string | undefined
  /** Optional sanitized HTTP(S) image URL. */
  readonly image?: string | undefined
  /** Optional image alt text. */
  readonly alt?: string | undefined
  /** Optional slide body text. */
  readonly description?: string | undefined
  /** Optional slide footer caption. */
  readonly caption?: string | undefined
  /** Optional badge chip. */
  readonly badge?: string | undefined
  /** Optional bullet points. */
  readonly bullets: readonly string[]
  /** Optional tag pills. */
  readonly tags: readonly string[]
  /** Optional safe external URL. */
  readonly url?: string | undefined
  /** Optional link label. */
  readonly linkLabel?: string | undefined
}

/** Declarative `carousel` widget specification. */
export interface CarouselSpec {
  /** Discriminant tag. */
  readonly kind: 'carousel'
  /** Optional card title. */
  readonly title?: string | undefined
  /** Optional card subtitle. */
  readonly subtitle?: string | undefined
  /** Optional card footer caption. */
  readonly caption?: string | undefined
  /** Ordered slides. */
  readonly slides: readonly CarouselSlideSpec[]
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

/**
 * Parse a `carousel` JSON record.
 * @param raw - Parsed JSON object.
 * @returns Normalized {@link CarouselSpec}, or undefined when no slides exist.
 */
export function parseCarousel(raw: JsonRecord): CarouselSpec | undefined {
  const rawSlides = Array.isArray(raw['slides'])
    ? raw['slides']
    : Array.isArray(raw['items'])
      ? raw['items']
      : undefined
  if (rawSlides === undefined || rawSlides.length === 0) return undefined
  const slides: CarouselSlideSpec[] = []
  for (let i = 0; i < rawSlides.length; i += 1) {
    const entry: unknown = rawSlides[i]
    if (!isRecord(entry)) continue
    const title = asString(entry['title']) ?? asString(entry['name'])
    const image = safeHttpUrl(asString(entry['image']) ?? asString(entry['src']) ?? asString(entry['thumbnail']))
    const description = asString(entry['description']) ?? asString(entry['body']) ?? asString(entry['summary'])
    const caption = asString(entry['caption'])
    const bullets = asStringArray(entry['bullets']) ?? []
    if (title === undefined && image === undefined && description === undefined && caption === undefined && bullets.length === 0) {
      continue
    }
    slides.push({
      id: asString(entry['id']) ?? `slide-${i}`,
      title,
      subtitle: asString(entry['subtitle']),
      image,
      alt: asString(entry['alt']) ?? title ?? caption,
      description,
      caption,
      badge: asString(entry['badge']),
      bullets,
      tags: asStringArray(entry['tags']) ?? [],
      url: safeHttpUrl(asString(entry['url']) ?? asString(entry['href'])),
      linkLabel: asString(entry['linkLabel']) ?? asString(entry['cta']),
    })
  }
  if (slides.length === 0) return undefined
  return {
    kind: 'carousel',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    slides,
    actions: parseActionItems(raw['actions']),
  }
}

/**
 * Render an accessible multi-slide carousel with prev/next buttons, dots, and keyboard navigation.
 * @param props - Parsed carousel spec, localized labels, and optional action callback.
 * @returns Carousel card section.
 */
export function CarouselWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: CarouselSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const [activeIndex, setActiveIndex] = useState(0)
  const total = spec.slides.length
  const safeIndex = Math.min(activeIndex, Math.max(0, total - 1))
  const slide = spec.slides[safeIndex]

  const goPrev = useCallback(() => {
    setActiveIndex(current => (current - 1 + total) % total)
  }, [total])

  const goNext = useCallback(() => {
    setActiveIndex(current => (current + 1) % total)
  }, [total])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (total <= 1) return
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      goPrev()
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      goNext()
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(total - 1)
    }
  }, [goNext, goPrev, total])

  if (slide === undefined) return null

  return (
    <section
      className={css.card}
      data-intelligent-widget="carousel"
      aria-roledescription="carousel"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <CardHead
        title={spec.title}
        subtitle={spec.subtitle}
        right={total > 1 ? (
          <div className={css.carouselHeaderControls}>
            <span className={css.carouselCounter} aria-live="polite">{`${safeIndex + 1} / ${total}`}</span>
            <IconButton icon={IconChevronLeftOutlineRegular} size="xs" label={labels.carouselPrevious} onClick={goPrev} />
            <IconButton icon={IconChevronRightOutlineRegular} size="xs" label={labels.carouselNext} onClick={goNext} />
          </div>
        ) : undefined}
      />
      <div className={css.cardBody}>
        <article className={css.carouselSlide} data-slide-index={safeIndex}>
          {slide.image !== undefined && (
            <div className={css.carouselMedia}>
              <WidgetRemoteImage
                className={css.carouselImage}
                src={slide.image}
                alt={slide.alt ?? ''}
              />
            </div>
          )}
          <div className={css.carouselSlideBody}>
            {(slide.title !== undefined || slide.badge !== undefined) && (
              <div className={css.entityTitleRow}>
                {slide.title !== undefined && <span className={css.entityTitle}>{slide.title}</span>}
                {slide.badge !== undefined && <span className={css.spatialBadge}>{slide.badge}</span>}
              </div>
            )}
            {slide.subtitle !== undefined && <span className={css.entitySubtitle}>{slide.subtitle}</span>}
            {slide.description !== undefined && (
              <p className={css.entitySummary}>{renderInlineProse(slide.description)}</p>
            )}
            {slide.bullets.length > 0 && (
              <ul className={css.entityBullets}>
                {slide.bullets.map((line, i) => <li key={i}>{renderInlineProse(line)}</li>)}
              </ul>
            )}
            {slide.tags.length > 0 && (
              <div className={css.tagRow}>
                {slide.tags.map((tag, i) => <span key={`${tag}-${i}`} className={css.tagChip}>{tag}</span>)}
              </div>
            )}
            {slide.url !== undefined && (
              <SafeExternalAnchor
                href={slide.url}
                label={slide.linkLabel ?? labels.openSource}
                className={css.externalLink}
              />
            )}
            {slide.caption !== undefined && <p className={css.carouselCaption}>{slide.caption}</p>}
          </div>
        </article>
        {total > 1 && (
          <div className={css.carouselDots} role="group" aria-label={labels.carouselNavigation}>
            {spec.slides.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                className={css.carouselDot}
                aria-label={`${idx + 1} / ${total}`}
                aria-pressed={idx === safeIndex}
                onClick={() => { setActiveIndex(idx) }}
              />
            ))}
          </div>
        )}
      </div>
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget: grid / bento / columns (recursive with bounded depth)             */
/* -------------------------------------------------------------------------- */

/** One cell inside a responsive {@link GridSpec} container. */
export interface GridCellSpec<TChild> {
  /** Stable cell identifier. */
  readonly id: string
  /** Optional column span (clamped to container `cols`). */
  readonly span: 1 | 2 | 3 | 4
  /** Recursively parsed child widget, or undefined when depth limit truncated it. */
  readonly widget?: TChild | undefined
  /** True when a nested container was stopped at {@link MAX_WIDGET_DEPTH}. */
  readonly depthLimited: boolean
}

/** Declarative `grid` / `bento` / `columns` layout container specification. */
export interface GridSpec<TChild> {
  /** Discriminant tag. */
  readonly kind: 'grid'
  /** Optional outer title. */
  readonly title?: string | undefined
  /** Optional outer subtitle. */
  readonly subtitle?: string | undefined
  /** Optional outer caption. */
  readonly caption?: string | undefined
  /** Desktop column count (`2 | 3 | 4`), collapsing cleanly on narrow viewports. */
  readonly cols: 2 | 3 | 4
  /** Grid child cells. */
  readonly cells: readonly GridCellSpec<TChild>[]
  /** Optional follow-up action buttons. */
  readonly actions: readonly ActionItemSpec[]
}

/**
 * Parse a `grid` / `bento` / `columns` JSON record, recursively parsing child widgets
 * while enforcing {@link MAX_WIDGET_DEPTH} to prevent stack exhaustion on hostile input.
 * @param raw - Parsed JSON object.
 * @param depth - Current nesting depth (root = 0).
 * @param parseChild - Callback parsing one child widget record at `depth + 1`.
 * @returns Normalized {@link GridSpec}, or undefined when no valid cells exist.
 */
export function parseGrid<TChild>(
  raw: JsonRecord,
  depth: number,
  parseChild: (child: JsonRecord, nextDepth: number) => TChild | undefined,
): GridSpec<TChild> | undefined {
  const rawChildren = Array.isArray(raw['items'])
    ? raw['items']
    : Array.isArray(raw['children'])
      ? raw['children']
      : Array.isArray(raw['blocks'])
        ? raw['blocks']
        : Array.isArray(raw['cells'])
          ? raw['cells']
          : undefined
  if (rawChildren === undefined || rawChildren.length === 0) return undefined

  const colsRaw = asNumber(raw['cols']) ?? asNumber(raw['columns'])
  const cols: 2 | 3 | 4 = colsRaw === 4 ? 4 : colsRaw === 3 ? 3 : 2

  const cells: GridCellSpec<TChild>[] = []
  for (let i = 0; i < rawChildren.length; i += 1) {
    const entry: unknown = rawChildren[i]
    if (!isRecord(entry)) continue
    const spanRaw = asNumber(entry['span']) ?? asNumber(entry['colSpan']) ?? 1
    const clampedSpan = Math.min(cols, Math.max(1, Math.floor(spanRaw)))
    const span: 1 | 2 | 3 | 4 = clampedSpan === 4 ? 4 : clampedSpan === 3 ? 3 : clampedSpan === 2 ? 2 : 1
    const innerRecord = isRecord(entry['widget']) ? entry['widget'] : entry

    if (depth >= MAX_WIDGET_DEPTH) {
      cells.push({ id: asString(entry['id']) ?? `cell-${i}`, span, depthLimited: true })
      continue
    }

    let parsed = parseChild(innerRecord, depth + 1)
    // Shorthand tile object (`{ title, body/text/value, bullets }`) defaults cleanly to a callout/note card.
    if (parsed === undefined && (asString(innerRecord['title']) !== undefined || asString(innerRecord['body']) !== undefined)) {
      const synthesized: JsonRecord = { type: 'callout', variant: 'note', ...innerRecord }
      parsed = parseChild(synthesized, depth + 1)
    }
    if (parsed !== undefined) {
      cells.push({ id: asString(entry['id']) ?? `cell-${i}`, span, widget: parsed, depthLimited: false })
    }
  }
  if (cells.length === 0) return undefined

  return {
    kind: 'grid',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    cols,
    cells,
    actions: parseActionItems(raw['actions']),
  }
}

/**
 * Render a responsive multi-column `grid` / `bento` / `columns` layout container.
 * @param props - Parsed grid spec, child renderer, localized labels, and optional action callback.
 * @returns Responsive bento/columns grid element.
 */
export function GridWidget<TChild>({
  spec,
  labels,
  onActionPrompt,
  renderChild,
}: {
  readonly spec: GridSpec<TChild>
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
  readonly renderChild: (child: TChild) => ReactNode
}) {
  const hasChrome = spec.title !== undefined || spec.subtitle !== undefined || spec.caption !== undefined || spec.actions.length > 0
  const gridContent = (
    <div className={css.bentoGrid} data-cols={spec.cols}>
      {spec.cells.map(cell => (
        <div key={cell.id} className={css.bentoCell} data-span={cell.span}>
          {cell.depthLimited || cell.widget === undefined ? (
            <div className={css.depthNotice} data-depth-limited="true">{labels.nestedLimitNotice}</div>
          ) : (
            renderChild(cell.widget)
          )}
        </div>
      ))}
    </div>
  )

  if (!hasChrome) {
    return (
      <section className={css.bentoStandalone} data-intelligent-widget="grid" data-cols={spec.cols}>
        {gridContent}
      </section>
    )
  }

  return (
    <section className={css.card} data-intelligent-widget="grid" data-cols={spec.cols}>
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>{gridContent}</div>
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    </section>
  )
}
