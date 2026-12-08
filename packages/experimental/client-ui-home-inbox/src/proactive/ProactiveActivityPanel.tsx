/**
 * User-facing Activity ("活动") top-right popover opened from the chrome activity trigger.
 * Groups live background tasks, pending confirmations, synthesized check-ins, and active
 * environments chronologically by day (`今天`, `昨天`, weekday) with clean status filtering
 * and direct click-to-jump navigation.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/ProactiveActivityPanel
 */

import { useMemo, useState, type ReactNode } from 'react'
import { EntityRichText, MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactiveSnapshot } from './types.ts'
import css from './ProactiveActivityPanel.module.css'

/** Filter category selected in the Activity popover header. */
export type ActivityFilter = 'all' | 'inProgress' | 'completed' | 'pending'

/** Navigation target opened when the user clicks an activity card. */
export type ActivityJumpTarget =
  | { readonly kind: 'session'; readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }
  | { readonly kind: 'inbox'; readonly itemId: string }
  | { readonly kind: 'artifact'; readonly target: string }

/** Props of {@link ProactiveActivityPanel}. */
export interface ProactiveActivityPanelProps {
  readonly t: HomeTranslate
  readonly snapshot: ProactiveSnapshot
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onClose: () => void
  /** Optional handler to open an active environment or background sub-session. */
  readonly onTakeControl?: ((target: { readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }) => void) | undefined
  /** Optional handler jumping directly to a conversation, task, inbox item, or deliverable. */
  readonly onOpenTarget?: ((target: ActivityJumpTarget) => void) | undefined
  /** Optional portal positioning when anchored to top-right window chrome. */
  readonly style?: React.CSSProperties | undefined
}

interface ActivityCardItem {
  readonly id: string
  readonly title: string
  readonly status: 'inProgress' | 'completed' | 'pending'
  readonly statusLabel: string
  readonly summary: string
  readonly timestamp: number
  readonly jumpTarget?: ActivityJumpTarget | undefined
  readonly confirmAction?: { readonly action: string; readonly input: JsonValue } | undefined
  readonly dismissAction?: { readonly action: string; readonly input: JsonValue } | undefined
}

const WEEKDAY_KEYS: readonly HomeKey[] = [
  'proactive.activity.day.sun',
  'proactive.activity.day.mon',
  'proactive.activity.day.tue',
  'proactive.activity.day.wed',
  'proactive.activity.day.thu',
  'proactive.activity.day.fri',
  'proactive.activity.day.sat',
]

const FILTER_OPTIONS: readonly { readonly id: ActivityFilter; readonly key: HomeKey }[] = [
  { id: 'all', key: 'proactive.activity.filter.all' },
  { id: 'inProgress', key: 'proactive.activity.filter.inProgress' },
  { id: 'completed', key: 'proactive.activity.filter.completed' },
  { id: 'pending', key: 'proactive.activity.filter.pending' },
]

