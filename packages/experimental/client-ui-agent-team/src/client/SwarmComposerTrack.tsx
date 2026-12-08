/**
 * Paseo-inspired collapsible Subagents & Parallel Worktrees Track registered on
 * `conversation.composer.dock`. Stays completely hidden (`null`) when idle and
 * surfaces compact live pills whenever delegated subagents or parallel workspace
 * runs are active or awaiting review.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/client/SwarmComposerTrack
 */

import { useMemo, useState } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { NS } from './locales.ts'
import type { HarnessFleetRunRecord, HarnessFleetState } from './harness-fleet-store.ts'
import css from './SwarmWorkbench.module.css'

/** Services injected into {@link SwarmComposerTrack}. */
export interface SwarmComposerTrackInjected {
  /** Open one delegated child or durable harness Session in the main conversation view. */
  readonly openSession: (targetSessionId: SessionId, parentSessionId?: SessionId) => void
  /** Open the Multi-Agent Engine Orchestrator (`harnessFleet`) panel. */
  readonly openFleet: () => void
  /** Reactive Harness Fleet store bound into `useHarnessFleet`. */
  readonly hooks: {
    readonly harnessFleet: ObservableSnapshot<HarnessFleetState>
  }
}

/** Complete props of {@link SwarmComposerTrack}. */
export type SwarmComposerTrackProps =
  Pick<PropsRuntime<'conversation.composer.dock'>, 'sessionId' | 'useSessionStatus' | 'useProjection'>
  & Omit<SwarmComposerTrackInjected, 'hooks'>
  & {
    readonly useHarnessFleet: <T>(select: (state: HarnessFleetState) => T, equals?: (a: T, b: T) => boolean) => T
  }
  & PropsLocale<typeof NS>

interface TrackPillItem {
  readonly id: string
  readonly name: string
  readonly state: 'working' | 'review' | 'done' | 'failed'
  readonly insertions?: number | undefined
  readonly deletions?: number | undefined
  readonly targetSessionId?: SessionId | undefined
  readonly parentSessionId?: SessionId | undefined
}

function isTrackRelevantRun(run: HarnessFleetRunRecord): boolean {
  if (run.status === 'queued' || run.status === 'running' || run.status === 'paused') return true
  if (run.status === 'completed' && run.worktreePath !== undefined && run.worktreeResolution === undefined) return true
  return false
}

function pillDotClass(state: TrackPillItem['state']): string {
  switch (state) {
    case 'working': return `${css.statusDot} ${css.statusDotRunning}`
    case 'review': return `${css.statusDot} ${css.statusDotWaiting}`
    case 'done': return `${css.statusDot} ${css.statusDotDone}`
    case 'failed': return `${css.statusDot} ${css.statusDotError}`
  }
}

/**
 * Lightweight collapsible Subagents / Parallel Worktrees Track rendered in
 * `conversation.composer.dock`. Renders `null` when no subagents or parallel
 * workspace runs are active.
 * @param props - Session runtime hooks, Harness Fleet store hook, navigation callbacks, and translator.
 * @returns Collapsible live pill track, or `null` when idle.
 */
