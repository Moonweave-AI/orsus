/** Merged people, graph filters, and drawer identities across partial sources. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@moonweaveai/dsh-brand'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { entityId, readEntityId, type OrgEntity } from '../src/page/entity.ts'
import { buildOrgGraph } from '../src/page/graph-model.ts'
import { buildOrgModel, filterPeople, filterRoles, type OrgFilter, type OrgKind } from '../src/page/model.ts'
import { chart, members, roster } from './org.fixture.client.ts'

const all: OrgFilter = { search: '', teamId: '', kind: 'all' }
const model = buildOrgModel(chart, roster, members)
const labels = (filter: OrgFilter, source = model) => buildOrgGraph(source, filter, 'Studio').nodes.map(node => node.label)

describe('organization graph kinds', () => {
  it.each<{ kind: OrgKind; shown: readonly string[] }>([
    { kind: 'role', shown: ['Studio', 'Product', 'Research', 'Lead', 'Reviewer', 'Scout'] },
    { kind: 'agent', shown: ['Studio', 'Product', 'Research', 'Scout', 'Analyst', 'Drifter'] },
    { kind: 'member', shown: ['Studio', 'Product', 'Lead', 'Ada', 'Grace'] },
    { kind: 'archived', shown: labels(all) },
  ])('keeps the $kind nodes and what connects them', ({ kind, shown }) => {
    expect(labels({ ...all, kind })).toEqual(shown)
  })

  it('omits archived teams and their roles, and roots a team under an archived parent at the Space', () => {
    const archived = buildOrgModel({ canEdit: true, circles: chart.circles.map(circle =>
      circle.id === 'product' ? { ...circle, archivedAt: 1 } : circle) }, undefined, [])
    const graph = buildOrgGraph(archived, all, 'Studio')
    expect(graph.nodes.map(node => node.label)).toEqual(['Studio', 'Research', 'Scout', 'Ada', 'Analyst'])
    expect(graph.edges.find(edge => edge.to === 'team:research')?.kind).toBe('HAS_TEAM')
  })
})

describe('merged people', () => {
  it('skips non-human Space members and names roster humans when no directory is readable', () => {
    const service = { ...members[0]!, principalId: 'svc', name: 'Service', human: false }
    expect(buildOrgModel(undefined, undefined, [service]).people).toEqual([])
    const humans = [{ principalId: 'lin', name: 'Lin', spaceRole: 'member', roles: [{ roleId: 'r', role: 'Writer', circleId: 'c', circle: 'Docs' }] }]
    expect(buildOrgModel(undefined, { ...roster, agents: [], humans }, []).people).toEqual([
      { kind: 'human', id: 'lin', name: 'Lin', roles: [{ roleId: 'r', role: 'Writer', teamId: 'c', team: 'Docs' }] },
    ])
  })

  it.each<{ kind: OrgKind; roles: readonly string[]; people: readonly string[] }>([
    { kind: 'agent', roles: ['Scout'], people: ['Analyst', 'Drifter'] },
    { kind: 'member', roles: ['Lead'], people: ['Ada', 'Grace'] },
    { kind: 'unassigned', roles: ['Reviewer'], people: ['Grace', 'Drifter'] },
  ])('filters rows to $kind', ({ kind, roles, people }) => {
    expect(filterRoles(model, { ...all, kind }).map(role => role.name)).toEqual(roles)
    expect(filterPeople(model, { ...all, kind }).map(person => person.name)).toEqual(people)
  })

  it('scopes rows to a team and its sub-teams', () => {
    expect(filterRoles(model, { ...all, teamId: 'research' }).map(role => role.name)).toEqual(['Scout'])
    expect(filterPeople(model, { ...all, teamId: 'product' }).map(person => person.name)).toEqual(['Ada', 'Analyst'])
  })
})

describe('drawer identity', () => {
  it.each<OrgEntity>([
    { type: 'team', id: 'a:b' }, { type: 'role', id: 'r' }, { type: 'member', id: 'm' }, { type: 'invite' },
    { type: 'new-team' }, { type: 'new-team', parentId: 'p' }, { type: 'new-role' }, { type: 'new-role', teamId: 't' },
  ])('round-trips $type', (entity) => {
    expect(readEntityId(entityId(entity))).toEqual(entity)
  })

  it.each(['plain', 'team:', 'other:x'])('rejects %s', (id) => {
    expect(readEntityId(brandString<PeekId>(id))).toBeUndefined()
  })
})
