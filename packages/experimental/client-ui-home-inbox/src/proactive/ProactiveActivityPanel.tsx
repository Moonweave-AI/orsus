/**
 * Compact Proactive Activity Feed popover/drawer opened from the global Ambient Status Dot.
 * Displays live ambient status, pause toggle, presence/active-hours readiness, folded heartbeat ticks,
 * held digests with Promote/Dismiss, Inner Thoughts reservoir, Dreamer notes, and isolated async tasks/devices.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/ProactiveActivityPanel
 */

import { useState, type ReactNode } from 'react'
import {
  IconBrowseOutlineRegular, IconCloseOutlineRegular, IconEnhanceOutlineRegular,
  IconPauseOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular,
  IconThinkOutlineRegular, lab,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactivePresenceState, ProactiveSnapshot } from './types.ts'
import css from './ProactiveActivityPanel.module.css'

/** Props of {@link ProactiveActivityPanel}. */
export interface ProactiveActivityPanelProps {
  readonly t: HomeTranslate
  readonly snapshot: ProactiveSnapshot
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onClose: () => void
  /** Optional handler to open an active environment or background sub-session for human takeover. */
  readonly onTakeControl?: ((target: { readonly sessionId: string; readonly surface?: 'browser' | 'desktop' | undefined }) => void) | undefined
}

const PHASE_KEY: Readonly<Record<ProactiveSnapshot['phase'] | 'paused', HomeKey>> = {
  idle: 'proactive.phase.idle',
  dreaming: 'proactive.phase.dreaming',
  heartbeating: 'proactive.phase.heartbeating',
  acting: 'proactive.phase.acting',
  'needs-attention': 'proactive.phase.needs-attention',
  paused: 'proactive.phase.paused',
}

const PRESENCE_KEY: Readonly<Record<ProactivePresenceState, HomeKey>> = {
  active: 'proactive.presence.active',
  idle: 'proactive.presence.idle',
  away: 'proactive.presence.away',
  busy: 'proactive.presence.busy',
  unknown: 'proactive.presence.unknown',
}

const TASK_STATE_KEY: Readonly<Record<ProactiveSnapshot['asyncTasks'][number]['state'], HomeKey>> = {
  running: 'proactive.tasks.state.running',
  paused: 'proactive.tasks.state.paused',
  completed: 'proactive.tasks.state.completed',
  cancelled: 'proactive.tasks.state.cancelled',
  failed: 'proactive.tasks.state.failed',
}

function relativeTime(t: HomeTranslate, at: number, now: number): string {
  const diffMin = Math.max(0, Math.floor((now - at) / 60_000))
  if (diffMin < 1) return t('ago.now')
  if (diffMin < 60) return t('ago.minutes', { count: diffMin })
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return t('ago.hours', { count: diffHours })
  return t('ago.days', { count: Math.floor(diffHours / 24) })
}

/**
 * Render the compact Proactive Activity Feed dialog.
 * @param props - localized translator, live proactive snapshot, action runner, and close/takeover callbacks.
 * @returns dialog element displaying live proactive status, ticks, digests, thoughts, Dreamer notes, and tasks.
 */
