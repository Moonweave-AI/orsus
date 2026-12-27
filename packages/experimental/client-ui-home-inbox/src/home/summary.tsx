/**
 * Home greeting header and deterministic 2–3 sentence written summary with interactive links to projects, sessions, and agents.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/summary
 */

import type { ReactNode } from 'react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import {
  IconGoalOutlineRegular, IconPersonalizationOutlineRegular, Skeleton, kit,
  formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import { SenderMark } from '../sender.tsx'
import type { HomeFields } from './entity.ts'
import { IconMessageCircle, IconRocket } from './icons.tsx'
import { actorNameOf, greetingKey, type HomeTranslate } from './model.ts'
import type { HomeLiveSnapshot } from './workspace-data.ts'
import css from './Home.module.css'

/** Props of {@link HomeHeroSummary}. */
export interface HomeHeroSummaryProps {
  readonly t: HomeTranslate
  readonly loading: boolean
  readonly home: HomeFields | undefined
  readonly live: HomeLiveSnapshot
  readonly hour: number
  readonly locked?: string | undefined
  /** Whether the 44px shell topbar already mounts the Customize button. */
  readonly topbarMounted?: boolean | undefined
  readonly onOpenCustomize: () => void
  readonly onOpenInbox?: (() => void) | undefined
  readonly onOpenProjects?: ((id?: string) => void) | undefined
  readonly onOpenGoals?: ((id?: string) => void) | undefined
  readonly onOpenCalendar?: (() => void) | undefined
  readonly onOpenAgent?: ((agentId: string, sessionId?: string) => void) | undefined
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  readonly onOpenItem: (id: string) => void
  readonly resolveNeedTitle: (need: HomeFields['needs'][number]) => string
}

/**
 * Render an inline entity link pill inside the written summary paragraph.
 * @param props - leading icon/avatar, label, and click callback.
 * @returns a semantic button styled as an inline entity link, or bold inline span when no navigation is wired.
 */
function InlineEntityLink({
  icon, label, onClick,
}: {
  readonly icon?: ReactNode
  readonly label: string
  readonly onClick?: (() => void) | undefined
}): ReactNode {
  if (onClick === undefined) {
    return <span className={css.entitySpan}>{icon}{label}</span>
  }
  return (
    <button type="button" className={css.entityLink} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  )
}

/**
 * Render the greeting heading and 2–3 sentence written summary derived purely from live workspace data.
 * @param props - home data, derived live snapshot, and navigation callbacks.
 * @returns the greeting header block.
 */
