/** Graph and activity labels keep source facts and name only what the source declares. */
import { expect, it } from 'vitest'
import type { ProjectGraphNode, ProjectGraphResult } from '@moonweaveai/cantilune-project-graph/types'
import type { TeamActivity } from '@moonweaveai/cantilune-space/types'
import type { DataObject, DataReference } from '@moonweaveai/cantilune-data-tree/types'
import { mergeProjectGraph, projectGraphFileReference, projectGraphModel, projectGraphNodeLabel, projectGraphReference,
  projectGraphState } from '../src/client/project-graph-presentation.ts'
import { teamActivityText, teamModelName } from '../src/client/team-presentation.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const t = (key: SpaceKey): string => en[key]
const node = (value: object): ProjectGraphNode => ({ id: 'node', kind: 'task', title: 'Node', state: null, details: {},
  entityId: 'entity', sourceRevision: 'revision', reference: null, ...value }) as object as ProjectGraphNode
const graph = (value: object): ProjectGraphResult => ({ projectId: 'project', graphRevision: 'first', nodes: [], edges: [],
  ...value }) as object as ProjectGraphResult

it('names every declared graph state and preserves an unknown one', () => {
  expect(['accepted', 'awaiting_acceptance', 'needs_attention', 'not_started', 'in_progress', 'unmapped', 'active', 'superseded',
    'queued', 'external-state'].map(state => projectGraphState(state, t))).toEqual([en['workbench.stage.accepted'],
    en['workbench.milestonePending'], en['workbench.stage.needs_attention'], en['workbench.stage.not_started'],
    en['workbench.stage.in_progress'], en['workbench.stage.unmapped'], en['workbench.plan.active'],
    en['workbench.plan.superseded'], en['status.queued'], 'external-state'])
})

it('names verification tasks only from a declared verification kind', () => {
  const label = (details: object): string => projectGraphNodeLabel(node({ details }), t)
  expect(label({ taskRole: 'verification', verificationFor: { kind: 'milestone' } })).toBe(en['teams.verification.milestone'])
  expect(label({ taskRole: 'verification', verificationFor: { kind: 'delivery' } })).toBe(en['teams.verification.delivery'])
  for (const verificationFor of [{ kind: 'other' }, null, [], 'milestone']) {
    expect(label({ taskRole: 'verification', verificationFor })).toBe(en['projectGraph.kind.task'])
  }
})

it('draws only edges between returned nodes and merges one matching neighborhood', () => {
  const edge = { id: 'edge', kind: 'DEPENDS_ON', source: 'a', target: 'b' }
  const model = projectGraphModel(graph({ nodes: [node({ id: 'a', title: 'First', state: 'done' }), node({ id: 'b', title: 'Second' })],
    edges: [edge, { ...edge, id: 'hidden', target: 'missing' }] }), t)
  expect(model.edges.map(item => item.id)).toEqual(['edge'])
  expect(model.edges[0]?.description).toContain('Second')
  const overview = graph({ nodes: [node({ id: 'a' })] })
  const neighbor = graph({ nodes: [node({ id: 'b' })], edges: [edge] })
  expect(mergeProjectGraph(overview, neighbor).nodes.map(item => item.id)).toEqual(['a', 'b'])
  expect(mergeProjectGraph(overview, graph({ ...neighbor, graphRevision: 'second' }))).toBe(overview)
  expect(mergeProjectGraph(overview, graph({ ...neighbor, projectId: 'another' }))).toBe(overview)
})

it('opens sessions, pinned pages, and current mounted files only from matching sources', () => {
  const reference = (sourceKind: string, selection: object = { mode: 'current' }): DataReference => ({
    target: { sourceKind, scopeId: 'scope', objectId: 'object' }, selection }) as object as DataReference
  expect(projectGraphReference(node({ reference: reference('session') }))).toEqual({ type: 'session', sessionId: 'object' })
  expect(projectGraphReference(node({ reference: reference('space', { mode: 'pinned', versionId: 'version' }) })))
    .toEqual({ type: 'page', spaceId: 'scope', pageId: 'object', revisionId: 'version' })
  expect(projectGraphReference(node({ reference: reference('files') }))).toBeNull()
  expect(projectGraphReference(node({}))).toBeNull()
  const files = reference('files')
  const object = (value: object): DataObject => ({ target: files.target, kind: 'file', path: 'notes/a.md', ...value }) as object as DataObject
  expect(projectGraphFileReference('space', files, object({}))).toMatchObject({ kind: 'file', path: 'notes/a.md' })
  expect(projectGraphFileReference('space', files, object({ kind: 'container' }))).toMatchObject({ kind: 'directory' })
  for (const value of [{ deleted: true }, { path: undefined }, { kind: 'record' }, { target: { ...files.target, objectId: 'moved' } }]) {
    expect(projectGraphFileReference('space', files, object(value))).toBeNull()
  }
})

it('shows the configured model name and says when its route is loading or unavailable', () => {
  const catalog = { groups: [{ id: 'provider', models: [{ id: 'model', name: 'Friendly model' }] }] } as object as
    Parameters<typeof teamModelName>[1]
  expect(teamModelName('provider/model', catalog, t)).toBe('Friendly model')
  expect(teamModelName('provider/removed', catalog, t)).toBe(en['teams.modelUnavailable'])
  expect(teamModelName(null, null, t)).toBe(en['agent.modelsLoading'])
})

it('localizes a run status that only repeats its action and keeps other run details', () => {
  const activity = (action: string, detail: string): TeamActivity => ({ actorId: 'member', actorName: 'Maya', action, detail }) as object as TeamActivity
  expect(teamActivityText(activity('run-failed', 'failed'), t)).toEqual({ actor: 'Maya',
    action: en['teams.action.failed'], detail: en['teams.action.failed'] })
  expect(teamActivityText(activity('run-failed', 'Model quota'), t).detail).toBe('Model quota')
  expect(teamActivityText(activity('unlisted', 'Kept detail'), t)).toMatchObject({ action: en['teams.action.other'], detail: 'Kept detail' })
  expect(teamActivityText(activity('login', 'succeeded: signed in'), t).detail).toBe(en['teams.outcome.succeeded'])
})