export function ProactiveActivityPanel({
  t, snapshot, run, onClose, onTakeControl,
}: ProactiveActivityPanelProps): ReactNode {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ readonly text: string; readonly tone: 'info' | 'danger' } | null>(null)

  const invoke = async (action: string, input: JsonValue, okKey: HomeKey): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const outcome = await run(action, input)
      if (!outcome.ok) {
        setFeedback({ text: t(outcome.key), tone: 'danger' })
      } else {
        setFeedback({ text: t(okKey), tone: 'info' })
      }
    } finally {
      setBusy(false)
    }
  }

  const phaseLabel = t(PHASE_KEY[snapshot.paused ? 'paused' : snapshot.phase])
  const presenceLabel = t(PRESENCE_KEY[snapshot.presence.state])
  const gateTone = snapshot.presence.canInterrupt ? 'ready' : 'held'
  const gateText = t(snapshot.presence.canInterrupt ? 'proactive.presence.gateReady' : 'proactive.presence.gateHeld')
  const openBreakers = snapshot.circuitBreakers.filter(item => item.state !== 'closed')

  return (
    <section className={css.panel} role="dialog" aria-label={t('proactive.panelTitle')} data-proactive-panel="">
      <header className={css.header}>
        <div className={css.headerMeta}>
          <h2 className={css.title}>{t('proactive.panelTitle')}</h2>
          <p className={css.sub}>{phaseLabel}</p>
        </div>
        <div className={css.headerActions}>
          <lab.Button
            size="xs"
            v="ghost"
            disabled={busy}
            icon={snapshot.paused ? IconPlayOutlineRegular : IconPauseOutlineRegular}
            onClick={() => {
              void invoke(
                'setProactivePaused',
                { paused: !snapshot.paused },
                snapshot.paused ? 'proactive.resumedToast' : 'proactive.pausedToast',
              )
            }}
          >
            {t(snapshot.paused ? 'proactive.resume' : 'proactive.pause')}
          </lab.Button>
          <lab.Button
            size="xs"
            v="ghost"
            icon={IconCloseOutlineRegular}
            aria-label={t('proactive.close')}
            onClick={onClose}
          />
        </div>
      </header>

      <div className={css.statusBar}>
        <span className={css.pill}>{presenceLabel}</span>
        {snapshot.presence.typing && <span className={css.pill} data-tone="held">{t('proactive.presence.typing')}</span>}
        {!snapshot.presence.typing && snapshot.presence.idleSeconds >= 30 && (
          <span className={css.pill}>{t('proactive.presence.idleFor', { seconds: snapshot.presence.idleSeconds })}</span>
        )}
        <span className={css.pill} data-tone={gateTone}>{gateText}</span>
        {snapshot.presence.activeHoursLabel !== undefined && (
          <span className={css.pill} data-tone={snapshot.presence.withinActiveHours ? 'info' : 'held'}>
            {snapshot.presence.withinActiveHours
              ? t('proactive.presence.activeHours', { window: snapshot.presence.activeHoursLabel })
              : t('proactive.presence.outsideHours')}
          </span>
        )}
        {snapshot.presence.idleOnly && <span className={css.pill}>{t('proactive.presence.idleOnly')}</span>}
        <div className={css.quickActions}>
          <lab.Button
            size="xs"
            v="ghost"
            disabled={busy}
            icon={IconThinkOutlineRegular}
            onClick={() => { void invoke('runDreamCycle', {}, 'proactive.action.dreamDone') }}
          >
            {t('proactive.action.dream')}
          </lab.Button>
          <lab.Button
            size="xs"
            v="ghost"
            disabled={busy}
            icon={IconEnhanceOutlineRegular}
            onClick={() => { void invoke('synthesizeIcebreaker', { force: true }, 'proactive.action.synthesizeDone') }}
          >
            {t('proactive.action.synthesize')}
          </lab.Button>
        </div>
      </div>

      <div className={css.scroll}>
        {openBreakers.length > 0 && (
          <section className={css.section} aria-label={t('proactive.section.breakers')}>
            <div className={css.sectionHeader}>
              <h3 className={css.sectionTitle}>{t('proactive.section.breakers')}</h3>
              <span className={css.badge}>{openBreakers.length}</span>
            </div>
            {openBreakers.map(breaker => (
              <div key={breaker.key} className={`${css.card} ${css.breaker}`}>
                <div className={css.rowTop}>
                  <span className={css.rowTitle}>{breaker.key}</span>
                  <span className={css.rowMeta}>{t('proactive.breaker.failures', { count: breaker.consecutiveFailures })}</span>
                </div>
                {breaker.reason !== undefined && <p className={css.rowBody}>{breaker.reason}</p>}
                <div className={css.rowActions}>
                  <lab.Button
                    size="xs"
                    v="ghost"
                    disabled={busy}
                    icon={IconRefreshOutlineRegular}
                    onClick={() => { void invoke('resetCircuitBreaker', { key: breaker.key }, 'proactive.action.breakerReset') }}
                  >
                    {t('proactive.action.resetBreaker')}
                  </lab.Button>
                </div>
              </div>
            ))}
          </section>
        )}

        <section className={css.section} aria-label={t('proactive.section.digests')}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('proactive.section.digests')}</h3>
            {snapshot.digests.length > 0 && <span className={css.badge}>{snapshot.digests.length}</span>}
          </div>
          {snapshot.icebreaker !== undefined && (
            <article className={`${css.card} ${css.icebreaker}`}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>{snapshot.icebreaker.title}</span>
                <span className={css.rowMeta}>{relativeTime(t, snapshot.icebreaker.createdAt, snapshot.now)}</span>
              </div>
              <p className={css.rowBody}>{snapshot.icebreaker.summary}</p>
              {snapshot.icebreaker.highlights.length > 0 && (
                <ul className={css.highlights}>
                  {snapshot.icebreaker.highlights.map((line, index) => <li key={`${snapshot.icebreaker?.id}-${index}`}>{line}</li>)}
                </ul>
              )}
            </article>
          )}
          {snapshot.digests.length === 0 && snapshot.icebreaker === undefined && (
            <p className={css.empty}>{t('proactive.digests.empty')}</p>
          )}
          {snapshot.digests.map(item => (
            <article key={item.id} className={css.card}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>{item.title}</span>
                <span className={css.rowMeta}>{relativeTime(t, item.decidedAt, snapshot.now)}</span>
              </div>
              <p className={css.rowBody}>{item.body}</p>
              <div className={css.rowActions}>
                <lab.Button
                  size="xs"
                  v="primary"
                  disabled={busy}
                  onClick={() => { void invoke('promoteDigest', { id: item.id }, 'proactive.action.promoted') }}
                >
                  {t('proactive.action.promote')}
                </lab.Button>
                <lab.Button
                  size="xs"
                  v="ghost"
                  disabled={busy}
                  onClick={() => { void invoke('dismissDigest', { id: item.id }, 'proactive.action.dismissed') }}
                >
                  {t('proactive.action.dismiss')}
                </lab.Button>
              </div>
            </article>
          ))}
        </section>

        <section className={css.section} aria-label={t('proactive.section.tasks')}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('proactive.section.tasks')}</h3>
            {snapshot.asyncTasks.length > 0 && <span className={css.badge}>{snapshot.asyncTasks.length}</span>}
          </div>
          {snapshot.environments.map(env => (
            <article key={env.id} className={css.card}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>
                  {t('proactive.env.active', {
                    surface: t(env.surface === 'desktop' ? 'proactive.env.desktop' : 'proactive.env.browser'),
                  })}
                </span>
                <span className={css.rowMeta}>{relativeTime(t, env.startedAt, snapshot.now)}</span>
              </div>
              {onTakeControl !== undefined && (
                <div className={css.rowActions}>
                  <lab.Button
                    size="xs"
                    v="primary"
                    icon={IconBrowseOutlineRegular}
                    onClick={() => { onTakeControl({ sessionId: env.sessionId, surface: env.surface }) }}
                  >
                    {t('proactive.action.takeControl')}
                  </lab.Button>
                </div>
              )}
            </article>
          ))}
          {snapshot.asyncTasks.length === 0 && snapshot.environments.length === 0 && (
            <p className={css.empty}>{t('proactive.tasks.empty')}</p>
          )}
          {snapshot.asyncTasks.map(task => (
            <article key={task.id} className={css.card}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>{task.title}</span>
                <span className={css.rowMeta}>{t(TASK_STATE_KEY[task.state])}</span>
              </div>
              <p className={css.rowBody}>{task.checkpointSummary}</p>
              <div className={css.rowMeta}>
                <span>{t('proactive.tasks.checkpoint', { rev: task.revision })}</span>
                {task.pauseReason !== undefined && <span>{task.pauseReason}</span>}
              </div>
              {task.artifacts.length > 0 && (
                <div className={css.artifactList}>
                  {task.artifacts.map(art => (
                    <span key={art.id} className={css.artifactChip}>{art.label}</span>
                  ))}
                </div>
              )}
              <div className={css.rowActions}>
                {task.state === 'running' && (
                  <lab.Button
                    size="xs"
                    v="ghost"
                    disabled={busy}
                    icon={IconPauseOutlineRegular}
                    onClick={() => { void invoke('pauseAsyncTask', { id: task.id }, 'proactive.action.taskPaused') }}
                  >
                    {t('proactive.action.pauseTask')}
                  </lab.Button>
                )}
                {task.state === 'paused' && (
                  <lab.Button
                    size="xs"
                    v="primary"
                    disabled={busy}
                    icon={IconPlayOutlineRegular}
                    onClick={() => { void invoke('resumeAsyncTask', { id: task.id }, 'proactive.action.taskResumed') }}
                  >
                    {t('proactive.action.resumeTask')}
                  </lab.Button>
                )}
                {(task.state === 'running' || task.state === 'paused') && (
                  <lab.Button
                    size="xs"
                    v="ghost"
                    disabled={busy}
                    onClick={() => { void invoke('cancelAsyncTask', { id: task.id }, 'proactive.action.taskCancelled') }}
                  >
                    {t('proactive.action.cancelTask')}
                  </lab.Button>
                )}
                {onTakeControl !== undefined && (
                  <lab.Button
                    size="xs"
                    v="ghost"
                    icon={IconBrowseOutlineRegular}
                    onClick={() => { onTakeControl({ sessionId: task.subSessionId }) }}
                  >
                    {t('proactive.action.takeControl')}
                  </lab.Button>
                )}
              </div>
            </article>
          ))}
        </section>

        <section className={css.section} aria-label={t('proactive.section.thoughts')}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('proactive.section.thoughts')}</h3>
            {snapshot.thoughts.length > 0 && <span className={css.badge}>{snapshot.thoughts.length}</span>}
          </div>
          {snapshot.thoughts.length === 0 && <p className={css.empty}>{t('proactive.thoughts.empty')}</p>}
          {snapshot.thoughts.map(thought => (
            <article key={thought.id} className={css.card}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>{thought.topic}</span>
                <span className={css.rowMeta}>{`${Math.round(thought.effectiveScore * 100)}%`}</span>
              </div>
              <p className={css.rowBody}>{thought.summary}</p>
              {thought.suppressionReason !== undefined && <span className={css.rowMeta}>{thought.suppressionReason}</span>}
              <div className={css.rowActions}>
                <lab.Button
                  size="xs"
                  v="ghost"
                  disabled={busy}
                  onClick={() => { void invoke('promoteThought', { id: thought.id }, 'proactive.action.promoted') }}
                >
                  {t('proactive.action.promote')}
                </lab.Button>
                <lab.Button
                  size="xs"
                  v="ghost"
                  disabled={busy}
                  onClick={() => { void invoke('dismissThought', { id: thought.id }, 'proactive.action.dismissed') }}
                >
                  {t('proactive.action.dismiss')}
                </lab.Button>
              </div>
            </article>
          ))}
        </section>

        <section className={css.section} aria-label={t('proactive.section.dreamer')}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('proactive.section.dreamer')}</h3>
            {snapshot.dreamNotes.length > 0 && <span className={css.badge}>{snapshot.dreamNotes.length}</span>}
          </div>
          {snapshot.dreamNotes.length === 0 && <p className={css.empty}>{t('proactive.dreamer.empty')}</p>}
          {snapshot.dreamNotes.map(note => (
            <article key={note.id} className={css.card}>
              <div className={css.rowTop}>
                <span className={css.rowTitle}>{note.topic}</span>
                <span className={css.rowMeta}>
                  {t('proactive.dreamer.revision', { rev: note.revision })}
                  {note.consumed ? ` · ${t('proactive.dreamer.consumed')}` : ''}
                </span>
              </div>
              <p className={css.rowBody}>{note.summary}</p>
            </article>
          ))}
        </section>

        <section className={css.section} aria-label={t('proactive.section.ticks')}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('proactive.section.ticks')}</h3>
            {snapshot.foldedTicks.length > 0 && <span className={css.badge}>{snapshot.foldedTicks.length}</span>}
          </div>
          {snapshot.foldedTicks.length === 0 && <p className={css.empty}>{t('proactive.ticks.empty')}</p>}
          {snapshot.foldedTicks.slice(0, 8).map(entry => (
            entry.kind === 'silent-run'
              ? (
                <div key={entry.id} className={`${css.tickRow} ${css.tickSilent}`} data-folded-silent="">
                  <span>{t('proactive.ticks.silentRun', { count: entry.count })}</span>
                  <span>{relativeTime(t, entry.toAt, snapshot.now)}</span>
                </div>
              )
              : (
                <div key={entry.id} className={css.tickRow}>
                  <span>{`${entry.state} · ${entry.reason}`}</span>
                  <span>{relativeTime(t, entry.at, snapshot.now)}</span>
                </div>
              )
          ))}
        </section>
      </div>

      {feedback !== null && (
        <div className={css.notice} data-tone={feedback.tone} role="status">{feedback.text}</div>
      )}
    </section>
  )
}
