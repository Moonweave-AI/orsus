/**
 * Collapsible Subagents Track registered on
 * `conversation.input.dock`. Stays completely hidden (`null`) when idle and
 * surfaces compact live pills whenever delegated subagents are active. CLI workers
 * have their own dock.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/client/SwarmComposerTrack
 */

import { useMemo, useState } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { shallowEqual } from '@moonweaveai/orsus-client-store'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { NS } from './locales.ts'
import css from './SwarmComposerTrack.module.css'

/** Services injected into {@link SwarmComposerTrack}. */
export interface SwarmComposerTrackInjected {
  /** Open one delegated child or durable harness Session in the main conversation view. */
  readonly openSession: (targetSessionId: SessionId, parentSessionId?: SessionId) => void
}

/** Complete props of {@link SwarmComposerTrack}. */
export type SwarmComposerTrackProps =
  Pick<PropsRuntime<'conversation.input.dock'>, 'sessionId' | 'useSessionStatus' | 'useProjection'>
  & SwarmComposerTrackInjected
  & PropsLocale<typeof NS>

interface TrackPillItem {
  readonly id: string
  readonly name: string
  readonly state: 'working' | 'done' | 'failed'
  readonly targetSessionId: SessionId
  readonly parentSessionId?: SessionId | undefined
}

function pillDotClass(state: TrackPillItem['state']): string {
  switch (state) {
    case 'working': return `${css.statusDot} ${css.statusDotRunning}`
    case 'done': return `${css.statusDot} ${css.statusDotDone}`
    case 'failed': return `${css.statusDot} ${css.statusDotError}`
  }
}

/**
 * Lightweight collapsible Subagents Track rendered in
 * `conversation.input.dock`. Renders `null` when no subagents are active.
 * @param props - Session runtime hooks, navigation callbacks, and translator.
 * @returns Collapsible live pill track, or `null` when idle.
 */
export function SwarmComposerTrack({
  sessionId,
  useSessionStatus,
  useProjection,
  openSession,
  t,
}: SwarmComposerTrackProps) {
  const [collapsed, setCollapsed] = useState(false)

  const team = useProjection('agentTeam', entry => entry)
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
    // 2. Delegated subagents active inside the current session.
    const teamMembers = (team?.members ?? []).filter(member => member.id !== sessionId)
    const hasActiveSubagent = teamMembers.some(
      member => (liveRunningById[member.id] ?? false) || member.phase === 'provisioning',
    )
    if (hasActiveSubagent) {
      for (const member of teamMembers) {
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
  }, [team, sessionId, liveRunningById])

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
            const statusText = t(`track.${item.state}`)
            return (
              <button
                key={item.id}
                type="button"
                className={css.hfTrackPill}
                data-track-pill={item.id}
                data-track-state={item.state}
                onClick={() => {
                  openSession(item.targetSessionId, item.parentSessionId)
                }}
              >
                <span className={pillDotClass(item.state)} aria-hidden="true" />
                <span className={css.hfTrackPillName}>{item.name}</span>
                <span className={css.muted}>{statusText}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
