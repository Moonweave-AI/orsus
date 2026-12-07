/** Project relationships and activity timelines over already authorized project facts. */
import { appLocale } from './format-locale.ts'
import { useId, useMemo, useState, type ComponentProps } from 'react'
import { Button, Tooltip, IconCloseOutlineRegular, IconClockOutlineRegular, IconBranchOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PageRecord, ProjectOverview, StructuredPlanState, TaskRelations, TeamTask } from '@moonweaveai/cantilune-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectMap, type ProjectMap, type ProjectMapNode } from './project-map.ts'
import { projectNodeStatus } from './project-map-labels.ts'
import { SpaceProjectTimeline } from './SpaceProjectTimeline.tsx'
import { SpaceProjectGraph } from './SpaceProjectGraph.tsx'
import css from './SpaceProjectMap.module.css'

type MapProps = {
  readonly project: ProjectOverview
  readonly tasks: readonly TeamTask[]
  readonly plan: StructuredPlanState | undefined
  readonly relations: readonly TaskRelations[]
  readonly pages: readonly (PageRecord & { readonly id: string })[]
  readonly t: SpaceTranslate
  readonly onTask: (id: string) => void
  readonly onTasks?: () => void
  readonly lockedView?: 'graph' | 'gantt'
  readonly graph?: Omit<ComponentProps<typeof SpaceProjectGraph>, 't' | 'onTask'>
}
type MapViewProps = {
  readonly model: ProjectMap
  readonly selected: string | null
  readonly t: SpaceTranslate
  readonly onSelect: (id: string) => void
}
const date = (at: number): string => new Date(at).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric' })

/**
 * Combine bounded project relationship queries with complete authorized calendar facts.
 * @param props - authorized timeline facts, graph resources, localized labels, and existing task navigation.
 * @returns a bounded relationship graph, a factual timeline, and keyboard-accessible item details.
 */
export function SpaceProjectMap({ project, tasks, plan, relations, pages, t, onTask, onTasks, graph, lockedView }: MapProps) {
  const model = useMemo(() => projectMap({ project, tasks, plan, relations, pages }), [project, tasks, plan, relations, pages])
  const [storedView, setView] = useState<'graph' | 'gantt'>('gantt')
  const view = lockedView ?? storedView
  const [selected, setSelected] = useState<string | null>(null)
  const current = model.nodes.find(node => node.id === selected)
  const labelId = useId()
  return <section className={css.root} aria-labelledby={labelId}>
    <header className={css.header}><div className={css.heading}><h2 id={labelId}>{t('workbench.projectMap.title')}</h2>
      {project.progress.planned === 0 ? null : <span>{t(project.progress.planned === 1 ? 'workbench.acceptedProgress.one' : 'workbench.acceptedProgress',
        { accepted: project.progress.accepted, planned: project.progress.planned })}</span>}</div>
    </header>
    {lockedView === undefined ? <div className={css.views} role="group" aria-label={t('workbench.projectMap.title')}>
      <button type="button" aria-pressed={view === 'gantt'} onClick={() => { setView('gantt'); setSelected(null) }}>
        <IconClockOutlineRegular size={15} />{t('workbench.projectMap.gantt')}</button>
      <button type="button" aria-pressed={view === 'graph'} onClick={() => { setView('graph'); setSelected(null) }}>
        <IconBranchOutlineRegular size={15} />{t('workbench.projectMap.graph')}</button>
      {onTasks === undefined ? null : <Button size="sm" variant="ghost" onClick={onTasks}>{t('workbench.viewTasks')}</Button>}
    </div> : onTasks === undefined ? null : <Button size="sm" variant="ghost" onClick={onTasks}>{t('workbench.viewTasks')}</Button>}
    {view === 'graph' ? graph === undefined ? <p className={css.hint}>{t('projectGraph.failed')}</p>
      : <SpaceProjectGraph {...graph} t={t} onTask={onTask} />
      : model.nodes.length === 0 ? <p className={css.hint}>{t('workbench.projectMap.empty')}</p> : <>
        <SpaceProjectTimeline model={model} selected={current?.id ?? null} t={t} onSelect={setSelected} />
        <p className={css.hint}>{t('workbench.projectMap.timelineHint')}</p>
        {current === undefined ? null : <ItemDetails node={current} model={model} t={t} onSelect={setSelected}
          onTask={onTask} onClose={() => { setSelected(null) }} />}
      </>}
    {model.unavailable === 0 || view === 'graph' ? null
      : <p className={css.hint} role="status">{t(model.unavailable === 1 ? 'workbench.projectMap.unavailable.one' : 'workbench.projectMap.unavailable',
        { count: model.unavailable })}</p>}
  </section>
}