function dayStartMs(timestamp: number): number {
  const date = new Date(timestamp)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function formatDayGroupLabel(t: HomeTranslate, dayMs: number, nowMs: number): string {
  const todayStart = dayStartMs(nowMs)
  const diffDays = Math.round((todayStart - dayMs) / 86_400_000)
  if (diffDays <= 0) return t('proactive.activity.day.today')
  if (diffDays === 1) return t('proactive.activity.day.yesterday')
  const date = new Date(dayMs)
  if (diffDays < 7) {
    const key = WEEKDAY_KEYS[date.getDay()] ?? 'proactive.activity.day.today'
    return t(key)
  }
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function ActivityStatusGlyph({ status }: { readonly status: ActivityCardItem['status'] }): ReactNode {
  if (status === 'completed') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3.5 8.5L6.5 11.5L12.5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (status === 'pending') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 5V8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="11" r="0.85" fill="currentColor" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" strokeDasharray="18 10" strokeLinecap="round" />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </svg>
  )
}

function FilterGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 4.25H13.5M4.5 8H11.5M6.5 11.75H9.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function buildActivityItems(snapshot: ProactiveSnapshot, t: HomeTranslate): readonly ActivityCardItem[] {
  const items: ActivityCardItem[] = []
  const now = snapshot.now > 0 ? snapshot.now : Date.now()

  for (const env of snapshot.environments) {
    const surfaceName = t(env.surface === 'desktop' ? 'proactive.env.desktop' : 'proactive.env.browser')
    items.push({
      id: `env:${env.id}`,
      title: t('proactive.env.active', { surface: surfaceName }),
      status: 'inProgress',
      statusLabel: t('proactive.activity.status.inProgress'),
      summary: t('proactive.action.takeControl'),
      timestamp: env.startedAt,
      jumpTarget: { kind: 'session', sessionId: env.sessionId, surface: env.surface },
    })
  }

  for (const task of snapshot.asyncTasks) {
    const status: ActivityCardItem['status'] = task.state === 'running'
      ? 'inProgress'
      : task.state === 'paused'
        ? 'pending'
        : 'completed'
    const statusLabel = task.state === 'running'
      ? t('proactive.activity.status.inProgress')
      : task.state === 'paused'
        ? t('proactive.activity.status.paused')
        : t('proactive.activity.status.completed')
    const firstArtifact = task.artifacts[0]
    items.push({
      id: `task:${task.id}`,
      title: task.title,
      status,
      statusLabel,
      summary: task.checkpointSummary || task.title,
      timestamp: task.updatedAt,
      jumpTarget: firstArtifact !== undefined && task.state === 'completed'
        ? { kind: 'artifact', target: firstArtifact.target }
        : { kind: 'session', sessionId: task.subSessionId },
    })
  }

  for (const digest of snapshot.digests) {
    items.push({
      id: `digest:${digest.id}`,
      title: digest.title,
      status: 'pending',
      statusLabel: t('proactive.activity.status.pending'),
      summary: digest.body,
      timestamp: digest.decidedAt,
      jumpTarget: { kind: 'inbox', itemId: digest.id },
      confirmAction: { action: 'promoteDigest', input: { id: digest.id } },
      dismissAction: { action: 'dismissDigest', input: { id: digest.id } },
    })
  }

  if (snapshot.icebreaker !== undefined) {
    items.push({
      id: `icebreaker:${snapshot.icebreaker.id}`,
      title: snapshot.icebreaker.title,
      status: 'completed',
      statusLabel: t('proactive.activity.status.completed'),
      summary: snapshot.icebreaker.summary,
      timestamp: snapshot.icebreaker.createdAt,
    })
  }

  for (const thought of snapshot.thoughts) {
    items.push({
      id: `thought:${thought.id}`,
      title: thought.topic,
      status: 'pending',
      statusLabel: t('proactive.activity.status.pending'),
      summary: thought.summary,
      timestamp: thought.createdAt,
      confirmAction: { action: 'promoteThought', input: { id: thought.id } },
      dismissAction: { action: 'dismissThought', input: { id: thought.id } },
    })
  }

  for (const note of snapshot.dreamNotes) {
    items.push({
      id: `dream:${note.id}`,
      title: note.topic,
      status: 'completed',
      statusLabel: t('proactive.activity.status.completed'),
      summary: note.summary,
      timestamp: note.createdAt,
    })
  }

  return items
    .map(item => ({ ...item, timestamp: item.timestamp > 0 ? item.timestamp : now }))
    .sort((left, right) => right.timestamp - left.timestamp)
}

/**
 * Render the sleek user-facing Activity (`活动`) popover grouped chronologically by weekday.
 * @param props - localized translator, live proactive snapshot, action runner, and navigation callbacks.
 * @returns dialog element displaying filterable activity cards.
 */
export function ProactiveActivityPanel({
  t, snapshot, run, onClose, onTakeControl, onOpenTarget, style,
}: ProactiveActivityPanelProps): ReactNode {
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const allItems = useMemo(() => buildActivityItems(snapshot, t), [snapshot, t])
  const filteredItems = useMemo(
    () => filter === 'all' ? allItems : allItems.filter(item => item.status === filter),
    [allItems, filter],
  )

  const nowMs = snapshot.now > 0 ? snapshot.now : Date.now()
  const dayGroups = useMemo(() => {
    const groups: { readonly dayMs: number; readonly label: string; readonly items: ActivityCardItem[] }[] = []
    const byDay = new Map<number, { readonly dayMs: number; readonly label: string; readonly items: ActivityCardItem[] }>()
    for (const item of filteredItems) {
      const dayMs = dayStartMs(item.timestamp)
      let group = byDay.get(dayMs)
      if (group === undefined) {
        group = { dayMs, label: formatDayGroupLabel(t, dayMs, nowMs), items: [] }
        byDay.set(dayMs, group)
        groups.push(group)
      }
      group.items.push(item)
    }
    return groups
  }, [filteredItems, nowMs, t])

  const handleCardJump = (item: ActivityCardItem): void => {
    if (item.jumpTarget === undefined) return
    onClose()
    if (onOpenTarget !== undefined) {
      onOpenTarget(item.jumpTarget)
      return
    }
    if (item.jumpTarget.kind === 'session' && onTakeControl !== undefined) {
      onTakeControl({
        sessionId: item.jumpTarget.sessionId,
        ...(item.jumpTarget.surface === undefined ? {} : { surface: item.jumpTarget.surface }),
      })
    }
  }

  const invokeAction = async (action: string, input: JsonValue): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await run(action, input)
    } finally {
      setBusy(false)
    }
  }

  const activeFilterKey: HomeKey = FILTER_OPTIONS.find(option => option.id === filter)?.key ?? 'proactive.activity.filter.all'

  return (
    <section
      className={css.panel}
      role="dialog"
      aria-label={t('proactive.activity.title')}
      data-proactive-panel=""
      style={style}
    >
      <header className={css.header}>
        <h2 className={css.title}>{t('proactive.activity.title')}</h2>
        <div className={css.filterWrap}>
          <button
            type="button"
            className={css.filterTrigger}
            aria-label={t('proactive.activity.filterAria')}
            aria-expanded={filterMenuOpen}
            aria-haspopup="menu"
            data-active={filter !== 'all' || filterMenuOpen ? 'true' : undefined}
            onClick={() => { setFilterMenuOpen(prev => !prev) }}
          >
            <FilterGlyph />
            <span>{t(activeFilterKey)}</span>
          </button>
          {filterMenuOpen && (
            <MenuSurface className={css.filterMenu} role="menu" aria-label={t('proactive.activity.filterAria')}>
              {FILTER_OPTIONS.map(option => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={filter === option.id}
                  className={css.filterOption}
                  data-selected={filter === option.id ? 'true' : undefined}
                  onClick={() => {
                    setFilter(option.id)
                    setFilterMenuOpen(false)
                  }}
                >
                  {t(option.key)}
                </button>
              ))}
            </MenuSurface>
          )}
        </div>
      </header>

      <div className={css.scroll}>
        {dayGroups.length === 0 && (
          <p className={css.empty}>{t('proactive.activity.empty')}</p>
        )}
        {dayGroups.map(group => (
          <section key={group.dayMs} className={css.dayGroup} aria-label={group.label}>
            <h3 className={css.dayHeading}>{group.label}</h3>
            <div className={css.cardList}>
              {group.items.map((item) => {
                const { confirmAction, dismissAction } = item
                return (
                  <article key={item.id} className={css.card} data-activity-status={item.status}>
                    <button
                      type="button"
                      className={css.cardMain}
                      onClick={() => { handleCardJump(item) }}
                    >
                      <span className={css.iconBadge} data-status={item.status}>
                        <ActivityStatusGlyph status={item.status} />
                      </span>
                      <span className={css.cardContent}>
                        <span className={css.cardTitle}>{item.title}</span>
                        <span className={css.cardSummary}>
                          <EntityRichText text={`${item.statusLabel} · ${item.summary}`} interactive={false} />
                        </span>
                      </span>
                    </button>
                    {(confirmAction !== undefined || dismissAction !== undefined) && (
                      <div className={css.cardActions}>
                        {confirmAction !== undefined && (
                          <button
                            type="button"
                            className={css.cardActionPrimary}
                            disabled={busy}
                            onClick={() => { void invokeAction(confirmAction.action, confirmAction.input) }}
                          >
                            {t('proactive.activity.confirm')}
                          </button>
                        )}
                        {dismissAction !== undefined && (
                          <button
                            type="button"
                            className={css.cardActionGhost}
                            disabled={busy}
                            onClick={() => { void invokeAction(dismissAction.action, dismissAction.input) }}
                          >
                            {t('proactive.activity.ignore')}
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </section>
  )
}