export function HomeHeroSummary({
  t, loading, home, live, hour, locked, topbarMounted, onOpenCustomize,
  onOpenInbox, onOpenProjects, onOpenGoals, onOpenCalendar, onOpenAgent, onOpenSession, onOpenItem, resolveNeedTitle,
}: HomeHeroSummaryProps): ReactNode {
  const viewerName = home?.viewerName.trim() ?? ''
  const heading = (() => {
    if (live.isFreshWorkspace) {
      return viewerName === '' ? t('greeting.welcome.noName') : t('greeting.welcome', { name: viewerName })
    }
    const key = greetingKey(hour)
    return viewerName === '' ? t(`${key}.noName`) : t(key, { name: viewerName })
  })()

  const sentences: ReactNode[] = []
  if (home !== undefined && !live.isFreshWorkspace) {
    // Sentence 1: Waiting item, working agent, or completed away run.
    const topNeed = home.needs[0]
    const firstWorker = live.workingAgents[0]
    const firstAway = home.away?.[0]
    if (topNeed !== undefined) {
      const cleanTitle = stripEntityRefLinksToText(resolveNeedTitle(topNeed))
      const actorLabel = actorNameOf(t, topNeed.from)
      const actorAvatar = <SenderMark id={topNeed.from.id} kind={topNeed.from.kind} name={actorLabel} size={16} />
      const actorAction = topNeed.from.kind === 'agent' && topNeed.from.id !== 'session' && onOpenAgent !== undefined
        ? () => { onOpenAgent(topNeed.from.id, topNeed.sessionId) }
        : () => { onOpenItem(topNeed.id) }
      if (home.needsCount > 1) {
        sentences.push(
          <span key="s1">
            {t('summary.needMany.pre')}
            <InlineEntityLink icon={actorAvatar} label={actorLabel} onClick={actorAction} />
            {t('summary.needMany.mid', { title: cleanTitle })}
            <InlineEntityLink label={t('summary.needMany.link', { count: home.needsCount - 1 })} onClick={onOpenInbox} />
            {t('summary.needMany.post')}
          </span>,
        )
      } else {
        sentences.push(
          <span key="s1">
            {t('summary.needOne.pre')}
            <InlineEntityLink icon={actorAvatar} label={actorLabel} onClick={actorAction} />
            {t('summary.needOne.mid', { title: cleanTitle })}
          </span>,
        )
      }
    } else if (firstWorker !== undefined) {
      const avatar = <kit.PersonAvatar id={firstWorker.id} kind="agent" name={firstWorker.name} avatar={firstWorker.avatar} size={16} />
      const openWorker = onOpenAgent === undefined ? undefined : () => { onOpenAgent(firstWorker.id, firstWorker.sessionId) }
      if (live.workingAgents.length > 1) {
        sentences.push(
          <span key="s1">
            {t('summary.workMany.pre')}
            <InlineEntityLink icon={avatar} label={firstWorker.name} onClick={openWorker} />
            {t('summary.workMany.mid', { count: live.workingAgents.length - 1 })}
          </span>,
        )
      } else {
        const targetAction = firstWorker.sessionId !== undefined && onOpenSession !== undefined
          ? () => { onOpenSession(firstWorker.sessionId as string) }
          : openWorker
        sentences.push(
          <span key="s1">
            {t('summary.workOne.pre')}
            <InlineEntityLink icon={avatar} label={firstWorker.name} onClick={openWorker} />
            {t('summary.workOne.mid')}
            <InlineEntityLink label={firstWorker.what} onClick={targetAction} />
            {t('summary.workOne.post')}
          </span>,
        )
      }
    } else if (firstAway !== undefined && firstAway.who !== undefined) {
      const avatar = <kit.PersonAvatar id={firstAway.who.id} kind={firstAway.who.kind} name={firstAway.who.name || formatUiPrimitiveText(firstAway.who.kind === 'agent' ? 'gone.agent' : 'gone.person')} size={16} />
      sentences.push(
        <span key="s1">
          {t('summary.awayOne.pre')}
          <InlineEntityLink icon={avatar} label={firstAway.who.name || formatUiPrimitiveText(firstAway.who.kind === 'agent' ? 'gone.agent' : 'gone.person')}
            onClick={onOpenAgent === undefined ? undefined : () => { onOpenAgent(firstAway.who?.id ?? '') }} />
          {t('summary.awayOne.mid', { title: firstAway.title })}
        </span>,
      )
    }

    // Sentence 2: Highlighted active project.
    const featuredProject = live.projectCards[0]
    if (featuredProject !== undefined) {
      const pct = featuredProject.tasks === undefined ? 0 : Math.round(featuredProject.tasks.done / featuredProject.tasks.total * 100)
      const projLink = (
        <InlineEntityLink icon={<IconRocket size={14} />} label={featuredProject.name}
          onClick={onOpenProjects === undefined ? undefined : () => { onOpenProjects(featuredProject.id) }} />
      )
      if (pct > 0 && (featuredProject.health === 'risk' || featuredProject.health === 'off')) {
        sentences.push(<span key="s2">{t('summary.projectRisk.pre')}{projLink}{t('summary.projectRisk.mid', { pct })}</span>)
      } else if (pct > 0) {
        sentences.push(<span key="s2">{t('summary.projectOn.pre')}{projLink}{t('summary.projectOn.mid', { pct })}</span>)
      } else {
        sentences.push(<span key="s2">{t('summary.projectActive.pre')}{projLink}{t('summary.projectActive.mid')}</span>)
      }
    }

    // Sentence 3: Active goal, recent session, or today's schedule count.
    const topGoal = live.goals[0]
    const recentSession = live.pickupCards.find(c => c.kind === 'session' && c.target.type === 'session')
    const blocksCount = live.dayRibbon.events.length + live.dayRibbon.runs.length
    const tasksCount = home.today.filter(r => r.type === 'task' && !r.done).length
    if (topGoal !== undefined) {
      sentences.push(
        <span key="s3">
          {t('summary.goal.pre')}
          <InlineEntityLink icon={<IconGoalOutlineRegular size={14} />} label={topGoal.title}
            onClick={onOpenGoals === undefined ? undefined : () => { onOpenGoals(topGoal.id) }} />
          {t('summary.goal.mid', { pct: topGoal.progressPct })}
        </span>,
      )
    } else if (recentSession !== undefined && recentSession.target.type === 'session') {
      const sid = recentSession.target.sessionId
      sentences.push(
        <span key="s3">
          {t('summary.session.pre')}
          <InlineEntityLink icon={<IconMessageCircle size={14} />} label={recentSession.title}
            onClick={onOpenSession === undefined ? undefined : () => { onOpenSession(sid) }} />
          {t('summary.session.post')}
        </span>,
      )
    } else if (blocksCount > 0 && tasksCount > 0) {
      sentences.push(
        <span key="s3">
          <InlineEntityLink label={t('summary.todayBoth', { blocks: blocksCount, tasks: tasksCount })} onClick={onOpenCalendar} />
        </span>,
      )
    } else if (blocksCount > 0) {
      sentences.push(<span key="s3">{t('summary.todayBlocks', { blocks: blocksCount })}</span>)
    } else if (tasksCount > 0) {
      sentences.push(<span key="s3">{t('summary.todayTasks', { tasks: tasksCount })}</span>)
    }

    if (sentences.length === 0) {
      sentences.push(<span key="calm">{t('summary.calm')}</span>)
    }
  }

  return (
    <header className={css.greet}>
      <div className={css.greetText}>
        <h1 className={css.heroTitle}>{heading}</h1>
        {loading ? (
          <div className={css.briefSkeleton} aria-label={t('loading')}>
            <Skeleton height={16} width="84%" />
            <Skeleton height={16} width="58%" />
          </div>
        ) : (
          <p className={css.brief}>
            {live.isFreshWorkspace
              ? t('summary.welcome')
              : sentences.map((node, index) => <span key={index}>{index > 0 ? ' ' : ''}{node}</span>)}
          </p>
        )}
      </div>
      {topbarMounted !== true && (
        <div className={css.greetActions}>
          <kit.IconButton
            icon={IconPersonalizationOutlineRegular}
            label={t('customize')}
            onClick={onOpenCustomize}
            disabled={home === undefined || locked !== undefined}
          />
        </div>
      )}
    </header>
  )
}
