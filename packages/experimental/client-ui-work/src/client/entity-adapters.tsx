/**
 * Polymorphic Tier 1/2/3 entity adapters for all work domain kinds (`task`, `project`, `milestone`,
 * `run`, `block`, `schedule`, `automation`), backed by `ctx.workspaceStore`.
 * @module @moonweaveai/orsus-experimental-client-ui-work/client/entity-adapters
 */

import type { ReactNode } from 'react'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  EntityRichText,
  type EntityStatusTone,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  EntityRegistryService,
  EntityRenderProps,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { truncateEntitySafeText } from '@moonweaveai/orsus-entity-ref/types'
import type { KindName, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Translate } from './locales.ts'
import { formatDay, isActiveWorkTask } from './model.ts'
import type {
  AutomationEntity,
  BlockEntity,
  MilestoneEntity,
  ProjectEntity,
  RunEntity,
  ScheduleEntity,
  TaskEntity,
  TaskStatus,
} from './types.ts'
import css from './entity-cards.module.css'

/** Navigation callbacks used by work entity adapters when opening entities in peek or main mode. */
export interface WorkEntityAdapterOptions {
  readonly store: WorkspaceStore
  readonly entityRegistry: EntityRegistryService
  readonly t: Translate
  readonly getLocale: () => string
  readonly openTaskPeek: (taskId: string) => boolean
  readonly focusTask: (taskId: string) => void
  readonly focusProject: (projectId: string) => void
  readonly openProjects: () => void
  readonly openCalendar: () => void
  readonly openAutomations: () => void
  readonly openSession: (sessionId: string, mode: 'peek' | 'main') => void
}

interface TaskSnapshotData {
  readonly statusLabel: string
  readonly prioLabel: string
  readonly assigneeName: string
  readonly dueLabel?: string | undefined
  readonly projectName?: string | undefined
  readonly subtasksDone: number
  readonly subtasksTotal: number
  readonly excerpt?: string | undefined
}

interface ProjectSnapshotData {
  readonly healthLabel: string
  readonly done: number
  readonly total: number
  readonly dueLabel?: string | undefined
  readonly excerpt?: string | undefined
  readonly archived: boolean
}

interface KindBag {
  readonly status?: string | undefined
  readonly items?: readonly Record<string, unknown>[] | undefined
}

function readKindBag(store: WorkspaceStore, kind: string): KindBag {
  const snapshot = store.getSnapshot()
  const kinds = snapshot.kinds as Readonly<Record<string, KindBag | undefined>>
  return kinds[kind] ?? {}
}

interface WorkKindMap {
  readonly person: { readonly id?: string; readonly name?: string }
  readonly project: ProjectEntity
  readonly task: TaskEntity
  readonly milestone: MilestoneEntity
  readonly run: RunEntity
  readonly block: BlockEntity
  readonly schedule: ScheduleEntity
  readonly automation: AutomationEntity
}

function readItems<K extends keyof WorkKindMap>(store: WorkspaceStore, kind: K): readonly WorkKindMap[K][] {
  const items = readKindBag(store, kind).items
  return Array.isArray(items) ? (items as readonly WorkKindMap[K][]) : []
}

function isKindReady(store: WorkspaceStore, kind: string): boolean {
  return readKindBag(store, kind).status === 'ready'
}

function trimText(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined
  const out = truncateEntitySafeText(value, max)
  return out === '' ? undefined : out
}

