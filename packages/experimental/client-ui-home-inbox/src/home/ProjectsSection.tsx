/**
 * `'Your projects'` section: renders up to three project cards with progress, expected mark, health, and next milestone,
 * or a create-project invitation card when none exist.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/ProjectsSection
 */

import { useState, type ReactNode } from 'react'
import {
  AvatarStack, Button, Dialog, Figure, IconFolderKanbanOutlineRegular, IconPlusOutlineRegular,
  IconTile, IconUsersOutlineRegular, Input, ProgressTrack, Skeleton,
} from '@moonweaveai/orsus-client-ui-primitives'
import { IconCreditCard, IconRocket } from './icons.tsx'
import type { HomeTranslate } from './model.ts'
import type { HomeProjectCard } from './workspace-types.ts'
import css from './Home.module.css'

function projectGlyph(kind: HomeProjectCard['iconKind']): ReactNode {
  switch (kind) {
    case 'rocket': return <IconRocket size={16} />
    case 'finance': return <IconCreditCard size={16} />
    case 'users': return <IconUsersOutlineRegular size={16} />
    case 'folder': return <IconFolderKanbanOutlineRegular size={16} />
  }
}

/** Props of {@link ProjectsSection}. */
export interface ProjectsSectionProps {
  readonly t: HomeTranslate
  readonly loading: boolean
  readonly cards: readonly HomeProjectCard[]
  readonly locked?: string | undefined
  readonly onOpenProjects?: ((id?: string) => void) | undefined
  readonly onCreateProject?: ((name: string) => Promise<string | undefined>) | undefined
}

/**
 * Render `'Your projects'` as three cards, or an invitation to create a project when none exist.
 * @param props - project cards, loading state, and navigation/create callbacks.
 * @returns the section element.
 */
export function ProjectsSection({
  t, loading, cards, locked, onOpenProjects, onCreateProject,
}: ProjectsSectionProps): ReactNode {
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleCreate = async (): Promise<void> => {
    const clean = draftName.trim()
    if (clean === '' || onCreateProject === undefined || submitting) return
    setSubmitting(true)
    try {
      const id = await onCreateProject(clean)
      if (id !== undefined) {
        setDraftName('')
        setCreating(false)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className={css.secFull} aria-labelledby="home-projects">
      <div className={css.secH}>
        <h2 id="home-projects" className={css.heading}>{t('projects.title')}</h2>
        <span className={css.grow} />
        {onOpenProjects !== undefined && cards.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => { onOpenProjects() }}>{t('projects.all')}</Button>
        )}
      </div>

      {loading && (
        <div className={css.projectsGrid} aria-label={t('loading')}>
          <Skeleton height={116} width="100%" />
          <Skeleton height={116} width="100%" />
          <Skeleton height={116} width="100%" />
        </div>
      )}

      {!loading && cards.length > 0 && (
        <div className={css.projectsGrid}>
          {cards.map((card) => {
            const share = card.tasks === undefined ? undefined : card.tasks.done / card.tasks.total
            const dotTone = card.health === 'off' ? 'danger' : card.health === 'risk' ? 'warning' : card.health === 'on' ? 'success' : undefined
            const statusText = card.lateDays > 0 && card.health !== 'on'
              ? t('projects.health.lateDays', { count: card.lateDays })
              : card.health === 'off' ? t('projects.health.off')
                : card.health === 'risk' ? t('projects.health.risk')
                  : card.expected !== undefined && share !== undefined && share > card.expected + 0.04
                    ? t('projects.health.ahead') : card.health === 'on' ? t('projects.health.on') : t('projects.health.none')

            return (
              <button key={card.id} type="button" className={css.projectCard}
                disabled={onOpenProjects === undefined} onClick={() => { onOpenProjects?.(card.id) }}>
                <span className={css.projectTop}>
                  <IconTile hue={card.hue} size={36} icon={projectGlyph(card.iconKind)} />
                  <b className={`${css.projectName} ${css.trunc}`}>{card.name}</b>
                  <span className={css.grow} />
                  {card.team.length > 0 && <AvatarStack people={card.team} max={3} size={20} />}
                </span>
                {share === undefined || card.tasks === undefined
                  ? <span className={`${css.caption} ${css.c3} ${css.projectMid}`}>{t('projects.noTasks')}</span>
                  : (
                    <>
                      <span className={css.projectFigure}>
                        <Figure parts={[{ value: String(Math.round(share * 100)), unit: '%' }]} size="md" />
                        <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{t('projects.tasksDone', { done: card.tasks.done, total: card.tasks.total })}</span>
                      </span>
                      <ProgressTrack value={share}
                        expected={card.expected !== undefined && card.expected > 0.02 ? card.expected : undefined}
                        label={t('projects.progressAria', { name: card.name })} />
                    </>
                  )}
                <span className={css.projectBot}>
                  <span className={css.st} data-v={dotTone}>{statusText}</span>
                  <span className={css.grow} />
                  {card.nextLabel !== undefined && (
                    <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{card.nextLabel}</span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {!loading && cards.length === 0 && (
        <div className={css.caughtUpCard}>
          <IconTile hue="orange" size={36} icon={<IconRocket size={20} />} />
          <div className={`${css.col} ${css.grow}`}>
            <span className={`${css.ui} ${css.c1}`}>{t('projects.emptyTitle')}</span>
            <span className={`${css.uiReg} ${css.c3}`}>{t('projects.emptyDesc')}</span>
          </div>
          <Button size="sm" variant="secondary" icon={<IconPlusOutlineRegular size={14} />}
            disabled={locked !== undefined || (onCreateProject === undefined && onOpenProjects === undefined)}
            title={locked}
            onClick={() => { if (onCreateProject !== undefined) setCreating(true); else onOpenProjects?.() }}>
            {t('projects.emptyCta')}
          </Button>
        </div>
      )}

      {creating && (
        <Dialog onClose={() => { setCreating(false) }} title={t('projects.createTitle')}
          closeLabel={t('customize.close')} size="sm"
          footer={(
            <>
              <Button variant="ghost" size="md" onClick={() => { setCreating(false) }}>{t('projects.createCancel')}</Button>
              <Button variant="primary" size="md" disabled={draftName.trim() === '' || submitting}
                onClick={() => { void handleCreate() }}>
                {t('projects.createConfirm')}
              </Button>
            </>
          )}>
          <form onSubmit={(e) => { e.preventDefault(); void handleCreate() }}>
            <Input value={draftName} onChange={(e) => { setDraftName(e.target.value) }}
              placeholder={t('projects.createPlaceholder')} aria-label={t('projects.createTitle')} autoFocus />
          </form>
        </Dialog>
      )}
    </section>
  )
}
