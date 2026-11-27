/** Merging, filtering, and graph construction keep standalone agents, vacant roles, and teamless members visible. */
import { describe, expect, it } from 'vitest'
import { buildOrgGraph } from '../src/page/graph-model.ts'
import { buildOrgModel, filterPeople, filterRoles, type OrgFilter } from '../src/page/model.ts'
import { chart, members, roster } from './org.fixture.client.ts'

const all: OrgFilter = { search: '', teamId: '', kind: 'all' }
const model = buildOrgModel(chart, roster, members)
const kinds = (filter: OrgFilter) => buildOrgGraph(model, filter, 'Studio').nodes.map(node => `${node.kind}:${node.label}`)

describe('organization graph', () => {
  it('draws every node kind, with unassigned people linked to the Space', () => {
    expect(kinds(all)).toEqual([
      'space:Studio', 'team:Product', 'team:Research', 'role:Lead', 'vacant:Reviewer', 'role:Scout',
      'member:Ada', 'memberUnassigned:Grace', 'agent:Analyst', 'agentUnassigned:Drifter',
    ])
    expect(buildOrgGraph(model, all, 'Studio').edges.map(edge => edge.kind).filter(kind => kind.startsWith('UNASSIGNED')))
      .toEqual(['UNASSIGNED_MEMBER', 'UNASSIGNED_AGENT'])
  })

  it('keeps a sub-team scope and the nodes connecting it to the Space', () => {
    expect(kinds({ ...all, teamId: 'research' })).toEqual([
      'space:Studio', 'team:Product', 'team:Research', 'role:Scout', 'agent:Analyst',
    ])
  })

  it('shows only vacancies and unassigned people under the unassigned chip', () => {
    expect(kinds({ ...all, kind: 'unassigned' })).toEqual([
      'space:Studio', 'team:Product', 'vacant:Reviewer', 'memberUnassigned:Grace', 'agentUnassigned:Drifter',
    ])
  })

  it('filters rows of the role list and the roster', () => {
    expect(filterRoles(model, { ...all, kind: 'unassigned' }).map(role => role.name)).toEqual(['Reviewer'])
    expect(filterPeople(model, all).map(person => person.name)).toEqual(['Ada', 'Grace', 'Analyst', 'Drifter'])
    expect(filterPeople(model, { ...all, kind: 'archived' }).map(person => person.name)).toEqual(['Retired'])
    expect(filterPeople(model, { ...all, search: 'grace@' }).map(person => person.name)).toEqual(['Grace'])
  })

  it('lists members and roster roles when the chart is not readable', () => {
    const restricted = buildOrgModel(undefined, roster, members)
    expect(restricted.teams).toEqual([])
    expect(restricted.people.find(person => person.name === 'Analyst')?.roles.map(role => role.role)).toEqual(['Scout'])
  })
})
