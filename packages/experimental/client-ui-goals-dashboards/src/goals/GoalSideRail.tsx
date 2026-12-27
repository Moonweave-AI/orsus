/** Right facts rail of the Goal detail page: side facts, What moves it (linked projects & tasks), and agent card. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconPlusOutlineRegular, isComposingKey, PropertyPill,
  QuietField, Tag, TaskStatusIcon, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { GoalFields, GoalHealth } from './entity.ts'
import {
  HealthBadge, ProjectGlyph,
  type GoalPeekOps, type GoalProjectInfo, type GoalTaskInfo,
} from './GoalParts.tsx'
import { IconLink, IconZap } from './icons.tsx'
import {
  agoText, daysLeftText, goalDate, goalHealth, isoDateOf,
  type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** Props of {@link GoalSideRail}. */
export interface GoalSideRailProps {
  readonly t: GoalsTranslate
  readonly goal: GoalFields & { readonly id: string }
  readonly now: number
  readonly readOnly: boolean
  readonly people: readonly GoalPersonOption[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly projects: readonly GoalProjectInfo[]
  readonly tasks: readonly GoalTaskInfo[]
  readonly agentCard?: { readonly agent: GoalPersonOption; readonly label: string; readonly onRun: () => void } | undefined
  readonly onOpenProject?: ((projectId: string) => void) | undefined
  readonly ops: GoalPeekOps
}

/**
 * Render the right column of the Goal detail page: property grid, linked projects and tasks, and agent card.
 * @param props - goal record, lookups, permissions, and callbacks.
 * @returns aside rail element.
 */
export function GoalSideRail({
  t, goal, now, readOnly, people, personOf, nameOf, projects, tasks, agentCard, onOpenProject, ops,
}: GoalSideRailProps): ReactNode {
  const [projectQuery, setProjectQuery] = useState('')
  useEffect(() => { setProjectQuery('') }, [goal.id])

  const h = goalHealth(goal)
  const owner = personOf(goal.owner)
  const ownerName = goal.owner === null ? t('owner.none') : (owner?.name ?? nameOf(goal.owner))
  const dueLeftText = daysLeftText(goal.endsAt, now, t)

  const activeProjects = projects.filter(project => project.active)
  const needle = projectQuery.trim().toLowerCase()
  const freeProjects = activeProjects.filter(p => !goal.projects.includes(p.id) && (needle === '' || p.name.toLowerCase().includes(needle)))
  const exactProject = activeProjects.some(p => p.name.toLowerCase() === needle)
  const projectMap = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects])
  const linkedTasks = useMemo(
    () => tasks.filter(task => goal.projects.includes(task.project) && task.status !== 'done').slice(0, 6),
    [tasks, goal.projects],
  )
  const participantIds = goal.people.filter(id => id !== goal.owner)
  const creatorId = goal.by !== undefined && goal.by.trim() !== '' ? goal.by : undefined

  return (
    <aside className={css.detailSide}>
      <kit.PropertyGrid>
        <kit.InlineProperty
          kind="select"
          label={t('filter.health')}
          value={goal.confidence ?? (h === 'done' ? 'on' : (h ?? ''))}
          readOnly={h === 'done' || readOnly}
          options={(['on', 'risk', 'off'] as const).map(value => ({ id: value, label: t(`health.${value}`) }))}
          onChange={(value) => { ops.updateGoal({ confidence: value as GoalHealth }) }}
          display={<HealthBadge t={t} health={h} />}
        />
        <kit.PropertyRow label={t('owner')}>
          <kit.PersonPicker
            people={people}
            value={goal.owner}
            allowUnassigned
            unassignedLabel={t('owner.none')}
            ariaLabel={t('owner')}
            agentBadgeLabel={t('agent')}
            disabled={readOnly}
            onChange={(nextOwner) => {
              ops.updateGoal({
                owner: nextOwner,
                people: nextOwner === null ? goal.people : goal.people.filter(id => id !== nextOwner),
              })
            }}
            trigger={({ ref, onClick, open }) => (goal.owner === null ? (
              <PropertyPill ref={ref} variant="add" label={t('owner')} placeholder={t('owner.none')} disabled={readOnly} aria-expanded={open} onClick={onClick} />
            ) : (
              <button ref={ref} type="button" className={css.propPickerBtn} disabled={readOnly} aria-haspopup="listbox" aria-expanded={open} onClick={onClick}>
                <kit.PersonAvatar id={goal.owner} kind={owner?.kind ?? 'human'} name={ownerName} avatar={owner?.avatar} size={20} />
                <span className={css.trunc}>{ownerName}</span>
              </button>
            ))}
          />
        </kit.PropertyRow>
        <kit.PropertyRow label={t('participants')}>
          <kit.PersonPicker
            multiple
            people={people.filter(person => person.id !== goal.owner)}
            value={participantIds}
            ariaLabel={t('participants')}
            agentBadgeLabel={t('agent')}
            disabled={readOnly}
            onChange={(value) => { ops.updateGoal({ people: value }) }}
            trigger={({ ref, onClick, open }) => (participantIds.length === 0 ? (
              <PropertyPill ref={ref} variant="add" label={t('participants')} placeholder={t('participants.none')} disabled={readOnly} aria-expanded={open} onClick={onClick} />
            ) : (
              <button ref={ref} type="button" className={css.propPickerBtn} disabled={readOnly} aria-haspopup="listbox" aria-expanded={open} onClick={onClick}>
                <span className={css.propChips}>
                  {participantIds.map((personId) => {
                    const person = personOf(personId)
                    const label = person?.name ?? nameOf(personId)
                    return (
                      <span key={personId} className={css.propChip}>
                        <kit.PersonAvatar id={personId} kind={person?.kind ?? 'human'} name={label} avatar={person?.avatar} size={16} />
                        <span>{label}</span>
                      </span>
                    )
                  })}
                </span>
              </button>
            ))}
          />
        </kit.PropertyRow>
        <kit.InlineProperty
          kind="date"
          label={t('startDate')}
          value={isoDateOf(goal.startsAt)}
          readOnly={readOnly || goal.state === 'achieved'}
          onChange={(value) => { if (value !== null) ops.updateGoal({ start: value }) }}
          display={<span className={css.tnum}>{goalDate(t, goal.startsAt)}</span>}
        />
        <kit.InlineProperty
          kind="date"
          label={t('due')}
          value={isoDateOf(goal.endsAt)}
          readOnly={readOnly || goal.state === 'achieved'}
          onChange={(value) => { if (value !== null) ops.updateGoal({ end: value }) }}
          display={(
            <span className={css.tnum}>
              {goalDate(t, goal.endsAt)}
              <span className={css.metaMuted}>{' · '}{dueLeftText}</span>
            </span>
          )}
        />
        <kit.PropertyRow label={t('countedBy')}>
          <span className={css.propInlineFact}>
            <IconZap size={14} />
            <span>{t(goal.krs.length === 1 ? 'countedBy.one' : 'countedBy.count', { count: goal.krs.length })}</span>
          </span>
        </kit.PropertyRow>
        {(creatorId !== undefined || goal.agentAuthored === true) && (() => {
          const creatorPerson = creatorId === undefined ? undefined : personOf(creatorId)
          const isAgentCreator = goal.agentAuthored === true || creatorPerson?.kind === 'agent'
          const creatorName = goal.agentAuthored === true && creatorPerson?.kind !== 'agent'
            ? t('agent')
            : creatorId === undefined ? t('agent') : (creatorPerson?.name ?? nameOf(creatorId))
          const forId = goal.forMember
          const forName = isAgentCreator && forId !== undefined && forId !== ''
            ? (personOf(forId)?.name ?? nameOf(forId))
            : undefined
          return (
            <kit.PropertyRow label={t('createdBy')}>
              <span className={css.propInlineFact}>
                <kit.PersonAvatar
                  id={goal.agentAuthored === true && creatorPerson?.kind !== 'agent' ? undefined : creatorId}
                  kind={isAgentCreator ? 'agent' : (creatorPerson?.kind ?? 'human')}
                  name={creatorName}
                  avatar={goal.agentAuthored === true && creatorPerson?.kind !== 'agent' ? undefined : creatorPerson?.avatar}
                  size={20}
                />
                <span>{creatorName}</span>
                {forName !== undefined && <span className={css.metaMuted}>{t('forMember', { name: forName })}</span>}
              </span>
            </kit.PropertyRow>
          )
        })()}
        {goal.updatedAt !== undefined && (
          <kit.PropertyRow label={t('updatedAt')}>
            <span className={`${css.metaMuted} ${css.tnum}`}>{agoText(t, goal.updatedAt, now)}</span>
          </kit.PropertyRow>
        )}
      </kit.PropertyGrid>

      <section className={css.sideSection}>
        <div className={css.sectionHead}>
          <h3 className={css.sideTitle}>{t('projects.whatMoves')}</h3>
          {!readOnly && (
            <kit.Dropdown align="end" width={260} label={t('projects.link')}
              trigger={({ ref, onClick, ...aria }) => (
                <Button ref={ref} size="xs" variant="ghost" icon={<IconLink size={14} />} {...aria} onClick={onClick}>{t('projects.link')}</Button>
              )}>
              {close => (
                <>
                  <div className={css.pq} onKeyDown={(event) => {
                    if (event.key === 'Enter' && !isComposingKey(event) && projectQuery.trim() !== '' && freeProjects.length === 0 && !exactProject) {
                      ops.createAndLinkProject(projectQuery.trim())
                      setProjectQuery('')
                      close()
                    }
                  }}>
                    <QuietField size="sm" autoFocus label={t('projects.search')} placeholder={t('projects.searchPlaceholder')}
                      value={projectQuery} onChange={setProjectQuery} />
                  </div>
                  {freeProjects.map(project => (
                    <button key={project.id} type="button" className={css.menuItem} role="menuitem"
                      onClick={() => { ops.linkProject(project.id, project.name); close() }}>
                      <span className={css.menuLead} aria-hidden="true"><ProjectGlyph state={project.state} /></span>
                      <span className={`${css.grow} ${css.trunc}`}>{project.name}</span>
                    </button>
                  ))}
                  {projectQuery.trim() !== '' && !exactProject && (
                    <button type="button" className={css.menuItem} role="menuitem"
                      onClick={() => { ops.createAndLinkProject(projectQuery.trim()); setProjectQuery(''); close() }}>
                      <span className={css.menuLead} aria-hidden="true"><IconPlusOutlineRegular size={14} /></span>
                      <span className={`${css.grow} ${css.trunc}`}>{t('projects.createAndLink', { name: projectQuery.trim() })}</span>
                    </button>
                  )}
                  {freeProjects.length === 0 && projectQuery.trim() === '' && (
                    <div className={css.menuEmpty}>{t('projects.noneToLink')}</div>
                  )}
                </>
              )}
            </kit.Dropdown>
          )}
        </div>

        {goal.projects.length === 0 ? (
          <p className={css.emptyInline}>{t('projects.empty')}</p>
        ) : (
          <div className={css.sideList}>
            {goal.projects.map((projectId) => {
              const info = projectMap.get(projectId)
              if (info === undefined) return null
              return (
                <div key={projectId} className={css.prjWrap}>
                  <button type="button" className={css.prjBtn} onClick={() => { onOpenProject?.(projectId) }}>
                    <ProjectGlyph state={info.state} />
                    <span className={`${css.grow} ${css.trunc}`}>
                      {info.name}{!info.active && <span className={css.metaMuted}> · {t('projects.archived')}</span>}
                    </span>
                    <span className={`${css.metaMuted} ${css.tnum}`}>{info.done}/{info.total}</span>
                  </button>
                  {!readOnly && (
                    <span className={css.unlink}>
                      <kit.IconButton icon={IconCloseOutlineRegular} size="xs" label={t('projects.unlink', { name: info.name })}
                        onClick={() => { ops.unlinkProject(projectId, info.name) }} />
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {linkedTasks.length > 0 && (
          <div className={css.linkedTasksBlock}>
            <span className={css.sideSubhead}>{t('tasks.linked')}</span>
            {linkedTasks.map((task) => {
              const assignee = personOf(task.assignee)
              return (
                <button key={task.id} type="button" className={css.taskRow} onClick={() => { onOpenProject?.(task.project) }}>
                  <TaskStatusIcon status={task.status} />
                  <span className={`${css.grow} ${css.trunc}`}>{task.title}</span>
                  {task.blocked === true && <Tag tone="danger">{t('tasks.blocked')}</Tag>}
                  {task.assignee !== undefined && (
                    <kit.PersonAvatar id={task.assignee} kind={assignee?.kind ?? 'human'} name={assignee?.name ?? nameOf(task.assignee)} avatar={assignee?.avatar} size={18} />
                  )}
                </button>
              )
            })}
          </div>
        )}
      </section>

      {agentCard !== undefined && (
        <div className={css.agentCard}>
          <kit.PersonAvatar id={agentCard.agent.id} kind="agent" name={agentCard.agent.name} avatar={agentCard.agent.avatar} size={28} />
          <div className={css.agentCardBody}>
            <strong className={css.agentCardTitle}>{t('agentSession.cardTitle')}</strong>
            <span className={css.metaMuted}>{t('agentSession.cardBody')}</span>
            <div className={css.agentCardAct}>
              <Button variant="secondary" size="sm" onClick={agentCard.onRun}>{agentCard.label}</Button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
