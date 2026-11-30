/** Projects page: tasks grouped by status and project cards, with Loading, Empty, and Error states. */

import { useState, type FormEvent } from 'react'
import { IconFolderKanbanOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { Translate } from './locales.ts'
import { formatDay, groupTasks, liveTasks, progressOf } from './model.ts'
import type { Notice, PageState, ProjectEntity, TaskEntity } from './types.ts'
import css from './ProjectsPage.module.css'

const { Badge, Button, EmptyState, ErrorState, PageHeader, SkeletonRows, Tabs } = lab

/** Props of {@link ProjectsPage}. */
export interface ProjectsPageProps {
  /** Load state of the store. */
  readonly state: PageState
  /** Cached projects. */
  readonly projects: readonly ProjectEntity[]
  /** Cached tasks. */
  readonly tasks: readonly TaskEntity[]
  /** Active tab. */
  readonly tab: 'tasks' | 'projects'
  /** Product locale used to format dates. */
  readonly locale: string
  /** Latest action outcome. */
  readonly notice?: Notice | undefined
  readonly t: Translate
  readonly onTab: (tab: 'tasks' | 'projects') => void
  readonly onRetry: () => void
  readonly onCreateTask: (input: { title: string; project: string }) => void
  readonly onCreateProject: (input: { name: string }) => void
  readonly onDeleteTask: (id: string) => void
  readonly onDeleteProject: (id: string) => void
}

function Composer({ label, placeholder, submit, onSubmit }: {
  label: string
  placeholder: string
  submit: string
  onSubmit: (value: string) => void
}) {
  const [value, setValue] = useState('')
  const send = (event: FormEvent): void => {
    event.preventDefault()
    const text = value.trim()
    if (text === '') return
    onSubmit(text)
    setValue('')
  }
  return (
    <form className={css.composer} onSubmit={send}>
      <input className={css.input} aria-label={label} placeholder={placeholder} value={value}
        onChange={(event) => { setValue(event.target.value) }} />
      <Button size="sm" icon={IconPlusOutlineRegular} type="submit">{submit}</Button>
    </form>
  )
}

/**
 * Render the Projects page from props.
 * @param props - page data, handlers, and the translator.
 * @returns the page element.
 */
export function ProjectsPage(props: ProjectsPageProps) {
  const { state, projects, tab, t } = props
  const tasks = liveTasks(props.tasks)
  const visible = projects.filter(project => project.status === 'active')
  const names = new Map<string, string>(visible.map(project => [project.id, project.name]))
  const firstProject = visible[0]
  const body = (): React.ReactNode => {
    if (state === 'loading') return <div className={css.list}><SkeletonRows n={6} label={t('loading.label')} /></div>
    if (state === 'error') {
      return <ErrorState title={t('error.title')} desc={t('error.desc')} retryLabel={t('error.retry')} onRetry={props.onRetry} />
    }
    if (tab === 'tasks') {
      if (tasks.length === 0) {
        return <EmptyState icon={IconFolderKanbanOutlineRegular} title={t('empty.tasks.title')} desc={t('empty.tasks.desc')} />
      }
      return (
        <div className={css.list}>
          {groupTasks(tasks).map(group => (
            <section key={group.status} className={css.group} aria-label={t(`status.${group.status}`)}>
              <h2 className={css.groupTitle}>{t(`status.${group.status}`)}<span className={css.n}>{group.tasks.length}</span></h2>
              {group.tasks.map(task => (
                <div key={task.id} className={css.row} data-done={task.status === 'done' ? '' : undefined}>
                  <span className={css.key}>{task.id}</span>
                  <span className={css.rowTitle}>{task.title}</span>
                  <span className={css.meta}>{names.get(task.project)}</span>
                  {task.due !== null && <span className={css.meta}>{formatDay(task.due, props.locale, { month: 'short', day: 'numeric' })}</span>}
                  <button type="button" className={css.icon} aria-label={t('task.delete', { title: task.title })}
                    onClick={() => { props.onDeleteTask(task.id) }}><IconTrashOutlineRegular size={14} /></button>
                </div>
              ))}
            </section>
          ))}
        </div>
      )
    }
    if (visible.length === 0) {
      return <EmptyState icon={IconFolderKanbanOutlineRegular} title={t('empty.projects.title')} desc={t('empty.projects.desc')} />
    }
    return (
      <div className={css.cards}>
        {visible.map((project) => {
          const { done, total } = progressOf(tasks, project.id)
          return (
            <article key={project.id} className={css.card} style={{ '--hue': `var(--${project.hue})` } as React.CSSProperties}>
              <header className={css.cardHead}>
                <span className={css.swatch} />
                <h3 className={css.cardTitle}>{project.name}</h3>
                <Badge v={project.health === 'on' ? 'success' : project.health === 'risk' ? 'warning' : 'danger'} dot={project.health === 'on' ? 'success' : project.health === 'risk' ? 'warning' : 'danger'}>
                  {t(`health.${project.health}`)}
                </Badge>
                <button type="button" className={css.icon} aria-label={t('project.delete', { name: project.name })}
                  onClick={() => { props.onDeleteProject(project.id) }}><IconTrashOutlineRegular size={14} /></button>
              </header>
              <div className={css.bar} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
                <span style={{ width: total === 0 ? '0%' : `${Math.round(done / total * 100)}%` }} />
              </div>
              <footer className={css.meta}>
                {t('project.progress', { done, total })} · {t('project.due', { date: formatDay(project.due, props.locale, { month: 'short', day: 'numeric' }) })}
              </footer>
            </article>
          )
        })}
      </div>
    )
  }
  return (
    <div className={css.page}>
      <PageHeader title={t('projects.title')} desc={t('projects.desc')} />
      <Tabs value={tab} onChange={(id) => { props.onTab(id === 'projects' ? 'projects' : 'tasks') }}
        items={[{ id: 'tasks', label: t('tab.tasks'), count: tasks.length }, { id: 'projects', label: t('tab.projects'), count: visible.length }]} />
      {state === 'ready' && tab === 'tasks' && firstProject !== undefined && (
        <Composer label={t('task.title')} placeholder={t('task.new')} submit={t('task.create')}
          onSubmit={(title) => { props.onCreateTask({ title, project: firstProject.id }) }} />
      )}
      {state === 'ready' && tab === 'projects' && (
        <Composer label={t('project.name')} placeholder={t('project.new')} submit={t('project.create')}
          onSubmit={(name) => { props.onCreateProject({ name }) }} />
      )}
      <div className={css.body}>{body()}</div>
      {props.notice !== undefined && (
        <div className={css.notice} role="status">
          {props.notice.text}
          {props.notice.undo !== undefined && <Button size="xs" v="ghost" onClick={props.notice.undo}>{t('notice.undo')}</Button>}
        </div>
      )}
    </div>
  )
}