function formatHour(hour: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(hour)))
  const m = Math.round((hour - Math.floor(hour)) * 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function taskStatusTone(task: TaskEntity): EntityStatusTone {
  if (task.blocked === true && task.status !== 'done' && task.status !== 'canceled') return 'danger'
  switch (task.status) {
    case 'done': return 'success'
    case 'progress': return 'info'
    case 'review': return 'warning'
    case 'backlog':
    case 'todo':
    case 'canceled': return 'neutral'
  }
}

function taskStatusLabel(t: Translate, status: TaskStatus): string {
  switch (status) {
    case 'backlog': return t('status.backlog')
    case 'todo': return t('status.todo')
    case 'progress': return t('status.progress')
    case 'review': return t('status.review')
    case 'done': return t('status.done')
    case 'canceled': return t('status.canceled')
  }
}

function taskPrioLabel(t: Translate, prio: number): string {
  switch (prio) {
    case 1: return t('prio.1')
    case 2: return t('prio.2')
    case 3: return t('prio.3')
    case 4: return t('prio.4')
    default: return t('prio.0')
  }
}

function projectHealthTone(health: ProjectEntity['health']): EntityStatusTone {
  switch (health) {
    case 'on': return 'success'
    case 'risk': return 'warning'
    case 'off': return 'danger'
  }
}

function projectHealthLabel(t: Translate, health: ProjectEntity['health']): string {
  switch (health) {
    case 'on': return t('health.on')
    case 'risk': return t('health.risk')
    case 'off': return t('health.off')
  }
}

function runStatusTone(status: RunEntity['status']): EntityStatusTone {
  switch (status) {
    case 'running': return 'info'
    case 'done': return 'success'
    case 'stopped': return 'warning'
    case 'planned': return 'neutral'
  }
}

function runStatusLabel(t: Translate, status: RunEntity['status']): string {
  switch (status) {
    case 'running': return t('entity.runStatus.running')
    case 'done': return t('entity.runStatus.done')
    case 'stopped': return t('entity.runStatus.stopped')
    case 'planned': return t('entity.runStatus.planned')
  }
}

function blockStateTone(state: BlockEntity['state']): EntityStatusTone {
  switch (state) {
    case 'running': return 'info'
    case 'done': return 'success'
    case 'canceled':
    case 'planned':
    case undefined: return 'neutral'
  }
}

function blockStateLabel(t: Translate, state: BlockEntity['state']): string | undefined {
  switch (state) {
    case 'running': return t('entity.blockState.running')
    case 'done': return t('entity.blockState.done')
    case 'canceled': return t('entity.blockState.canceled')
    case 'planned': return t('entity.blockState.planned')
    case undefined: return undefined
  }
}

function blockKindLabel(t: Translate, kind: BlockEntity['kind']): string {
  switch (kind) {
    case 'focus': return t('block.focus')
    case 'run': return t('block.run')
    case 'meeting': return t('block.meeting')
  }
}

function personNameOf(store: WorkspaceStore, id: string | null | undefined): string | undefined {
  if (id === null || id === undefined || id.trim() === '') return undefined
  const people = readItems(store, 'person')
  const found = people.find(person => person.id === id)
  return typeof found?.name === 'string' && found.name.trim() !== '' ? found.name.trim() : undefined
}

function projectNameOf(store: WorkspaceStore, id: string | undefined): string | undefined {
  if (id === undefined || id.trim() === '') return undefined
  const projects = readItems(store, 'project')
  const found = projects.find(project => project.id === id)
  return found !== undefined && found.name.trim() !== '' ? found.name.trim() : undefined
}

function subscribeStore(store: WorkspaceStore): ((listener: () => void) => () => void) | undefined {
  if (typeof store.subscribe !== 'function') return undefined
  return listener => store.subscribe(listener)
}

function safeLoad(store: WorkspaceStore, kind: string): Promise<void> {
  if (typeof store.load !== 'function') return Promise.resolve()
  return Promise.resolve(store.load(kind as KindName)).catch((_loadErr: unknown) => {
    // Store load failure leaves the adapter in its missing fallback state without breaking other cards.
  })
}

function isTaskData(data: unknown): data is TaskSnapshotData {
  return typeof data === 'object' && data !== null && 'statusLabel' in data && 'subtasksTotal' in data
}

function isProjectData(data: unknown): data is ProjectSnapshotData {
  return typeof data === 'object' && data !== null && 'healthLabel' in data && 'total' in data
}

/**
 * Register polymorphic Tier 1/2/3 adapters on `entityRegistry` for every work entity kind.
 * @param options - workspace store, registry, translator, locale reader, and navigation openers.
 * @returns disposer unregistering all seven work entity adapters.
 */
export function registerWorkEntityAdapters(options: WorkEntityAdapterOptions): () => void {
  const {
    store, entityRegistry, t, getLocale, openTaskPeek, focusTask, focusProject, openProjects, openCalendar, openAutomations, openSession,
  } = options
  const subscribe = subscribeStore(store)

  const buildTaskSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const tasks = readItems(store, 'task')
    const task = tasks.find(item => item.id === id)
    if (task === undefined) {
      return missingIfLoaded || isKindReady(store, 'task')
        ? { status: 'missing', kind: 'task', id, title: t('entity.task'), icon: 'task' }
        : undefined
    }
    const title = task.title.trim() !== '' ? task.title.trim() : t('entity.task')
    if (task.trashed === true) {
      return { status: 'deleted', kind: 'task', id: task.id, title, badge: task.id, icon: 'task' }
    }
    const statusLabel = taskStatusLabel(t, task.status)
    const prioLabel = taskPrioLabel(t, task.prio)
    const assigneeName = personNameOf(store, task.assignee) ?? t('entity.unassigned')
    const dueLabel = task.due === null ? undefined : formatDay(task.due, getLocale(), { month: 'short', day: 'numeric' })
    const projectName = projectNameOf(store, task.project)
    const subs = task.subs ?? []
    const subtasksDone = subs.filter(sub => sub.done).length
    const subtasksTotal = subs.length
    const excerpt = trimText(task.desc, 180)
    const subtitleParts = [statusLabel, prioLabel, assigneeName, dueLabel].filter((part): part is string => part !== undefined && part !== '')
    const data: TaskSnapshotData = {
      statusLabel,
      prioLabel,
      assigneeName,
      dueLabel,
      projectName,
      subtasksDone,
      subtasksTotal,
      excerpt,
    }
    return {
      status: 'ready',
      kind: 'task',
      id: task.id,
      title,
      badge: task.id,
      subtitle: subtitleParts.join(' · '),
      statusTone: taskStatusTone(task),
      ...(excerpt === undefined ? {} : { excerpt }),
      icon: 'task',
      data,
    }
  }

  const buildProjectSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const projects = readItems(store, 'project')
    const project = projects.find(item => item.id === id)
    if (project === undefined) {
      return missingIfLoaded || isKindReady(store, 'project')
        ? { status: 'missing', kind: 'project', id, title: t('entity.project'), icon: 'project' }
        : undefined
    }
    const title = project.name.trim() !== '' ? project.name.trim() : t('entity.project')
    if (project.status === 'trashed') {
      return { status: 'deleted', kind: 'project', id: project.id, title, icon: 'project' }
    }
    const loadedTasks = readItems(store, 'task')
    const projectTasks = loadedTasks.filter(task => task.project === project.id && isActiveWorkTask(task))
    const hasLoadedTasks = loadedTasks.length > 0 || isKindReady(store, 'task')
    const done = hasLoadedTasks ? projectTasks.filter(task => task.status === 'done').length : (project.doneTaskCount ?? 0)
    const total = hasLoadedTasks ? projectTasks.length : (project.taskCount ?? 0)
    const healthLabel = project.status === 'archived' ? t('entity.archived') : projectHealthLabel(t, project.health)
    const dueLabel = project.due > 0 ? t('project.due', { date: formatDay(project.due, getLocale(), { month: 'short', day: 'numeric' }) }) : undefined
    const excerpt = trimText(project.description, 160)
    const progressText = t('project.progress', { done, total })
    const subtitleParts = [progressText, dueLabel].filter((part): part is string => part !== undefined && part !== '')
    const data: ProjectSnapshotData = {
      healthLabel,
      done,
      total,
      dueLabel,
      excerpt,
      archived: project.status === 'archived',
    }
    return {
      status: 'ready',
      kind: 'project',
      id: project.id,
      title,
      badge: healthLabel,
      subtitle: subtitleParts.join(' · '),
      ...(excerpt === undefined ? {} : { excerpt }),
      statusTone: project.status === 'archived' ? 'neutral' : projectHealthTone(project.health),
      icon: 'project',
      data,
    }
  }

  const buildMilestoneSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const milestones = readItems(store, 'milestone')
    const milestone = milestones.find(item => item.id === id)
    if (milestone === undefined) {
      return missingIfLoaded || isKindReady(store, 'milestone')
        ? { status: 'missing', kind: 'milestone', id, title: t('entity.milestone'), icon: 'milestone' }
        : undefined
    }
    const title = milestone.title.trim() !== '' ? milestone.title.trim() : t('entity.milestone')
    if (milestone.trashed === true) {
      return { status: 'deleted', kind: 'milestone', id: milestone.id, title, icon: 'milestone' }
    }
    const projectName = projectNameOf(store, milestone.project)
    const dateLabel = formatDay(milestone.at, getLocale(), { month: 'short', day: 'numeric' })
    const subtitle = [projectName, dateLabel].filter((part): part is string => part !== undefined && part !== '').join(' · ')
    return {
      status: 'ready',
      kind: 'milestone',
      id: milestone.id,
      title,
      badge: dateLabel,
      subtitle,
      statusTone: 'info',
      icon: 'milestone',
    }
  }

  const buildRunSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const runs = readItems(store, 'run')
    const run = runs.find(item => item.id === id)
    if (run === undefined) {
      return missingIfLoaded || isKindReady(store, 'run')
        ? { status: 'missing', kind: 'run', id, title: t('entity.run'), icon: 'run' }
        : undefined
    }
    const title = trimText(run.title, 100) ?? trimText(run.sessionTitle, 100) ?? t('entity.run')
    const agentName = personNameOf(store, run.agent)
    const statusLabel = runStatusLabel(t, run.status)
    const subtitle = [agentName, run.task].filter((part): part is string => part !== undefined && part !== '').join(' · ')
    return {
      status: 'ready',
      kind: 'run',
      id: run.id,
      title,
      badge: statusLabel,
      ...(subtitle === '' ? {} : { subtitle }),
      statusTone: runStatusTone(run.status),
      icon: 'run',
    }
  }

  const buildBlockSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const blocks = readItems(store, 'block')
    const block = blocks.find(item => item.id === id)
    if (block === undefined) {
      return missingIfLoaded || isKindReady(store, 'block')
        ? { status: 'missing', kind: 'block', id, title: t('entity.block'), icon: 'block' }
        : undefined
    }
    const title = trimText(block.title, 100) ?? trimText(block.sessionTitle, 100) ?? t('entity.block')
    const dayText = formatDay(block.day, getLocale(), { month: 'short', day: 'numeric' })
    const rangeText = `${formatHour(block.from)}–${formatHour(block.to)}`
    const stateText = blockStateLabel(t, block.state)
    const subtitle = [dayText, rangeText, stateText].filter((part): part is string => part !== undefined && part !== '').join(' · ')
    return {
      status: 'ready',
      kind: 'block',
      id: block.id,
      title,
      badge: blockKindLabel(t, block.kind),
      subtitle,
      statusTone: blockStateTone(block.state),
      icon: 'block',
    }
  }

  const buildScheduleSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const schedules = readItems(store, 'schedule')
    const schedule = schedules.find(item => item.id === id)
    if (schedule === undefined) {
      return missingIfLoaded || isKindReady(store, 'schedule')
        ? { status: 'missing', kind: 'schedule', id, title: t('entity.schedule'), icon: 'schedule' }
        : undefined
    }
    const title = trimText(schedule.title, 100) ?? t('entity.schedule')
    const ownerName = personNameOf(store, schedule.owner)
    const everyText = t('entity.every', { every: schedule.every })
    const subtitle = [everyText, ownerName].filter((part): part is string => part !== undefined && part !== '').join(' · ')
    const excerpt = trimText(schedule.instruction, 160)
    return {
      status: 'ready',
      kind: 'schedule',
      id: schedule.id,
      title,
      badge: schedule.paused ? t('entity.paused') : t('entity.active'),
      subtitle,
      ...(excerpt === undefined ? {} : { excerpt }),
      statusTone: schedule.paused ? 'warning' : 'success',
      icon: 'schedule',
    }
  }

  const buildAutomationSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const automations = readItems(store, 'automation')
    const automation = automations.find(item => item.id === id)
    if (automation === undefined) {
      return missingIfLoaded || isKindReady(store, 'automation')
        ? { status: 'missing', kind: 'automation', id, title: t('entity.automation'), icon: 'automation' }
        : undefined
    }
    const title = trimText(automation.title, 100) ?? t('entity.automation')
    const ownerName = personNameOf(store, automation.owner)
    const triggerText = t('entity.trigger', { trigger: automation.trigger })
    const subtitle = [triggerText, ownerName].filter((part): part is string => part !== undefined && part !== '').join(' · ')
    const excerpt = trimText(automation.instruction, 160)
    return {
      status: 'ready',
      kind: 'automation',
      id: automation.id,
      title,
      badge: automation.on ? t('entity.active') : t('entity.paused'),
      subtitle,
      ...(excerpt === undefined ? {} : { excerpt }),
      statusTone: automation.on ? 'success' : 'warning',
      icon: 'automation',
    }
  }

  const renderTaskHover = ({ snapshot, open }: EntityRenderProps): ReactNode => {
    const data = isTaskData(snapshot.data) ? snapshot.data : undefined
    return (
      <EntityHoverFrame
        kind="task"
        title={snapshot.title}
        subtitle={data?.projectName ?? snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={snapshot.status === 'deleted' ? undefined : snapshot.statusTone}
        footer={(
          <>
            <span>{data === undefined ? '' : data.statusLabel}</span>
            <button type="button" className={css.actionBtn} onClick={() => { open('peek') }}>{t('entity.openPeek')}</button>
          </>
        )}
      >
        {data !== undefined && (
          <div className={css.metaRow}>
            <span className={css.metaPill}>{data.statusLabel}</span>
            <span className={css.metaPill}>{data.prioLabel}</span>
            <span className={css.metaPill}>{data.assigneeName}</span>
            {data.dueLabel !== undefined && <span className={css.metaPill}>{data.dueLabel}</span>}
          </div>
        )}
        {data?.excerpt !== undefined && <p className={css.excerpt}><EntityRichText text={data.excerpt} interactive={false} /></p>}
      </EntityHoverFrame>
    )
  }

  const renderTaskEmbed = ({ snapshot, open }: EntityRenderProps): ReactNode => {
    const data = isTaskData(snapshot.data) ? snapshot.data : undefined
    const isDeleted = snapshot.status === 'deleted'
    const pct = data !== undefined && data.subtasksTotal > 0
      ? Math.round((data.subtasksDone / data.subtasksTotal) * 100)
      : 0
    return (
      <EntityEmbedShell
        kind="task"
        title={snapshot.title}
        subtitle={snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={isDeleted ? undefined : snapshot.statusTone}
        deleted={isDeleted}
        onOpen={(event) => {
          event.preventDefault()
          open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
        }}
        actions={(
          <>
            {data !== undefined && <span className={css.statusBadge}>{data.statusLabel}</span>}
            <button type="button" className={css.actionBtn} onClick={() => { open('peek') }}>{t('entity.openPeek')}</button>
            <button type="button" className={css.actionBtn} onClick={() => { open('main') }}>{t('entity.openFull')}</button>
          </>
        )}
      >
        {data !== undefined && data.subtasksTotal > 0 && (
          <div className={css.progressRow}>
            <span>{t('entity.subtasksProgress', { done: data.subtasksDone, total: data.subtasksTotal })}</span>
            <span className={css.progressTrack}>
              <span className={css.progressFill} style={{ width: `${pct}%` }} />
            </span>
          </div>
        )}
        {data?.excerpt !== undefined && <p className={css.excerpt}><EntityRichText text={data.excerpt} interactive={false} /></p>}
      </EntityEmbedShell>
    )
  }

  const renderProjectEmbed = ({ snapshot, open }: EntityRenderProps): ReactNode => {
    const data = isProjectData(snapshot.data) ? snapshot.data : undefined
    const isDeleted = snapshot.status === 'deleted'
    const pct = data !== undefined && data.total > 0 ? Math.round((data.done / data.total) * 100) : 0
    return (
      <EntityEmbedShell
        kind="project"
        title={snapshot.title}
        subtitle={snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={isDeleted ? undefined : snapshot.statusTone}
        deleted={isDeleted}
        onOpen={(event) => {
          event.preventDefault()
          open('main')
        }}
        actions={(
          <button type="button" className={css.actionBtn} onClick={() => { open('main') }}>{t('entity.openFull')}</button>
        )}
      >
        {data !== undefined && data.total > 0 && (
          <div className={css.progressRow}>
            <span>{t('project.progress', { done: data.done, total: data.total })}</span>
            <span className={css.progressTrack}>
              <span className={css.progressFill} style={{ width: `${pct}%` }} />
            </span>
          </div>
        )}
        {data?.excerpt !== undefined && <p className={css.excerpt}><EntityRichText text={data.excerpt} interactive={false} /></p>}
      </EntityEmbedShell>
    )
  }

  const disposers: Array<() => void> = [
    entityRegistry.register({
      kind: 'task',
      peek: id => buildTaskSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'task'), safeLoad(store, 'project'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildTaskSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const task of readItems(store, 'task')) {
          if (task.trashed === true || task.archived === true) continue
          if (q !== '' && !task.id.toLowerCase().includes(q) && !task.title.toLowerCase().includes(q)) continue
          out.push({
            kind: 'task',
            id: task.id,
            title: task.title.trim() !== '' ? task.title.trim() : t('entity.task'),
            badge: task.id,
            subtitle: taskStatusLabel(t, task.status),
            icon: 'task',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: (ref, mode) => {
        if (mode === 'peek' && openTaskPeek(ref.id)) return
        focusTask(ref.id)
      },
      renderHover: renderTaskHover,
      renderEmbed: renderTaskEmbed,
    }),

    entityRegistry.register({
      kind: 'project',
      peek: id => buildProjectSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'project'), safeLoad(store, 'task')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildProjectSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const tasks = readItems(store, 'task').filter(task => task.trashed !== true && task.archived !== true)
        const out: EntitySearchCandidate[] = []
        for (const project of readItems(store, 'project')) {
          if (project.status === 'trashed') continue
          if (q !== '' && !project.name.toLowerCase().includes(q)) continue
          const owned = tasks.filter(task => task.project === project.id)
          const done = owned.filter(task => task.status === 'done').length
          out.push({
            kind: 'project',
            id: project.id,
            title: project.name.trim() !== '' ? project.name.trim() : t('entity.project'),
            badge: project.status === 'archived' ? t('entity.archived') : projectHealthLabel(t, project.health),
            subtitle: t('project.progress', { done, total: owned.length }),
            icon: 'project',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: (ref) => { focusProject(ref.id) },
      renderEmbed: renderProjectEmbed,
    }),

    entityRegistry.register({
      kind: 'milestone',
      peek: id => buildMilestoneSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'milestone'), safeLoad(store, 'project')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildMilestoneSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const milestone of readItems(store, 'milestone')) {
          if (milestone.trashed === true) continue
          if (q !== '' && !milestone.title.toLowerCase().includes(q)) continue
          out.push({
            kind: 'milestone',
            id: milestone.id,
            title: milestone.title.trim() !== '' ? milestone.title.trim() : t('entity.milestone'),
            badge: formatDay(milestone.at, getLocale(), { month: 'short', day: 'numeric' }),
            ...(projectNameOf(store, milestone.project) === undefined ? {} : { subtitle: projectNameOf(store, milestone.project) }),
            icon: 'milestone',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: (ref) => {
        const found = readItems(store, 'milestone').find(item => item.id === ref.id)
        if (found !== undefined && found.project.trim() !== '') focusProject(found.project)
        else openProjects()
      },
    }),

    entityRegistry.register({
      kind: 'run',
      peek: id => buildRunSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'run'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildRunSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const run of readItems(store, 'run')) {
          const title = trimText(run.title, 100) ?? trimText(run.sessionTitle, 100) ?? t('entity.run')
          if (q !== '' && !title.toLowerCase().includes(q) && !(run.task?.toLowerCase().includes(q) ?? false)) continue
          out.push({
            kind: 'run',
            id: run.id,
            title,
            badge: runStatusLabel(t, run.status),
            ...(personNameOf(store, run.agent) === undefined ? {} : { subtitle: personNameOf(store, run.agent) }),
            icon: 'run',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: (ref, mode) => {
        const found = readItems(store, 'run').find(item => item.id === ref.id)
        if (found?.session !== undefined && found.session.trim() !== '') {
          openSession(found.session, mode)
          return
        }
        if (found?.task !== undefined && found.task.trim() !== '') {
          if (mode === 'peek' && openTaskPeek(found.task)) return
          focusTask(found.task)
          return
        }
        openProjects()
      },
    }),

    entityRegistry.register({
      kind: 'block',
      peek: id => buildBlockSnapshot(id, false),
      fetchBatch: async (ids) => {
        await safeLoad(store, 'block')
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildBlockSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const block of readItems(store, 'block')) {
          if (block.state === 'canceled') continue
          const title = trimText(block.title, 100) ?? trimText(block.sessionTitle, 100) ?? t('entity.block')
          if (q !== '' && !title.toLowerCase().includes(q)) continue
          out.push({
            kind: 'block',
            id: block.id,
            title,
            badge: blockKindLabel(t, block.kind),
            subtitle: `${formatDay(block.day, getLocale(), { month: 'short', day: 'numeric' })} · ${formatHour(block.from)}–${formatHour(block.to)}`,
            icon: 'block',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: () => { openCalendar() },
    }),

    entityRegistry.register({
      kind: 'schedule',
      peek: id => buildScheduleSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'schedule'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildScheduleSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const schedule of readItems(store, 'schedule')) {
          const title = trimText(schedule.title, 100) ?? t('entity.schedule')
          if (q !== '' && !title.toLowerCase().includes(q) && !schedule.every.toLowerCase().includes(q)) continue
          out.push({
            kind: 'schedule',
            id: schedule.id,
            title,
            badge: schedule.paused ? t('entity.paused') : t('entity.active'),
            subtitle: t('entity.every', { every: schedule.every }),
            icon: 'schedule',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: () => { openAutomations() },
    }),

    entityRegistry.register({
      kind: 'automation',
      peek: id => buildAutomationSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'automation'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildAutomationSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      ...(subscribe === undefined ? {} : { subscribe }),
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const out: EntitySearchCandidate[] = []
        for (const automation of readItems(store, 'automation')) {
          const title = trimText(automation.title, 100) ?? t('entity.automation')
          if (q !== '' && !title.toLowerCase().includes(q) && !automation.trigger.toLowerCase().includes(q)) continue
          out.push({
            kind: 'automation',
            id: automation.id,
            title,
            badge: automation.on ? t('entity.active') : t('entity.paused'),
            subtitle: t('entity.trigger', { trigger: automation.trigger }),
            icon: 'automation',
          })
          if (out.length >= limit) break
        }
        return out
      },
      open: () => { openAutomations() },
    }),
  ]

  return () => {
    for (const dispose of disposers) dispose()
  }
}