function ItemDetails({ node, model, t, onSelect, onTask, onClose }: Pick<MapViewProps, 'model' | 't' | 'onSelect'> & {
  readonly node: ProjectMapNode
  readonly onClose: () => void
  readonly onTask: (id: string) => void
}) {
  const related = model.edges.filter(edge => edge.source === node.id || edge.target === node.id)
  const taskId = node.taskId
  return <div className={css.details} data-tone={node.tone} role="region" aria-label={t('workbench.projectMap.details')}>
    <header><div><strong>{node.title}</strong><p>{node.phaseTitle ?? t('workbench.projectMap.unassigned')} · {projectNodeStatus(node, t)}</p></div>
      {taskId === null ? null : <Button size="sm" variant="ghost" onClick={() => { onTask(taskId) }}>{t('workbench.projectMap.openTask')}</Button>}
      <Tooltip label={t('reference.close')}><Button size="sm" variant="ghost" aria-label={t('reference.close')} onClick={onClose}>
        <IconCloseOutlineRegular size={14} /></Button></Tooltip></header>
    <div className={css.facts}>
      {node.startedAt === null ? null : <span>{t('workbench.projectMap.started', { date: date(node.startedAt) })}</span>}
      {node.finishedAt === null ? node.activityAt === null ? null : <span>{t('workbench.projectMap.activity', { date: date(node.activityAt) })}</span>
        : <span>{t('workbench.projectMap.finished', { date: date(node.finishedAt) })}</span>}
      {node.dueAt === null ? null : <span>{t('workbench.projectMap.due', { date: date(node.dueAt) })}</span>}
      {!node.cycle ? null : <span className={css.warning}>{t('workbench.projectMap.cycle')}</span>}
      {node.dueAt === null || node.startedAt === null || node.dueAt >= node.startedAt ? null : <span className={css.warning}>{t('workbench.projectMap.dateConflict')}</span>}
    </div>
    {node.acceptance.length === 0 ? null : <div className={css.acceptance}><span>{t('workbench.planAcceptance')}</span><ul>{[...new Set(node.acceptance)].map(rule => <li key={rule}>{rule}</li>)}</ul></div>}
    {node.acceptanceBasis === null ? null : <div className={css.basis}>
      <header><span>{t('workbench.acceptBasis')}</span>{node.acceptanceRecordedAt === null ? null
        : <time dateTime={new Date(node.acceptanceRecordedAt).toISOString()}>{date(node.acceptanceRecordedAt)}</time>}</header>
      <p>{node.acceptanceBasis}</p>
    </div>}
    {related.length === 0 ? null : <div className={css.related}>{related.map((edge) => {
      const other = model.nodes.find(item => item.id === (edge.source === node.id ? edge.target : edge.source)) as ProjectMapNode
      return <button key={edge.id} type="button" onClick={() => { onSelect(other.id) }}>
        <span>{t(edge.kind === 'milestone' ? 'workbench.projectMap.milestoneLink' : edge.kind === 'phase'
          ? 'workbench.projectMap.phaseDependency' : edge.source === node.id ? 'workbench.projectMap.requiredBy' : 'workbench.projectMap.dependency')}</span>
        <span>{edge.source === node.id ? '→' : '←'} {other.title}</span></button>
    })}</div>}
  </div>
}
