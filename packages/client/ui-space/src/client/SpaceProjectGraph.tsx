/** Progressive project exploration over the same authorized graph queries available to Agents. */
import { useMemo, useState } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { ProjectGraphNode, ProjectGraphResult } from '@moonweaveai/dsh-project-graph/types'
import { Button, Input, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import type { SpaceInjected } from './index.ts'
import { SpaceProjectForceGraph } from './SpaceProjectForceGraph.tsx'
import { projectGraphAddress } from './project-graph-resource.ts'
import { projectGraphEdgeKinds, projectGraphModel, projectGraphNodeKinds, projectGraphNodeLabel,
  projectGraphReference, projectGraphState } from './project-graph-presentation.ts'
import css from './SpaceProjectMap.module.css'

type GraphProps = Pick<SpaceInjected, 't' | 'openPage' | 'openSession' | 'openContentReference'>
  & Partial<Pick<SpaceInjected, 'openGraphDataReference'>>
  & Pick<PropsRuntime<'main'>, 'useResource'> & {
    readonly spaceId: string
    readonly actions: Pick<SpaceInjected['actions'], 'refresh'>
    readonly actorId: string
    readonly projectId: string
    readonly onTask: (id: string) => void
    readonly phases?: readonly { readonly id: string; readonly title: string }[]
    readonly owners?: readonly { readonly id: string; readonly title: string }[]
  }

/**
 * Open one bounded overview, neighborhood or continuation at a time; source reads remain explicit.
 * @param props - current person and project, shared resource hook, and existing authorized destinations.
 * @returns a force graph with keyboard selection, source freshness and exact evidence navigation.
 */
export function SpaceProjectGraph(props: GraphProps) {
  const { t, spaceId, actorId, projectId, useResource, actions } = props
  const [focus, setFocus] = useState<string | null>(null), [cursor, setCursor] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState(''), [kind, setKind] = useState(''), [relation, setRelation] = useState('')
  const [phase, setPhase] = useState(''), [owner, setOwner] = useState(''), [state, setState] = useState('')
  const resource = useResource<'project-graph'>(projectGraphAddress(spaceId, actorId, projectId,
    { ...(focus === null ? {} : { focus }), ...(cursor === null ? {} : { cursor }),
      ...(query === '' ? {} : { query }), ...(kind === '' ? {} : { nodeKind: kind }), ...(relation === '' ? {} : { edgeKind: relation }),
      ...(phase === '' ? {} : { phaseId: phase }), ...(owner === '' ? {} : { ownerId: owner }), ...(state === '' ? {} : { state }) }))
  const inspected = useResource<'project-graph'>(selected === null ? '' : projectGraphAddress(spaceId, actorId, projectId, { nodeId: selected }))
  const unavailable = resource.status === 'failed' || resource.status === 'none'
  const denied = resource.status === 'failed' && (resource.failure?.code.startsWith('project-graph/') === true
    || resource.failure?.code.includes('forbidden') === true || resource.failure?.code === 'remote-access/denied')
  const data = denied ? undefined : resource.value
  const model = useMemo(() => data === undefined ? null : projectGraphModel(data, t), [data, t])
  const detail = inspected.status !== 'failed' ? inspected.value?.nodes.find(node => node.id === selected) : undefined
  const current = inspected.status === 'failed' ? undefined : detail ?? data?.nodes.find(node => node.id === selected)
  const nodeKinds = [...new Set(data?.nodes.map(node => node.kind) ?? [])]
  const phaseOptions = props.phases ?? data?.nodes.filter(node => node.kind === 'phase').map(node => ({ id: node.id, title: node.title })) ?? []
  const ownerOptions = props.owners ?? data?.nodes.filter(node => node.kind === 'member').map(node => ({ id: node.entityId, title: node.title })) ?? []
  const states = ['draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled',
    'not_started', 'in_progress', 'accepted', 'needs_attention', 'awaiting_acceptance', 'active']
  const updateFilter = (change: () => void): void => { change(); setFocus(null); setCursor(null); setSelected(null) }
  const clearFilters = (): void => { setKind(''); setRelation(''); setQuery(''); setPhase(''); setOwner(''); setState('') }
  const reset = (): void => { setFocus(null); setCursor(null); setSelected(null); clearFilters() }
  const expand = (id: string): void => { setFocus(id); setCursor(null); setSelected(null); clearFilters() }
  return <div>
    {!unavailable ? null : <p className={css.hint} role="alert">{t('projectGraph.failed')}
      <Button size="sm" variant="ghost" onClick={() => { reset(); void actions.refresh() }}>{t('reference.retry')}</Button></p>}
    <div className={css.graphControls}>
      <Input value={query} aria-label={t('projectGraph.search')} placeholder={t('projectGraph.search')}
        onChange={(event) => { updateFilter(() => { setQuery(event.target.value) }) }} />
      <label>{t('projectGraph.nodeKind')}<select value={kind} onChange={(event) => { updateFilter(() => { setKind(event.target.value) }) }}>
        <option value="">{t('projectGraph.all')}</option>{projectGraphNodeKinds.map(item => <option key={item} value={item}>{t(`projectGraph.kind.${item}`)}</option>)}
      </select></label>
      <label>{t('projectGraph.relation')}<select value={relation} onChange={(event) => { updateFilter(() => { setRelation(event.target.value) }) }}>
        <option value="">{t('projectGraph.all')}</option>{projectGraphEdgeKinds.map(item => <option key={item} value={item}>{t(`projectGraph.edge.${item}`)}</option>)}
      </select></label>
      <label>{t('projectGraph.phase')}<select value={phase} onChange={(event) => { updateFilter(() => { setPhase(event.target.value) }) }}>
        <option value="">{t('projectGraph.all')}</option>{phaseOptions.map(node => <option key={node.id} value={node.id}>{node.title}</option>)}
      </select></label>
      <label>{t('projectGraph.owner')}<select value={owner} onChange={(event) => { updateFilter(() => { setOwner(event.target.value) }) }}>
        <option value="">{t('projectGraph.all')}</option>{ownerOptions.map(node => <option key={node.id} value={node.id}>{node.title}</option>)}
      </select></label>
      <label>{t('projectGraph.state')}<select value={state} onChange={(event) => { updateFilter(() => { setState(event.target.value) }) }}>
        <option value="">{t('projectGraph.all')}</option>{states.map(item => <option key={item} value={item}>{projectGraphState(item, t)}</option>)}
      </select></label>
      {focus === null && cursor === null ? null : <Button size="sm" variant="ghost" onClick={reset}>{t('projectGraph.overview')}</Button>}
    </div>
    {data === undefined ? unavailable ? null : <div className={css.loading}><StateDot state="ongoing" size={20} /></div> : <>
      <p className={css.hint} role="status">{t('projectGraph.freshness', { date: new Date(data.projection.observedAt).toLocaleString() })}
        {' · '}{t('projectGraph.visible', { count: model?.nodes.length ?? 0, total: data.totalNodes })}
        {data.truncated ? ` · ${t('projectGraph.bounded')}` : ''}</p>
      <div className={css.legend}>{nodeKinds.map(item => <span key={item}
        data-tone={model?.nodes.find(node => node.kind === item)?.tone ?? -1}>
        <i className={item === 'milestone' || item === 'decision' ? css.milestoneSymbol : css.taskSymbol} />{t(`projectGraph.kind.${item}`)}
      </span>)}</div>
      {model === null || model.nodes.length === 0 ? <p className={css.hint}>{t('projectGraph.noMatches')}</p>
        : <SpaceProjectForceGraph model={model} selected={selected} t={t} onSelect={setSelected} />}
      <label className={css.itemPicker}>{t('projectGraph.items')}<select value={model?.nodes.some(node => node.id === selected) === true ? selected ?? '' : ''}
        onChange={(event) => { setSelected(event.target.value || null) }}><option value="">{t('workbench.projectMap.selectItem')}</option>
        {data.nodes.map(node => <option key={node.id} value={node.id}>{node.title} · {projectGraphNodeLabel(node, t)}</option>)}
      </select></label>
      <div className={css.graphActions}>
        <p className={css.hint}>{t('projectGraph.filterScope')}</p>
        {data.nextCursor === null ? null : <Button size="sm" variant="ghost" onClick={() => {
          setCursor(data.nextCursor); setSelected(null)
        }}>{t('projectGraph.nextPage')}</Button>}
      </div>
      {inspected.status !== 'failed' ? null : <p className={css.hint} role="alert">{t('projectGraph.failed')}</p>}
      {current === undefined ? null : <GraphDetails key={current.id} {...props} node={current} graph={inspected.value ?? data}
        onSelect={setSelected} onExpand={expand} onClose={() => { setSelected(null) }} />}
    </>}
  </div>
}

function GraphDetails({ node, graph, t, spaceId, onTask, openPage, openSession, openContentReference, openGraphDataReference,
  onSelect, onExpand, onClose }:
  GraphProps & {
    readonly node: ProjectGraphNode
    readonly graph: ProjectGraphResult
    readonly onSelect: (id: string) => void
    readonly onExpand: (id: string) => void
    readonly onClose: () => void
  }) {
  const [error, setError] = useState<string | null>(null)
  const reference = projectGraphReference(node, spaceId)
  const fileReference = node.reference?.target.sourceKind === 'files' ? node.reference : undefined
  const sessionId = node.details['sessionId']
  const links = graph.edges.filter(edge => edge.source === node.id || edge.target === node.id)
  const basis = node.details['basis']
  const acceptance = node.details['acceptance']
  const currentAcceptance = typeof acceptance === 'object' && acceptance !== null && !Array.isArray(acceptance)
    ? acceptance['current'] : undefined
  const reason = typeof acceptance === 'object' && acceptance !== null && !Array.isArray(acceptance)
    ? acceptance['reason'] : undefined
  const workingCopy = node.details['workingCopy']
  const outputDrift = typeof workingCopy === 'object' && workingCopy !== null && !Array.isArray(workingCopy)
    && Array.isArray(workingCopy['outputPageIds']) && workingCopy['outputPageIds'].length > 0
  const criteria = node.details['criteria']
  const criterionCounts = typeof criteria === 'object' && criteria !== null && !Array.isArray(criteria)
    && typeof criteria['total'] === 'number' && typeof criteria['passed'] === 'number'
    && typeof criteria['failed'] === 'number' && typeof criteria['undetermined'] === 'number'
    ? { total: criteria['total'], passed: criteria['passed'], failed: criteria['failed'], undetermined: criteria['undetermined'] } : null
  const historical = node.details['historicalAcceptance']
  const historicallyAccepted = typeof historical === 'object' && historical !== null && !Array.isArray(historical)
    && historical['accepted'] === true
  const acceptancePending = currentAcceptance === false
    || currentAcceptance !== true && node.details['recheckRequired'] === true
  return <div className={css.details} role="region" aria-label={t('workbench.projectMap.details')}>
    <header><div><strong>{node.title}</strong><p>{projectGraphNodeLabel(node, t)}{node.state === null ? '' : ` · ${projectGraphState(node.state, t)}`}</p></div>
      <Button size="sm" variant="ghost" onClick={() => { onExpand(node.id) }}>{t('projectGraph.expand')}</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>{t('reference.close')}</Button></header>
    <div className={css.facts}>
      <span>{t('projectGraph.sourceRevision', { revision: node.sourceRevision })}</span>
      {criterionCounts === null ? null : <span>{t('projectGraph.criteriaCoverage', criterionCounts)}</span>}
      {node.reference === undefined || reference !== null || fileReference !== undefined && openGraphDataReference !== undefined
        ? null : <span>{t('projectGraph.noDestination')}</span>}
      {node.kind !== 'task' ? null : <span>{t('projectGraph.execution', { state: projectGraphState(node.state ?? '', t) })}</span>}
      {node.kind !== 'task' ? null : <span>{t('projectGraph.acceptance', { state: acceptancePending
        ? t(historicallyAccepted ? 'teams.acceptance.historicalPending' : 'workbench.stage.needs_attention') : currentAcceptance === true || node.details['acceptedAt'] !== null && node.details['acceptedAt'] !== undefined
          ? t(typeof node.details['candidateId'] === 'string' ? 'teams.acceptance.selectedAccepted' : 'workbench.stage.accepted') : t('workbench.milestonePending') })}</span>}
    </div>
    {node.kind !== 'task' || reason !== 'recheck_required' && reason !== 'artifact_changed' && reason !== 'evidence_missing'
      ? null : <p role="status">{t(`teams.acceptance.${reason}`)}</p>}
    {outputDrift ? <p role="status">{t('teams.acceptance.workingCopy')}</p> : null}
    {typeof basis !== 'string' ? null : <div className={css.basis}><span>{t('workbench.acceptBasis')}</span><p>{basis}</p></div>}
    <div className={css.graphActions}>
      {node.kind === 'task' ? <Button size="sm" variant="ghost" onClick={() => { onTask(node.entityId) }}>{t('workbench.projectMap.openTask')}</Button>
        : node.kind === 'project' ? <Button size="sm" variant="ghost" onClick={() => { openPage(node.entityId) }}>{t('workbench.openProject')}</Button> : null}
      {typeof sessionId !== 'string' ? null : <Button size="sm" variant="ghost" onClick={() => { openSession(sessionId) }}>{t('projectGraph.openSession')}</Button>}
      {reference === null && (fileReference === undefined || openGraphDataReference === undefined) ? null : <Button size="sm" variant="ghost"
        onClick={() => {
          setError(null)
          const opened = reference !== null ? openContentReference(contentReferenceLink(reference))
            : fileReference !== undefined && openGraphDataReference !== undefined
              ? openGraphDataReference(fileReference) : Promise.resolve()
          void opened.catch((cause: unknown) => {
            setError(reference === null && cause instanceof Error ? cause.message : t('projectGraph.evidenceFailed'))
          })
        }}>{t(reference?.type === 'session' ? 'projectGraph.openSession'
          : node.reference?.selection.mode === 'pinned' ? 'projectGraph.openEvidence' : 'reference.openSource')}</Button>}
    </div>
    {error === null ? null : <p className={css.warning} role="alert">{error}</p>}
    {!graph.truncated ? null : <p className={css.hint}>{t('projectGraph.bounded')}</p>}
    {links.length === 0 ? null : <div className={css.related}>{links.map((edge) => {
      const other = graph.nodes.find(item => item.id === (edge.source === node.id ? edge.target : edge.source))
      return other === undefined ? null : <button key={edge.id} type="button" onClick={() => { onSelect(other.id) }}>
        <span>{t(`projectGraph.edge.${edge.kind}`)}</span><span>{edge.source === node.id ? '→' : '←'} {other.title}</span></button>
    })}</div>}
  </div>
}
