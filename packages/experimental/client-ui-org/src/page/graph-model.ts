/** Nodes and edges of the organization graph. */

import { assertNever } from '@moonweaveai/dsh-util-values'
import { isArchived, matchesSearch, teamScope, type OrgFilter, type OrgModel, type OrgPerson } from './model.ts'

/** Node categories, in legend order. */
export const graphKinds = [
  'space', 'team', 'role', 'vacant', 'agent', 'agentUnassigned', 'member', 'memberUnassigned',
] as const

/** One node category. */
export type OrgGraphKind = typeof graphKinds[number]

/** Entity a node opens. */
export interface OrgGraphTarget {
  readonly type: 'team' | 'role' | 'agent' | 'member'
  readonly id: string
}

/** One graph node. */
export interface OrgGraphNode {
  readonly key: string
  readonly kind: OrgGraphKind
  readonly label: string
  /** Absent for the Space node. */
  readonly target?: OrgGraphTarget
}

/** One directed relation. */
export interface OrgGraphEdge {
  readonly from: string
  readonly to: string
  readonly kind: 'HAS_TEAM' | 'SUB_TEAM' | 'HAS_ROLE' | 'HOLDS_ROLE' | 'UNASSIGNED_AGENT' | 'UNASSIGNED_MEMBER'
}

/** The filtered graph. */
export interface OrgGraph {
  readonly nodes: readonly OrgGraphNode[]
  readonly edges: readonly OrgGraphEdge[]
}

/** Key of the Space node. */
export const SPACE_NODE = 'space'

function personKind(person: OrgPerson): OrgGraphKind {
  if (person.kind === 'agent') return person.roles.length === 0 ? 'agentUnassigned' : 'agent'
  return person.roles.length === 0 ? 'memberUnassigned' : 'member'
}

function matchesKind(filter: OrgFilter['kind'], kind: OrgGraphKind): boolean {
  switch (filter) {
    case 'all':
    case 'archived': return true
    case 'team': return kind === 'team'
    case 'role': return kind === 'role' || kind === 'vacant'
    case 'agent': return kind === 'agent' || kind === 'agentUnassigned'
    case 'member': return kind === 'member' || kind === 'memberUnassigned'
    case 'unassigned': return kind === 'vacant' || kind === 'agentUnassigned' || kind === 'memberUnassigned'
    /* v8 ignore next -- closed-union backstop. */
    default: return assertNever(filter)
  }
}

/**
 * Build the graph of active teams, their roles, and people. Matching nodes keep the nodes that connect them to the Space.
 * @param model - merged organization.
 * @param filter - shared filter with a kind the graph offers.
 * @param spaceName - label of the Space node.
 * @returns the Space node, the matching nodes, and the edges between them.
 */
export function buildOrgGraph(model: OrgModel, filter: OrgFilter, spaceName: string): OrgGraph {
  const nodes = new Map<string, OrgGraphNode>([[SPACE_NODE, { key: SPACE_NODE, kind: 'space', label: spaceName }]])
  const edges: OrgGraphEdge[] = []
  /** Nodes each node needs to stay connected. */
  const parents = new Map<string, string[]>()
  const link = (from: string, to: string, kind: OrgGraphEdge['kind']): void => {
    edges.push({ from, to, kind })
  }
  const requires = (child: string, parent: string): void => {
    parents.set(child, [...parents.get(child) ?? [], parent])
  }
  const scope = teamScope(model.teams, filter.teamId)
  const matched: string[] = []
  const add = (node: OrgGraphNode, inScope: boolean): void => {
    nodes.set(node.key, node)
    if (inScope && matchesKind(filter.kind, node.kind) && matchesSearch(filter.search, node.label)) matched.push(node.key)
  }
  const teams = model.teams.filter(team => !team.archived)
  const active = new Set(teams.map(team => team.id))
  for (const team of teams) {
    const key = `team:${team.id}`
    add({ key, kind: 'team', label: team.name, target: { type: 'team', id: team.id } }, scope?.has(team.id) !== false)
    const parent = team.parentId !== undefined && active.has(team.parentId) ? `team:${team.parentId}` : SPACE_NODE
    link(parent, key, parent === SPACE_NODE ? 'HAS_TEAM' : 'SUB_TEAM')
    requires(key, parent)
  }
  for (const role of model.roles) {
    if (role.archived) continue
    const key = `role:${role.id}`
    add({ key, kind: role.filled ? 'role' : 'vacant', label: role.name, target: { type: 'role', id: role.id } },
      scope?.has(role.teamId) !== false)
    link(`team:${role.teamId}`, key, 'HAS_ROLE')
    requires(key, `team:${role.teamId}`)
  }
  for (const person of model.people) {
    if (isArchived(person)) continue
    const key = `person:${person.kind}:${person.id}`
    const held = person.roles.filter(role => nodes.has(`role:${role.roleId}`))
    add({
      key, kind: personKind(person), label: person.name,
      target: { type: person.kind === 'agent' ? 'agent' : 'member', id: person.id },
    }, scope === undefined || held.some(role => scope.has(role.teamId)))
    if (person.roles.length === 0) {
      link(SPACE_NODE, key, person.kind === 'agent' ? 'UNASSIGNED_AGENT' : 'UNASSIGNED_MEMBER')
    }
    for (const role of held) {
      link(key, `role:${role.roleId}`, 'HOLDS_ROLE')
      if (scope?.has(role.teamId) !== false) requires(key, `role:${role.roleId}`)
    }
  }
  const kept = new Set([SPACE_NODE])
  const keep = (key: string): void => {
    if (kept.has(key)) return
    kept.add(key)
    for (const parent of parents.get(key) ?? []) keep(parent)
  }
  for (const key of matched) keep(key)
  return {
    nodes: [...nodes.values()].filter(node => kept.has(node.key)),
    edges: edges.filter(edge => kept.has(edge.from) && kept.has(edge.to)),
  }
}
