/**
 * Project detail peek: title, lead, members, linked goal, health, target date,
 * description, active-task progress, and task preview list.
 */

import { useState } from 'react'
import { CalendarDays, Diamond, Pencil, Target } from 'lucide-react'
import { ConfirmDialog, lab } from '@moonweaveai/orsus-client-ui-primitives'
import { isActiveWorkTask } from '../model.ts'
import { isoOf, offsetOf } from './Dialogs.tsx'
import { G } from './icons.tsx'
import { actions, useDo, useFmtDate, useName, usePersonOf, useT, useWork, type Project, type Task } from './model.tsx'
import { projectIcon, StatusIcon, Who } from './parts.tsx'
import css from './projects.module.css'

const { cx } = lab

const HEALTH_META = {
  on: { tone: 'success' as const, labelKey: 'health.on' as const },
  risk: { tone: 'warning' as const, labelKey: 'health.risk' as const },
  off: { tone: 'danger' as const, labelKey: 'health.off' as const },
}

/** Props of {@link ProjectPeek}. */
export interface ProjectPeekProps {
  /** Project being inspected. */
  readonly project: Project
  /** All non-trashed work tasks, filtered for this project via {@link isActiveWorkTask}. */
  readonly tasks: readonly Task[]
  /** Closes the project detail drawer. */
  readonly onClose: () => void
  /** Moves to the next (1) or previous (-1) project in the grid. */
  readonly onNav: (dir: 1 | -1) => void
  /** Jumps to the Tasks tab filtered to this project. */
  readonly onViewTasks: (project: Project) => void
  /** Opens a specific task from the preview list. */
  readonly onOpenTask: (taskId: string) => void
  /** Opens full project settings dialog. */
  readonly onEdit: (project: Project) => void
  /** Opens milestones dialog for this project. */
  readonly onMilestones: (project: Project) => void
  /** True when the viewer cannot mutate the project. */
  readonly ro?: boolean | undefined
}

/**
 * Project detail drawer matching {@link Peek}'s structure: editable title and description,
 * Lead & Members via `lab.PersonPicker`, bi-directional Goal selector, Health, Target Date,
 * active-task progress bar, task preview list, and jump to filtered project tasks.
 * @param props - see {@link ProjectPeekProps}.
 * @returns the project detail peek frame.
 */
