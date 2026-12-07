// @vitest-environment jsdom
/** Bounded project exploration retains source versions and distinct execution and acceptance facts. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ResourceSnapshot } from '@moonweaveai/cantilune-client-resources/client'
import type { ProjectGraphEdgeId, ProjectGraphNode, ProjectGraphNodeId, ProjectGraphResult } from '@moonweaveai/cantilune-project-graph/types'
import type { DataObject, DataReference } from '@moonweaveai/cantilune-data-tree/types'
import { parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { SpaceProjectGraph } from '../src/client/SpaceProjectGraph.tsx'
import { projectGraphFileReference, projectGraphModel, projectGraphNodeLabel, projectGraphReference } from '../src/client/project-graph-presentation.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

// Stands in for the chart: one control per drawn node reports the same activation as a node click.
vi.mock('../src/client/SpaceProjectForceGraph.tsx', () => ({
  SpaceProjectForceGraph: (graph: {
    model: { nodes: readonly { id: string }[] }
    onSelect: (id: string) => void
    onExpand: (id: string) => void
  }) => <>
    {graph.model.nodes.map(item => <button type="button" key={item.id} onClick={() => { graph.onSelect(item.id) }}>chart {item.id}</button>)}
    {graph.model.nodes.map(item => <button type="button" key={`expand-${item.id}`} onClick={() => { graph.onExpand(item.id) }}>expand {item.id}</button>)}
    <button type="button" onClick={() => { graph.onExpand('withdrawn-node') }}>expand a withdrawn node</button>
  </>,
}))
afterEach(cleanup)
const id = (value: string): ProjectGraphNodeId => value as ProjectGraphNodeId
const edgeId = (value: string): ProjectGraphEdgeId => value as ProjectGraphEdgeId
const node = (key: string, kind: ProjectGraphNode['kind'], details: ProjectGraphNode['details'] = {}): ProjectGraphNode => ({
  id: id(key), entityId: key, kind, title: key, sourceRevision: 'source:1', state: kind === 'task' ? 'done' : null, details,
})
function graph(): ProjectGraphResult {
  return { projectId: 'project', graphRevision: 'g:1' as ProjectGraphResult['graphRevision'],
    projection: { status: 'current', consistency: 'observed', observedAt: '2026-10-01T00:00:00Z', sourceWatermarks: { project: '1' } },
    nodes: [node('Task', 'task', { recheckRequired: true, acceptedAt: '2026-09-30' }), node('Review', 'review'),
      { ...node('Evidence', 'data-reference'), reference: { target: { sourceKind: 'space', scopeId: 'space', objectId: 'output' },
        selection: { mode: 'pinned', versionId: 'exact-revision' } } }],
    edges: [{ id: edgeId('review-task'), kind: 'REVIEWS', source: id('Review'), target: id('Task'), details: {} },
      { id: edgeId('review-evidence'), kind: 'SUPPORTED_BY', source: id('Review'), target: id('Evidence'), details: {} }],
    totalNodes: 300, totalEdges: 500, nextCursor: 'next' as ProjectGraphResult['nextCursor'], truncated: true, unchanged: false, summary: {} }
}
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
function props(snapshot: ResourceSnapshot<ProjectGraphResult>): ComponentProps<typeof SpaceProjectGraph> {
  return { spaceId: 'space', actorId: 'owner', projectId: 'project', t,
    useResource: vi.fn().mockReturnValue(snapshot),
    actions: { refresh: vi.fn().mockResolvedValue(undefined) },
    openPage: vi.fn(), openSession: vi.fn(), openContentReference: vi.fn().mockResolvedValue(undefined), onTask: vi.fn() }
}

it('draws source query results and typed evidence links without changing exact revisions', () => {
  const result = graph()
  const projected = projectGraphModel(result, t)
  expect(projected.nodes.map(item => item.id)).toEqual(['Task', 'Review', 'Evidence'])
  expect(projected.edges.map(item => item.kind)).toEqual(['REVIEWS', 'SUPPORTED_BY'])
  expect(projectGraphReference(result.nodes[2]!)).toEqual({ type: 'page', spaceId: 'space', pageId: 'output', revisionId: 'exact-revision' })
  expect(projectGraphReference(result.nodes[0]!)).toBeNull()
})

it('shows source freshness and state, and expands one neighborhood at a time', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value: 'Task' } })
  expect(within(screen.getByRole('region', { name: en['workbench.projectMap.details'] })).getByText('Task · Done')).toBeTruthy()
  expect(input.onTask).not.toHaveBeenCalled()
  expect(screen.getByText(/Showing 3 of 300 items/)).toBeTruthy()
  expect(screen.getByText(/Sources checked/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.expand'] }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('focus=Task'))
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.nextPage'] }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('cursor=next'))
})

it('merges an authorized neighborhood and removes its extra nodes on collapse', () => {
  const overview = graph()
  const nearby = node('Neighbor', 'milestone')
  const expansion = { ...overview, nodes: [overview.nodes[0]!, nearby],
    edges: [{ id: edgeId('contains'), kind: 'CONTAINS' as const, source: id('Task'), target: nearby.id, details: {} }] }
  const live = (value: ProjectGraphResult): ResourceSnapshot<ProjectGraphResult> => ({ status: 'live', value, failure: undefined })
  const input = props(live(overview))
  vi.mocked(input.useResource).mockImplementation(address =>
    live(address.includes('focus=') ? expansion : overview))
  render(<SpaceProjectGraph {...input} />)
  const picker = screen.getByRole('combobox', { name: en['projectGraph.items'] })
  fireEvent.change(picker, { target: { value: 'Task' } })
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.expand'] }))
  expect(within(picker).getByRole('option', { name: 'Neighbor · Milestone' })).toBeTruthy()
  expect(within(picker).getByRole('option', { name: 'Review · Review' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['work.graph.collapse'] }))
  expect(within(picker).queryByRole('option', { name: 'Neighbor · Milestone' })).toBeNull()
})

it('keeps full-project type and state queries available through the compact controls', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  const kinds = within(screen.getByRole('group', { name: en['projectGraph.nodeKind'] }))
  fireEvent.click(kinds.getByRole('button', { name: /Task/u }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('nodeKind=task'))
  vi.mocked(input.useResource).mockClear()
  fireEvent.click(kinds.getByRole('button', { name: en['projectGraph.all'] }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('projectId=project'))
  expect(input.useResource).not.toHaveBeenCalledWith(expect.stringContaining('nodeKind='))
  fireEvent.click(screen.getByText(en['work.graph.filters']))
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.state'] }), { target: { value: 'done' } })
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('state=done'))
})

it('opens the fixed evidence version and hides retained data after access rejection', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  const view = render(<SpaceProjectGraph {...input} />)
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value: 'Evidence' } })
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.openEvidence'] }))
  expect(input.openContentReference).toHaveBeenCalledWith(expect.stringContaining('exact-revision'))
  view.rerender(<SpaceProjectGraph {...props({ status: 'failed', value: graph(),
    failure: new RemoteError('data/forbidden', 'Access withdrawn', {}) })} />)
  expect(screen.queryByRole('combobox', { name: en['projectGraph.items'] })).toBeNull()
  expect(screen.queryByText('Evidence')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(en['projectGraph.failed'])
})

it('queries unloaded project facts and preserves the focused search while the new batch loads', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  const view = render(<SpaceProjectGraph {...input} />)
  const search = screen.getByRole('textbox', { name: en['projectGraph.search'] })
  search.focus()
  fireEvent.change(search, { target: { value: 'unloaded task' } })
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('query=unloaded+task'))
  view.rerender(<SpaceProjectGraph {...props({ status: 'loading', value: undefined, failure: undefined })} />)
  expect(screen.getByRole('textbox', { name: en['projectGraph.search'] })).toBe(search)
  expect(search).toHaveProperty('value', 'unloaded task')
  expect(document.activeElement).toBe(search)
})

it('opens a clicked task node in the task preview and only selects other nodes', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  fireEvent.click(screen.getByRole('button', { name: 'chart Review' }))
  expect(input.onTask).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'chart Task' }))
  expect(input.onTask).toHaveBeenCalledExactlyOnceWith('Task')
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.openTask'] }))
  expect(input.onTask).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: en['reference.close'] }))
  expect(screen.queryByRole('region', { name: en['workbench.projectMap.details'] })).toBeNull()
})

it('labels generated verification roles without reclassifying unmarked tasks by their title', () => {
  const result = graph()
  const verification = node('Task', 'task', { taskRole: 'verification', verificationFor: {
    projectRunId: 'project-run', projectId: 'project', kind: 'delivery', milestoneId: null,
  } })
  const source = { ...result, nodes: [verification], edges: [] }
  expect(projectGraphModel(source, t).nodes[0]?.title).toBe('Task · Delivery verification')
  expect(projectGraphNodeLabel(node('Delivery verification', 'task'), t)).toBe(en['projectGraph.kind.task'])
  render(<SpaceProjectGraph {...props({ status: 'live', value: source, failure: undefined })} />)
  expect(screen.getByRole('option', { name: 'Task · Delivery verification' })).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value: 'Task' } })
  const inspector = within(screen.getByRole('region', { name: en['workbench.projectMap.details'] }))
  expect(inspector.getByText('Delivery verification · Done')).toBeTruthy()
})

it('opens a current mounted root through the existing directory destination', () => {
  const result = graph()
  const root: ProjectGraphNode = { ...node('Source folder', 'data-reference'), reference: {
    target: { sourceKind: 'files', scopeId: 'mounted-source', objectId: 'root' }, selection: { mode: 'current' } } }
  const input = props({ status: 'live', value: { ...result, nodes: [root], edges: [] }, failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value: root.id } })
  fireEvent.click(screen.getByRole('button', { name: en['reference.openSource'] }))
  expect(vi.mocked(input.openContentReference).mock.calls.map(([url]) => parseContentReferenceLink(url))).toEqual([
    { type: 'project', spaceId: 'space', mountId: 'mounted-source', path: '', kind: 'directory' },
  ])
})

it('resolves stable file metadata to its current location without replacing pinned selections', () => {
  const reference: DataReference = { target: { sourceKind: 'files', scopeId: 'mounted-source', objectId: 'stable-file' },
    selection: { mode: 'current' } }
  const object: DataObject = { target: reference.target, name: 'report.md', kind: 'file', path: 'renamed/report.md',
    version: { target: reference.target, versionId: 'file-version', createdAt: 1, availability: 'readable', retention: 'source' } }
  expect(projectGraphFileReference('space', reference, object)).toEqual({ type: 'project', spaceId: 'space',
    mountId: 'mounted-source', path: 'renamed/report.md', kind: 'file' })
  expect(projectGraphFileReference('space', { ...reference, selection: { mode: 'pinned', versionId: 'older' } }, object)).toBeNull()
  expect(projectGraphFileReference('space', reference, { ...object, deleted: true })).toBeNull()
  expect(projectGraphFileReference('space', reference, { ...object, target: { ...object.target, objectId: 'replacement' } })).toBeNull()
})

it('keeps an unavailable pinned mounted version explicit and never opens the current file', async () => {
  const result = graph()
  const pinned: ProjectGraphNode = { ...node('Historical file', 'data-reference'), reference: {
    target: { sourceKind: 'files', scopeId: 'mounted-source', objectId: 'stable-file' }, selection: { mode: 'pinned', versionId: 'old-file-version' } } }
  const input = { ...props({ status: 'live', value: { ...result, nodes: [pinned], edges: [] }, failure: undefined }),
    openGraphDataReference: vi.fn().mockRejectedValue(new Error(en['projectGraph.versionUnavailable'])) }
  render(<SpaceProjectGraph {...input} />)
  fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value: pinned.id } })
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.openEvidence'] }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['projectGraph.versionUnavailable']) })
  expect(input.openGraphDataReference).toHaveBeenCalledWith(pinned.reference)
  expect(input.openContentReference).not.toHaveBeenCalled()
})


it('reports a missing graph provider instead of leaving the project loading', () => {
  const view = props({ status: 'none', value: undefined, failure: undefined })
  render(<SpaceProjectGraph {...view} />)
  expect(screen.getByRole('alert').textContent).toContain(t('projectGraph.failed'))
  fireEvent.click(screen.getByRole('button', { name: t('reference.retry') }))
  expect(view.actions.refresh).toHaveBeenCalledOnce()
})

it('opens source destinations from a selected node and reports a refused file source', async () => {
  const result = graph()
  const files: DataReference = { target: { sourceKind: 'files', scopeId: 'mount', objectId: 'note' },
    selection: { mode: 'pinned', versionId: 'old' } } as object as DataReference
  const session = { target: { sourceKind: 'session', scopeId: 'sessions', objectId: 'run' }, selection: { mode: 'current' } } as object as DataReference
  const nodes = [node('Project', 'project', { sessionId: 'planning' }), { ...node('Run', 'run'), reference: session },
    { ...node('File', 'data-reference'), reference: files }]
  const openGraphDataReference = vi.fn(async () => { throw new Error('That version was removed') })
  const input = { ...props({ status: 'live', value: { ...result, nodes, edges: [] }, failure: undefined }), openGraphDataReference }
  const view = render(<SpaceProjectGraph {...input} />)
  const select = (value: string): void => {
    fireEvent.change(screen.getByRole('combobox', { name: en['projectGraph.items'] }), { target: { value } })
  }
  select('Project')
  fireEvent.click(screen.getByRole('button', { name: en['workbench.openProject'] }))
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.openSession'] }))
  expect(input.openPage).toHaveBeenCalledWith('Project')
  expect(input.openSession).toHaveBeenCalledWith('planning')
  select('Run')
  vi.mocked(input.openContentReference).mockRejectedValueOnce(new Error('Session was deleted'))
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.openSession'] }))
  expect((await screen.findByRole('alert')).textContent).toBe(en['projectGraph.evidenceFailed'])
  select('File')
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.openEvidence'] }))
  expect(openGraphDataReference).toHaveBeenCalledWith(files)
  expect((await screen.findByText('That version was removed')).getAttribute('role')).toBe('alert')
  fireEvent.click(screen.getByRole('button', { name: en['reference.close'] }))
  expect(screen.queryByRole('region', { name: en['workbench.projectMap.details'] })).toBeNull()
  const { openGraphDataReference: _removed, ...withoutReference } = input
  view.rerender(<SpaceProjectGraph {...withoutReference} />)
  select('File')
  expect(screen.getByText(en['projectGraph.noDestination'])).toBeTruthy()
})

it('expands a node opened on the chart, ignores a withdrawn one, and pages without a focused neighborhood', () => {
  const input = props({ status: 'live', value: graph(), failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  fireEvent.click(screen.getByRole('button', { name: 'chart Review' }))
  fireEvent.click(screen.getByRole('button', { name: 'expand a withdrawn node' }))
  expect(input.useResource).not.toHaveBeenCalledWith(expect.stringContaining('focus='))
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.nextPage'] }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('cursor=next'))
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: en['projectGraph.items'] }).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'expand Task' }))
  expect(input.useResource).toHaveBeenCalledWith(expect.stringContaining('focus=Task'))
})

it('says so when the project has no items to draw', () => {
  const input = props({ status: 'live', value: { ...graph(), nodes: [], edges: [], nextCursor: null }, failure: undefined })
  render(<SpaceProjectGraph {...input} />)
  expect(screen.getByText(en['projectGraph.noMatches'])).toBeTruthy()
})
