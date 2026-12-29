/** Session context-occupancy meter fed by the
 * `contextPressure` projection, with a click-open panel of the heuristic
 * `contextBreakdown` composition by source and the Session's own automatic
 * compaction threshold. Renders nothing until a provider reports both pressure
 * and a route capacity. */

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { UseProjection } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionContextBudgetValue } from '@moonweaveai/orsus-api-session-controller/types'
// Type-only: the `contextPressure` / `contextBreakdown` projection key merges.
import type { ContextDetailProjection } from '@moonweaveai/orsus-token-meter/client'
import { ErrorBar, Button,
  IconCheckOutlineMedium, IconChevronDownOutlineMedium, IconChevronRightOutlineMedium, MenuSurface,
  relativeTime, SplitBar, Tooltip, useAnchoredPosition, useDismissOnOutsidePointer, useOverlayDocument, windowOf,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { CategoryHue, SharePart } from '@moonweaveai/orsus-client-ui-primitives'
import type { ComposerBarProps } from '../contract/slots.ts'
import { contextOccupancy } from '../context-occupancy.ts'
import css from './ContextMeter.module.css'

/** Reads and changes what the panel needs beyond the Session projections. */
export interface ContextBudgetAccess {
  /**
   * Read the offered thresholds and the MCP instruction estimate.
   * @returns the values, or undefined when the Host cannot report them.
   */
  read(): Promise<SessionContextBudgetValue | undefined>
  /**
   * Record the Session's own threshold; null follows the backend policy.
   * @returns whether the Host recorded it.
   */
  choose(tokens: number | null): Promise<boolean>
}

/** One legend row, in bar-segment order. */
interface Row {
  readonly id: string
  readonly label: string
  /** Colour of a real category; rows without one are grey. */
  readonly hue?: CategoryHue | undefined
  readonly tokens: number
  readonly items?: readonly { readonly name: string; readonly tokens: number }[]
  /** Declared to the model on demand only, so it occupies nothing. */
  readonly deferred?: boolean
}

const NO_DETAIL: ContextDetailProjection = {
  mcpTools: [], deferredMcpTools: [], deferredSystemTokens: 0, skills: [], memory: [],
  skillsTokens: 0, memoryTokens: 0, mcpResults: [], mcpResultTokens: 0, compactedAt: null, compactAt: null,
}

/** The rows that expand into their named entries below the legend. */
const LISTED = ['mcp', 'memory', 'skills', 'deferred']

/**
 * Format a token count for the compact context panel.
 * @param value - token count.
 * @param t - Conversation locale seat with shared compact-number templates.
 * @returns Compact localized count using K or M when needed.
 */
function formatTokens(value: number, t: ComposerBarProps['t']): string {
  const scaled = (candidate: number): string => candidate >= 100
    ? String(Math.round(candidate))
    : String(Math.round(candidate * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return t('number.thousand', { value: scaled(value / 1_000) })
  return t('number.million', { value: String(Math.round(value / 10_000) / 100) })
}

/**
 * Divide the provider's total among the estimated shares. Whole tokens, the largest remainders first,
 * so the parts add up to the total exactly.
 */
function apportion(estimates: readonly number[], total: number): number[] {
  const estimated = estimates.reduce((sum, value) => sum + value, 0)
  const exact = estimates.map(value => value * total / estimated)
  const parts = exact.map(Math.floor)
  let rest = Math.round(total) - parts.reduce((sum, value) => sum + value, 0)
  const order = exact.map((value, index) => ({ index, remainder: value % 1 })).sort((a, b) => b.remainder - a.remainder)
  for (const { index } of order) {
    if (rest <= 0) break
    parts[index] = (parts[index] ?? 0) + 1
    rest -= 1
  }
  return parts
}

/** Entry names the meter records for memory, which the panel shows in the person's language. */
const MEMORY_ENTRY_LABELS = {
  'memory-recall': 'context.memory.recalled',
  'memory:layered': 'context.memory.layered',
} as const

function entryName(name: string, t: ComposerBarProps['t']): string {
  return name in MEMORY_ENTRY_LABELS ? t(MEMORY_ENTRY_LABELS[name as keyof typeof MEMORY_ENTRY_LABELS]) : name
}

/** One entry per name, adding the tokens of a name that both lists hold. */
function mergeEntries(...lists: readonly NonNullable<Row['items']>[]): NonNullable<Row['items']> {
  const byName = new Map<string, number>()
  for (const entry of lists.flat()) byName.set(entry.name, (byName.get(entry.name) ?? 0) + entry.tokens)
  return [...byName].map(([name, tokens]) => ({ name, tokens }))
}

/** The localized age of the newest compaction. */
function compactedText(at: number | null, t: ComposerBarProps['t']): string {
  if (at === null) return t('context.compacted.never')
  const { unit, n } = relativeTime(at, Date.now())
  if (unit === 'now') return t('context.compacted.now')
  if (unit === 'minutes') return t('context.compacted.minutes', { n })
  if (unit === 'hours') return t('context.compacted.hours', { n })
  // Older than a month still reads in days; the panel has no coarser wording.
  return t('context.compacted.days', { n: unit === 'days' ? n : Math.floor((Date.now() - at) / 86_400_000) })
}

/** The automatic-compaction threshold picker. */
function Budget({ budget, chosen, locked, t, access }: {
  budget: SessionContextBudgetValue & { auto: number }
  chosen: number | null
  locked: boolean
  t: ComposerBarProps['t']
  access: ContextBudgetAccess
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const label = t('context.compactAt')
  const auto = t('context.auto', { tokens: formatTokens(budget.auto, t) })
  useLayoutEffect(() => {
    if (!expanded) return
    list.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus({ preventScroll: true })
    list.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  const finish = (): void => {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <div
        className={css.budget}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && expanded) {
            event.preventDefault()
            event.nativeEvent.stopPropagation()
            finish()
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || locked) return
          event.preventDefault()
          if (!expanded) { setExpanded(true); return }
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]')]
          const index = items.findIndex(item => item === item.ownerDocument.activeElement)
          const step = event.key === 'ArrowDown' ? 1 : -1
          const next = event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length
          items[next]?.focus()
        }}
      >
        <span>{label}</span>
        <Button
          variant="secondary"
          size="sm"
          ref={trigger}
          className={css.budgetTrigger}
          aria-label={label}
          aria-expanded={expanded}
          aria-haspopup="listbox"
          aria-controls={expanded ? id : undefined}
          disabled={locked}
          onClick={() => { setExpanded(!expanded) }}
        >
          {chosen === null ? auto : formatTokens(chosen, t)}
          <IconChevronDownOutlineMedium size={16} />
        </Button>
        {expanded && (
          <MenuSurface id={id} ref={list} className={css.options} role="listbox" aria-label={label}>
            {[null, ...budget.choices].map(tokens => (
              <button
                type="button"
                role="option"
                key={tokens ?? 'auto'}
                aria-selected={chosen === tokens}
                tabIndex={chosen === tokens ? 0 : -1}
                onClick={() => {
                  finish()
                  setFailed(false)
                  void access.choose(tokens).then((recorded) => { setFailed(!recorded) }, () => { setFailed(true) })
                }}
              >
                {tokens === null ? auto : formatTokens(tokens, t)}
                <span className={css.grow} />
                {tokens === null && <small className={css.recommended}>{t('context.recommended')}</small>}
                <span className={chosen === tokens ? css.check : css.unchecked} aria-hidden><IconCheckOutlineMedium size={16} /></span>
              </button>
            ))}
          </MenuSurface>
        )}
      </div>
      <div className={css.note}>{t('context.compactNote')}</div>
      {failed && <ErrorBar onDismiss={() => { setFailed(false) }}>{t('context.compactFailed')}</ErrorBar>}
    </>
  )
}

/** Data and placement of the context-occupancy control. */
export interface ContextMeterProps {
  useProjection: UseProjection
  /** The owning bar's locale seat, passed down as a plain prop. */
  t: ComposerBarProps['t']
  /** Side of the trigger on which the tooltip and panel open. */
  side?: 'bottom' | 'top'
  /** Threshold reads and writes; absent where the composition cannot serve them. */
  budget?: ContextBudgetAccess | undefined
  /** Whether the Session takes no changes, such as an archived one. */
  locked?: boolean | undefined
}

/**
 * Render the context usage and its composition panel when capacity is known.
 * @param props - Context projections, localized copy, panel placement, and threshold access.
 * @returns The context meter and any open breakdown, or null without capacity.
 */
export function ContextMeter({ useProjection, t, side = 'bottom', budget: access, locked = false }: ContextMeterProps) {
  const pressure = useProjection('contextPressure')
  const breakdown = useProjection('contextBreakdown')
  const [open, setOpen] = useState(false)
  const [budget, setBudget] = useState<SessionContextBudgetValue>()
  const [expandedLists, setExpandedLists] = useState<readonly string[]>([])
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const overlayDocument = useOverlayDocument()
  const context = contextOccupancy(pressure)
  const available = context !== null
  const position = useAnchoredPosition({
    open: open && available,
    anchorRef: rootRef,
    panelRef,
    side,
    align: 'end',
    gap: 7,
    margin: 8,
  })
  useDismissOnOutsidePointer(rootRef, open && available, setOpen, panelRef)

  // The thresholds follow the routed model, so each opening reads them again.
  useEffect(() => {
    if (!open || access === undefined) return
    let current = true
    void access.read().then((value) => { if (current) setBudget(value) })
    return () => { current = false }
  }, [access, open])

  // A model switch can temporarily remove capacity while this component stays
  // mounted. Close the now-unavailable panel instead of preserving stale UI.
  useEffect(() => {
    if (!available && open) setOpen(false)
  }, [available, open])

  useEffect(() => {
    if (!open || !available) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
      }
    }
    const owner = windowOf(rootRef.current).document
    owner.addEventListener('keydown', onKeyDown)
    return () => { owner.removeEventListener('keydown', onKeyDown) }
  }, [available, open])

  if (context === null) return null
  // The projection carries no detail while nothing is attributed; the design still lists every category.
  const detail = breakdown === undefined ? undefined : breakdown.detail ?? NO_DETAIL
  const chosen = detail?.compactAt ?? null
  // A chosen threshold is where this Session's room ends.
  const limit = chosen === null ? context.contextWindow : Math.min(chosen, context.contextWindow)
  const percent = chosen === null ? context.percent : Math.min(100, Math.round(100 * context.usedTokens / limit))
  const reading = `${percent}%`
  const sum = (entries: readonly { readonly tokens: number }[]): number =>
    entries.reduce((total, entry) => total + entry.tokens, 0)

  const rows: Row[] = []
  if (breakdown !== undefined) {
    const add = (id: string, label: string, hue: CategoryHue | undefined, tokens: number, extra: Partial<Row> = {}): void => {
      rows.push({ id, label, hue, tokens: Math.max(0, tokens), ...extra })
    }
    const mcp = sum(detail?.mcpTools ?? [])
    const instructions = Math.min(breakdown.systemTokens, budget?.serverInstructionTokens ?? 0)
    const mcpResults = detail?.mcpResultTokens ?? 0
    const sourced = (detail?.skillsTokens ?? 0) + (detail?.memoryTokens ?? 0) + mcpResults
    // Files are `read` results among the messages; they keep their own row so the two stay disjoint.
    const files = Math.min(Math.max(0, breakdown.messageTokens - sourced), breakdown.filesTokens)
    add('messages', t('context.messages'), 'sky', breakdown.messageTokens - sourced - files)
    if (files > 0) add('files', t('context.files'), 'emerald', files)
    if (detail !== undefined) {
      add('mcp', t('context.mcp'), 'orange', mcp + mcpResults, { items: mergeEntries(detail.mcpTools, detail.mcpResults) })
    }
    add('system', t('context.tools'), 'teal', breakdown.toolsTokens - mcp)
    add('prompt', t('context.system'), 'amber', breakdown.systemTokens - instructions)
    if (detail !== undefined) {
      add('skills', t('context.skills'), 'rose', detail.skillsTokens, { items: detail.skills })
      add('memory', t('context.memory'), 'fuchsia', detail.memoryTokens, { items: detail.memory })
      if (budget !== undefined) add('servers', t('context.servers'), 'violet', instructions)
    }
    add('free', t('context.free'), 'slate', limit - context.usedTokens)
    if (detail !== undefined) {
      add('deferred', t('context.deferredMcp'), 'indigo', sum(detail.deferredMcpTools),
        { items: detail.deferredMcpTools, deferred: true })
      add('system-deferred', t('context.deferredSystem'), 'indigo', detail.deferredSystemTokens, { deferred: true })
    }
  }
  // The filled length is the provider-exact percent; the estimated rows only divide it, and the
  // figure of each row the request holds is its share of the provider's total.
  const used = Math.min(100, percent)
  const sent = rows.filter(row => row.id !== 'free' && row.deferred !== true)
  const estimated = sum(sent)
  if (estimated > 0) {
    const shares = apportion(sent.map(row => row.tokens), context.usedTokens)
    const scale = context.usedTokens / estimated
    // An entry that holds tokens does not round down to nothing.
    const scaled = (tokens: number): number => Math.max(Math.min(1, tokens), Math.round(tokens * scale))
    for (const [index, row] of sent.entries()) {
      rows[rows.indexOf(row)] = {
        ...row,
        tokens: shares[index] ?? 0,
        ...row.items === undefined ? {} : { items: row.items.map(entry => ({ ...entry, tokens: scaled(entry.tokens) })) },
      }
    }
  }
  const occupying = rows.filter(row => row.id !== 'free' && row.deferred !== true && row.tokens > 0)
  const occupyingTotal = sum(occupying)
  const free: SharePart = {
    id: 'free', name: t('context.free'), hue: 'slate', hint: t('context.freeHint'),
    value: 100 - used, text: formatTokens(Math.max(0, limit - context.usedTokens), t),
  }
  const parts: SharePart[] = occupyingTotal === 0
    ? [{ id: 'used', name: t('context.used'), hue: 'sky', value: used, text: formatTokens(context.usedTokens, t) }, free]
    : [...occupying.map(row => ({
      id: row.id, name: row.label, hue: row.hue, value: used * row.tokens / occupyingTotal, text: formatTokens(row.tokens, t),
    })), free]
  const deferred = rows.find(row => row.id === 'system-deferred' && row.tokens > 0)
  const lists = LISTED.flatMap(id => rows.filter(row => row.id === id))

  const toggle = (id: string): void => {
    setExpandedLists(previous => previous.includes(id) ? previous.filter(key => key !== id) : [...previous, id])
  }
  const anchor = rootRef.current?.getBoundingClientRect()
  const room = anchor === undefined ? undefined
    : side === 'top' ? anchor.top - 16 : windowOf(rootRef.current).innerHeight - anchor.bottom - 16
  // The sheet's end edge sits 4px past the meter's, unless that would leave the viewport margin.
  const left = typeof position?.left === 'number' ? position.left : undefined
  const overhang = left !== undefined && left > 8
    && left + (panelRef.current?.offsetWidth ?? 0) + 12 <= windowOf(rootRef.current).innerWidth

  return (
    <span ref={rootRef} className={css.root}>
      <Tooltip label={t('context.aria', { percent: reading })} side={side} delayMs={200} disabled={open}>
        <Button variant="ghost" size="xs"
          className={css.trigger}
          aria-label={t('context.aria', { percent: reading })}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setOpen(!open) }}
        >
          <span className={css.pill} data-context-pill="" aria-hidden
            style={{ background: `conic-gradient(var(--dsw-data) ${Math.min(100, percent)}%, var(--dsw-state-selected) 0)` }} />
          <span>{reading}</span>
        </Button>
      </Tooltip>
      {open && createPortal(
        <div
          ref={panelRef}
          className={css.panel}
          style={{
            ...position ?? { visibility: 'hidden' as const, left: 0, top: 0 },
            marginInlineStart: overhang ? 4 : 0,
            ...room === undefined ? {} : { maxHeight: Math.max(140, room) },
          }}
          role="dialog"
          aria-label={t('context.title')}
        >
          <div className={css.head}>
            <span>{t('context.title')}</span>
            <span className={css.figures}>{`${formatTokens(context.usedTokens, t)} / ${formatTokens(limit, t)}`}</span>
          </div>
          <SplitBar className={css.split} label={t('context.meter')} parts={parts} formatShare={share => `${(share * 100).toFixed(1)}%`} />
          {occupyingTotal > 0 && <div className={css.note}>{t('context.estimate')}</div>}
          {deferred !== undefined && (
            <div className={css.note} title={t('context.deferredHint')}>{`${deferred.label}: ${formatTokens(deferred.tokens, t)}`}</div>
          )}
          {access !== undefined && budget !== undefined && budget.auto !== null && (
            <Budget
              budget={{ ...budget, auto: budget.auto }}
              chosen={chosen}
              locked={locked}
              t={t}
              access={access}
            />
          )}
          {lists.length > 0 && (
            <div className={css.lists}>
              {lists.map((row) => {
                const expanded = expandedLists.includes(row.id)
                return (
                  <section data-context-list={row.id} key={row.id}>
                    <button type="button" aria-expanded={expanded} title={row.deferred === true ? t('context.deferredHint') : undefined}
                      onClick={() => { toggle(row.id) }}>
                      <IconChevronRightOutlineMedium size={14} />
                      <span className={css.grow}>{row.label}</span>
                      {formatTokens(row.tokens, t)}
                    </button>
                    {expanded && (
                      <ul>
                        {row.items?.map(entry => (
                          <li key={entry.name}>
                            <span className={css.entry} title={entryName(entry.name, t)}>{entryName(entry.name, t)}</span>
                            <span>{formatTokens(entry.tokens, t)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )
              })}
            </div>
          )}
          {detail !== undefined && <div className={css.note}>{compactedText(detail.compactedAt, t)}</div>}
        </div>,
        (overlayDocument ?? document).body,
      )}
    </span>
  )
}