export function SwarmComposerTrack({
  sessionId,
  useSessionStatus,
  useProjection,
  useHarnessFleet,
  openSession,
  openFleet,
  t,
}: SwarmComposerTrackProps) {
  const [collapsed, setCollapsed] = useState(false)

  const team = useProjection('agentTeam', entry => entry)
  const fleetSlice = useHarnessFleet(
    state => ({
      runs: state.runs,
      harnesses: state.harnesses,
      diffsByRunId: state.diffsByRunId,
    }),
    shallowEqual,
  )

  const teammateIds = useMemo(
    () => (team?.members ?? []).filter(member => member.id !== sessionId).map(member => member.id),
    [team, sessionId],
  )
  const liveRunningById = useSessionStatus(
    (statusMap) => {
      const out: Record<string, boolean> = {}
      for (const id of teammateIds) {
        const running = statusMap.get(id)?.running
        if (running !== undefined) out[id] = running
      }
      return out
    },
    shallowEqual,
  )

  const items = useMemo<readonly TrackPillItem[]>(() => {
    const out: TrackPillItem[] = []
    const seenSessionIds = new Set<string>()
    const engineNames = new Map(fleetSlice.harnesses.map(h => [h.id, h.displayName]))

    // 1. Active / review-ready parallel workspace runs from Harness Fleet.
    for (const run of fleetSlice.runs) {
      if (!isTrackRelevantRun(run)) continue
      const diff = fleetSlice.diffsByRunId[run.runId] ?? run.diff
      const state: TrackPillItem['state'] = run.status === 'failed'
        ? 'failed'
        : run.status === 'completed'
          ? 'review'
          : 'working'
      if (run.sessionId !== undefined) seenSessionIds.add(run.sessionId)
      out.push({
        id: `fleet:${run.runId}`,
        name: engineNames.get(run.harnessId) ?? run.harnessId,
        state,
        ...(diff !== undefined && (diff.insertions > 0 || diff.deletions > 0)
          ? { insertions: diff.insertions, deletions: diff.deletions }
          : {}),
        ...(run.sessionId === undefined ? {} : { targetSessionId: run.sessionId as SessionId }),
      })
    }

    // 2. Delegated subagents active inside the current session.
    const teamMembers = (team?.members ?? []).filter(member => member.id !== sessionId)
    const hasActiveSubagent = teamMembers.some(
      member => (liveRunningById[member.id] ?? false) || member.phase === 'provisioning',
    )
    if (hasActiveSubagent) {
      for (const member of teamMembers) {
        if (seenSessionIds.has(member.id)) continue
        const isRunning = (liveRunningById[member.id] ?? false) || member.phase === 'provisioning'
        const state: TrackPillItem['state'] = member.phase === 'failed'
          ? 'failed'
          : isRunning
            ? 'working'
            : 'done'
        out.push({
          id: `subagent:${member.id}`,
          name: member.name,
          state,
          targetSessionId: member.id,
          parentSessionId: sessionId,
        })
      }
    }

    return out
  }, [fleetSlice, team, sessionId, liveRunningById])

  if (items.length === 0) return null

  const activeCount = items.filter(item => item.state === 'working').length

  return (
    <div className={css.hfComposerTrack} data-composer-subagents-track="true">
      <button
        type="button"
        className={css.hfTrackToggle}
        aria-expanded={!collapsed}
        aria-label={t(collapsed ? 'track.expand' : 'track.collapse')}
        data-track-toggle="true"
        onClick={() => { setCollapsed(current => !current) }}
      >
        <span
          className={activeCount > 0 ? `${css.statusDot} ${css.statusDotRunning}` : `${css.statusDot} ${css.statusDotWaiting}`}
          aria-hidden="true"
        />
        <span>{t('track.title')}</span>
        {activeCount > 0 && (
          <span className={css.muted}>
            {t('track.runningCount', { count: String(activeCount) })}
          </span>
        )}
      </button>

      {!collapsed && (
        <div className={css.hfTrackPills} data-track-pills="true">
          {items.map((item) => {
            const hasDiff = item.insertions !== undefined || item.deletions !== undefined
            const statusText = item.state === 'working'
              ? t('track.working')
              : item.state === 'review'
                ? t('track.review')
                : item.state === 'failed'
                  ? t('track.failed')
                  : t('track.done')
            return (
              <button
                key={item.id}
                type="button"
                className={css.hfTrackPill}
                data-track-pill={item.id}
                data-track-state={item.state}
                onClick={() => {
                  if (item.targetSessionId !== undefined) {
                    openSession(item.targetSessionId, item.parentSessionId)
                  } else {
                    openFleet()
                  }
                }}
              >
                <span className={pillDotClass(item.state)} aria-hidden="true" />
                <span className={css.hfTrackPillName}>{item.name}</span>
                {hasDiff
                  ? (
                    <span className={css.mono}>
                      <span className={css.hfDiffAdd}>+{item.insertions ?? 0}</span>
                      {' '}
                      <span className={css.hfDiffDel}>-{item.deletions ?? 0}</span>
                    </span>
                  )
                  : <span className={css.muted}>{statusText}</span>}
              </button>
            )
          })}
          <button
            type="button"
            className={css.hfTrackFleetLink}
            data-track-open-fleet="true"
            onClick={openFleet}
          >
            {t('track.openFleet')}
          </button>
        </div>
      )}
    </div>
  )
}
