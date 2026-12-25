/** Project query batches keep source versions and distinct execution and acceptance facts. */
import { expect, it } from 'vitest'
import type { ProjectGraphEdgeId, ProjectGraphNode, ProjectGraphNodeId, ProjectGraphResult } from '@moonweaveai/orsus-project-graph/types'
import type { DataObject, DataReference } from '@moonweaveai/orsus-data-tree/types'
import { mergeProjectGraph, projectGraphFileReference, projectGraphModel, projectGraphNodeLabel,
  projectGraphReference } from '../src/client/project-graph-presentation.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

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
it('draws source query results and typed evidence links without changing exact revisions', () => {
  const result = graph()
  const projected = projectGraphModel(result, t)
  expect(projected.nodes.map(item => item.id)).toEqual(['Task', 'Review', 'Evidence'])
  expect(projected.edges.map(item => item.kind)).toEqual(['REVIEWS', 'SUPPORTED_BY'])
  expect(projectGraphReference(result.nodes[2]!)).toEqual({ type: 'page', spaceId: 'space', pageId: 'output', revisionId: 'exact-revision' })
  expect(projectGraphReference(result.nodes[0]!)).toBeNull()
})

it('merges one neighborhood into the overview only at the same graph revision', () => {
  const overview = graph()
  const nearby = node('Neighbor', 'milestone')
  const expansion = { ...overview, nodes: [overview.nodes[0]!, nearby],
    edges: [{ id: edgeId('contains'), kind: 'CONTAINS' as const, source: id('Task'), target: nearby.id, details: {} }] }
  const merged = mergeProjectGraph(overview, expansion)
  expect(merged.nodes.map(item => item.id)).toEqual(['Task', 'Review', 'Evidence', 'Neighbor'])
  expect(merged.edges.map(item => item.id)).toEqual(['review-task', 'review-evidence', 'contains'])
  expect(mergeProjectGraph(overview, { ...expansion, graphRevision: 'g:2' as ProjectGraphResult['graphRevision'] })).toBe(overview)
})

it('labels generated verification roles without reclassifying unmarked tasks by their title', () => {
  const result = graph()
  const verification = node('Task', 'task', { taskRole: 'verification', verificationFor: {
    projectRunId: 'project-run', projectId: 'project', kind: 'delivery', milestoneId: null,
  } })
  const source = { ...result, nodes: [verification], edges: [] }
  expect(projectGraphModel(source, t).nodes[0]?.title).toBe('Task · Delivery verification')
  expect(projectGraphNodeLabel(node('Delivery verification', 'task'), t)).toBe(en['projectGraph.kind.task'])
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