export function ProjectPeek({
  project,
  tasks,
  onClose,
  onNav,
  onViewTasks,
  onOpenTask,
  onEdit,
  onMilestones,
  ro = false,
}: ProjectPeekProps) {
  const t = useT()
  const work = useWork()
  const d = useDo()
  const fmt = useFmtDate()
  const name = useName()
  const personOf = usePersonOf()
  const push = lab.useLabToast()
  const [confirmDelete, setConfirmDelete] = useState(false)

  const archived = project.status === 'archived'
  const healthMeta = HEALTH_META[project.health]
  const leadPerson = personOf(project.lead)
  const activeTasks = tasks.filter(item => item.project === project.id && isActiveWorkTask(item))
  const doneCount = activeTasks.filter(item => item.status === 'done').length
  const runningCount = activeTasks.filter(item => item.status === 'progress' || item.status === 'review').length
  const pct = activeTasks.length > 0 ? Math.round((doneCount / activeTasks.length) * 100) : 0
  const previewTasks = activeTasks.slice(0, 8)
  const activeGoals = work.goals.filter(goal => goal.archived !== true || goal.id === project.goalId)

  const pickerPeople = work.people.map(person => ({
    id: person.id,
    name: name(person),
    kind: person.kind,
    ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
    ...(person.online === true ? { online: true } : {}),
  }))

  const stackPeople = project.members.map((memberId) => {
    const member = personOf(memberId)
    return {
      id: memberId,
      name: member === undefined ? memberId : name(member),
      kind: member?.kind ?? 'human',
      ...(member?.avatar === undefined ? {} : { avatar: member.avatar }),
      ...(member?.online === true ? { online: true } : {}),
    }
  })

  const copyLink = (): void => {
    void navigator.clipboard.writeText(`#/projects/project/${project.id}`)
    push({ v: 'success', title: t('linkCopied') })
  }

  const updateProject = (patch: Record<string, unknown>): void => {
    void d.act(() => actions.updateProject({ id: project.id, patch }), { ok: t('projectUpdated') })
  }

  const menuItems: lab.MenuEntry[] = [
    { id: 'link', label: t('copyLink'), icon: G.link, onSelect: copyLink },
    { id: 'tasks', label: t('viewProjectTasks'), icon: G.external, onSelect: () => { onViewTasks(project) } },
    { id: 'ms', label: t('milestones'), icon: Diamond, onSelect: () => { onMilestones(project) } },
    { id: 'edit', label: t('editProject'), icon: Pencil, disabled: ro, onSelect: () => { onEdit(project) } },
    { type: 'sep' },
    {
      id: 'archive',
      label: archived ? t('unarchive') : t('archiveProject'),
      icon: G.archive,
      disabled: ro,
      onSelect: () => {
        void d.act(
          () => (archived ? actions.restoreProject({ id: project.id }) : actions.archiveProject({ id: project.id })),
          { ok: archived ? t('projectRestored') : t('projectArchived') },
        )
      },
    },
    {
      id: 'del',
      label: t('delete2'),
      icon: G.trash,
      danger: true,
      disabled: ro,
      onSelect: () => { setConfirmDelete(true) },
    },
  ]

  return (
    <>
      <lab.PeekFrame
        onPrev={() => { onNav(-1) }}
        onNext={() => { onNav(1) }}
        onCopy={copyLink}
        onClose={onClose}
        actions={(
          <lab.Menu
            align="end"
            label={t('projectActions')}
            trigger={({ ref, onClick }) => <lab.IconButton ref={ref} icon={G.more} size="xs" label={t('projectActions')} onClick={onClick} />}
            items={menuItems}
          />
        )}
        footer={<lab.KeyHintBar hints={[{ keys: ['Esc'], label: t('close') }]} />}
      >
        <div className={css['pj-peekbody']}>
          <div className={cx(css['col'])} style={{ gap: 0 }}>
            <div className={cx(css['row'], css['gap2'])}>
              <span className={css['pj-picon']}><lab.I icon={projectIcon(project.id)} size={14} /></span>
              <span className={cx(css['mono'], css['c3'], css['tnum'])}>{project.id}</span>
              <lab.Badge v={healthMeta.tone} dot={healthMeta.tone}>{t(healthMeta.labelKey)}</lab.Badge>
              {archived && <lab.Badge>{t('archived')}</lab.Badge>}
            </div>

            <lab.InlineText
              as="h2"
              className={cx(css['t-title'], css['pj-ptitle'])}
              value={project.name[0]}
              placeholder={t('projectName')}
              ariaLabel={t('projectName')}
              readOnly={ro}
              onCommit={(value) => {
                const clean = value.trim().slice(0, 120)
                if (clean !== '' && clean !== project.name[0]) {
                  void d.act(() => actions.renameProject({ id: project.id, name: clean }), { ok: t('projectUpdated') })
                }
              }}
            />

            <lab.PropertyGrid>
              <lab.PropertyRow label={t('lead')}>
                <lab.PersonPicker
                  people={pickerPeople}
                  value={project.lead}
                  onChange={(nextLead) => { updateProject({ lead: nextLead }) }}
                  allowUnassigned
                  unassignedLabel={t('noLead')}
                  ariaLabel={t('lead')}
                  disabled={ro}
                  trigger={({ ref, onClick, open }) => (
                    <button ref={ref} type="button" className={css['pj-ipval']} aria-haspopup="listbox" aria-expanded={open} disabled={ro} onClick={onClick}>
                      <span className={cx(css['row'], css['gap2'])}>
                        <Who id={project.lead} size={20} live />
                        <span>{leadPerson === undefined ? t('noLead') : name(leadPerson)}</span>
                        {leadPerson?.kind === 'agent' && <lab.Badge>{t('agent2')}</lab.Badge>}
                      </span>
                    </button>
                  )}
                />
              </lab.PropertyRow>

              <lab.PropertyRow label={t('members')}>
                <lab.PersonPicker
                  people={pickerPeople}
                  multiple
                  value={project.members}
                  onChange={(nextMembers) => { updateProject({ members: nextMembers }) }}
                  ariaLabel={t('members')}
                  disabled={ro}
                  trigger={({ ref, onClick, open }) => (
                    <button ref={ref} type="button" className={css['pj-ipval']} aria-haspopup="listbox" aria-expanded={open} disabled={ro} onClick={onClick}>
                      <span className={cx(css['row'], css['gap2'])}>
                        {stackPeople.length > 0 && <lab.AvatarStack people={stackPeople} max={4} size={20} />}
                        <span className={stackPeople.length > 0 ? css['c2'] : css['c3']}>{t('p1People', { p1: project.members.length })}</span>
                      </span>
                    </button>
                  )}
                />
              </lab.PropertyRow>

              <lab.InlineProperty
                kind="select"
                label={t('linkedGoal')}
                value={project.goalId ?? 'none'}
                options={[
                  { id: 'none', label: t('noGoalLinked') },
                  ...activeGoals.map(goal => ({ id: goal.id, label: goal.title })),
                ]}
                onChange={(nextGoal) => { updateProject({ goalId: nextGoal === 'none' ? null : nextGoal }) }}
                display={(
                  <span className={cx(css['row'], css['gap2'])}>
                    <Target size={14} />
                    <span className={project.goal === undefined ? css['c3'] : undefined}>{project.goal ? project.goal[0] : t('noGoalLinked')}</span>
                  </span>
                )}
              />

              <lab.InlineProperty
                kind="select"
                label={t('health')}
                value={project.health}
                options={[
                  { id: 'on', label: t('onTrack') },
                  { id: 'risk', label: t('atRisk') },
                  { id: 'off', label: t('attention') },
                ]}
                onChange={(nextHealth) => { updateProject({ health: nextHealth }) }}
                display={<lab.Badge v={healthMeta.tone} dot={healthMeta.tone}>{t(healthMeta.labelKey)}</lab.Badge>}
              />

              <lab.InlineProperty
                kind="date"
                label={t('targetDate')}
                value={isoOf(work.today, project.due)}
                locale={work.locale}
                onChange={(iso) => {
                  if (iso !== null) updateProject({ due: offsetOf(work.today, iso) })
                }}
                display={(
                  <span className={cx(css['row'], css['gap1'], css['tnum'])}>
                    <CalendarDays size={13} />
                    <span>{fmt(project.due)}</span>
                  </span>
                )}
              />
            </lab.PropertyGrid>

            <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>{t('description')}</h3>
            <lab.InlineText
              multiline
              className={cx(css['t-body'], css['c2'], css['pj-desc'])}
              value={project.description ?? ''}
              placeholder={t('addADescription')}
              ariaLabel={t('description')}
              readOnly={ro}
              onCommit={(value) => {
                const clean = value.trim()
                if (clean !== (project.description ?? '')) updateProject({ description: clean })
              }}
            />

            <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>{t('projectProgress')}</h3>
            <div className={css['col']} style={{ gap: 6, marginBottom: 8 }}>
              <div className={cx(css['row'], css['t-caption'], css['c3'], css['tnum'])}>
                <span className={css['grow']}>{t('p1Of', { p1: doneCount, p2: activeTasks.length })}</span>
                <span>{t('p1Active', { p1: runningCount })}</span>
              </div>
              <div className={cx(css['pj-prog'], css['pj-prog-lg'])} aria-hidden>
                <span style={{ width: `${pct}%` }} />
              </div>
            </div>

            <div className={cx(css['pj-sh'], css['row'], css['gap2'])}>
              <h3 className={cx(css['t-ui'], css['c1'], css['grow'])}>
                {t('projectTasksPreview')}
                <span className={cx(css['c3'], css['tnum'])} style={{ marginLeft: 8, fontWeight: 400 }}>{activeTasks.length}</span>
              </h3>
              <lab.Button size="xs" v="secondary" icon={G.external} onClick={() => { onViewTasks(project) }}>
                {t('viewProjectTasks')}
              </lab.Button>
            </div>

            {previewTasks.length === 0 ? (
              <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noTasksInProject')}</p>
            ) : (
              previewTasks.map(item => (
                <div key={item.id} className={css['pj-rel']}>
                  <button
                    type="button"
                    className={cx(css['row'], css['gap2'], css['grow'])}
                    style={{ minWidth: 0, background: 'none', border: 0, font: 'inherit', color: 'inherit' }}
                    onClick={() => { onOpenTask(item.id) }}
                  >
                    <StatusIcon status={item.status} size={14} />
                    <span className={cx(css['mono'], css['c3'], css['tnum'])}>{item.id}</span>
                    <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>{item.title[0]}</span>
                    <Who id={item.assignee} size={18} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </lab.PeekFrame>

      {confirmDelete && (
        <ConfirmDialog
          title={t('delete2', { p1: project.name[0] })}
          confirmLabel={t('deleteProject')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setConfirmDelete(false) }}
          onConfirm={() => {
            setConfirmDelete(false)
            void d.act(() => actions.deleteProject({ id: project.id }), { ok: t('deletedProject', { p1: project.name[0] }), onOk: onClose })
          }}
        >
          <p style={{ margin: 0 }}>{t('tasksGoToTheTrash')}</p>
        </ConfirmDialog>
      )}
      {d.node}
    </>
  )
}
