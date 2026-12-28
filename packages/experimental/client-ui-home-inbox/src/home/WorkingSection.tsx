/**
 * `'Working now'` section: one live row per working agent (figure, what it does now, where, since when),
 * free agents footer with `'Give work'`, and `'Meet the agents'` invitation when idle or empty.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/WorkingSection
 */

import type { ReactNode } from 'react'
import {
  Button, CliMark, IconAgentPresetOutlineRegular, IconPlusOutlineRegular, IconTile, SkeletonRows, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { HomeTranslate } from './model.ts'
import {
  elapsedWorkText, type HomeAgentSummary, type WorkingAgentRow,
} from './workspace-data.ts'
import css from './Home.module.css'

/** Props of {@link WorkingSection}. */
export interface WorkingSectionProps {
  readonly t: HomeTranslate
  readonly loading: boolean
  readonly fresh: boolean
  readonly now: number
  readonly workingAgents: readonly WorkingAgentRow[]
  readonly freeAgents: readonly HomeAgentSummary[]
  readonly locked?: string | undefined
  readonly onOpenAgents?: (() => void) | undefined
  readonly onOpenWorkingAgent?: ((agent: WorkingAgentRow) => void) | undefined
  readonly onGiveWork: (agentId: string) => void
}

function freeAgentsSentence(t: HomeTranslate, freeAgents: readonly HomeAgentSummary[]): string {
  const first = freeAgents[0]?.name ?? ''
  const second = freeAgents[1]?.name ?? ''
  if (freeAgents.length === 1) return t('working.freeOne', { first })
  if (freeAgents.length === 2) return t('working.freeTwo', { first, second })
  return t('working.freeMany', { first, second, count: freeAgents.length - 2 })
}

function FreeAgentsRow({
  t, freeAgents, showAvatars, locked, onGiveWork,
}: {
  readonly t: HomeTranslate
  readonly freeAgents: readonly HomeAgentSummary[]
  readonly showAvatars: boolean
  readonly locked?: string | undefined
  readonly onGiveWork: (agentId: string) => void
}): ReactNode {
  return (
    <div className={css.freeRow}>
      {showAvatars && (
        <span className={css.freeAvatars}>
          {freeAgents.slice(0, 3).map(agent => (
            agent.harnessId !== undefined
              ? <CliMark key={agent.id} id={agent.harnessId} size={20} />
              : <kit.PersonAvatar key={agent.id} id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={22} />
          ))}
        </span>
      )}
      {showAvatars && <span className={`${css.uiReg} ${css.c3}`}>{freeAgentsSentence(t, freeAgents)}</span>}
      <span className={css.grow} />
      <Button
        size="sm"
        variant="secondary"
        icon={<IconPlusOutlineRegular size={14} />}
        disabled={locked !== undefined}
        title={locked}
        onClick={() => { const target = freeAgents[0]; if (target !== undefined) onGiveWork(target.id) }}
      >
        {t('working.giveWork')}
      </Button>
    </div>
  )
}

/**
 * Render `'Working now'` or `'Meet the agents'` when no agent is actively running.
 * @param props - working agents, free agents, clock, and navigation/give-work callbacks.
 * @returns the section element.
 */
export function WorkingSection({
  t, loading, fresh, now, workingAgents, freeAgents, locked, onOpenAgents, onOpenWorkingAgent, onGiveWork,
}: WorkingSectionProps): ReactNode {
  const showMeetLayout = !loading && workingAgents.length === 0 && fresh
  const headingLabel = t(showMeetLayout ? 'working.meetTitle' : !loading && workingAgents.length === 0 && freeAgents.length > 0 ? 'working.freeTitle' : 'working.title')

  return (
    <section className={showMeetLayout ? css.secFull : css.sec} aria-labelledby="home-working">
      <div className={css.secH}>
        <h2 id="home-working" className={css.heading}>{headingLabel}</h2>
        {!loading && workingAgents.length > 0 && (
          <span className={`${css.secCount} ${css.tnum}`}>{workingAgents.length}</span>
        )}
        <span className={css.grow} />
        {onOpenAgents !== undefined && (
          <Button variant="ghost" size="sm" onClick={onOpenAgents}>
            {t(workingAgents.length > 0 ? 'working.seeAll' : 'working.allAgents')}
          </Button>
        )}
      </div>

      {loading && <SkeletonRows rows={3} avatar label={t('loading')} />}

      {!loading && workingAgents.length > 0 && (
        <div className={css.workList} role="list">
          {workingAgents.map((agent) => {
            const elapsed = elapsedWorkText(t, agent.startedAt, now)
            const detail = agent.where !== undefined ? `${agent.what} · ${agent.where}` : agent.what
            return (
              <button
                key={agent.id}
                type="button"
                role="listitem"
                className={css.workRow}
                onClick={() => {
                  if (onOpenWorkingAgent !== undefined) onOpenWorkingAgent(agent)
                  else onOpenAgents?.()
                }}
              >
                {agent.harnessId !== undefined
                  ? <CliMark id={agent.harnessId} size={28} />
                  : <kit.PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={32} presence />}
                <span className={css.workBody}>
                  <span className={css.workNameRow}>
                    <b className={css.workName}>{agent.name}</b>
                    {elapsed !== '' && <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{elapsed}</span>}
                  </span>
                  <span className={css.workDesc}>{detail}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {!loading && workingAgents.length > 0 && freeAgents.length > 0 && (
        <FreeAgentsRow t={t} freeAgents={freeAgents} showAvatars locked={locked} onGiveWork={onGiveWork} />
      )}

      {!loading && workingAgents.length === 0 && freeAgents.length > 0 && (
        <>
          <div className={showMeetLayout ? css.setupGrid : css.workList} role="list">
            {freeAgents.slice(0, 3).map(agent => (
              <button
                key={agent.id}
                type="button"
                role="listitem"
                className={css.meetRow}
                disabled={locked !== undefined}
                title={locked}
                onClick={() => { onGiveWork(agent.id) }}
              >
                {agent.harnessId !== undefined
                  ? <CliMark id={agent.harnessId} size={30} />
                  : <kit.PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={36} />}
                <span className={css.workBody}>
                  <b className={css.workName}>{agent.name}</b>
                  <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{agent.role ?? t('working.idleRole')}</span>
                </span>
              </button>
            ))}
          </div>
          {!showMeetLayout && (
            <FreeAgentsRow t={t} freeAgents={freeAgents} showAvatars={false} locked={locked} onGiveWork={onGiveWork} />
          )}
        </>
      )}

      {!loading && workingAgents.length === 0 && freeAgents.length === 0 && (
        <div className={css.caughtUpCard}>
          <IconTile hue="indigo" size={36} icon={<IconAgentPresetOutlineRegular size={20} />} />
          <div className={`${css.col} ${css.grow}`}>
            <span className={`${css.ui} ${css.c1}`}>{t('working.emptyTitle')}</span>
            <span className={`${css.uiReg} ${css.c3}`}>{t('working.emptyDesc')}</span>
          </div>
          {onOpenAgents !== undefined && (
            <Button size="sm" variant="secondary" onClick={onOpenAgents}>{t('working.emptyCta')}</Button>
          )}
        </div>
      )}
    </section>
  )
}
