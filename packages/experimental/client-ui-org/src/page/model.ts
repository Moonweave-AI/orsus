/** Teams, roles, and people merged from the organization chart, the agent roster, and the Space member directory. */

import type { SpaceMemberEntry } from '@moonweaveai/dsh-client-ui-space/client'
import type { AgentRoster, RosterAgent } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { OrgChartView, OrgRoleHolder } from '../chart/types.ts'

/** One team. */
export interface OrgTeam {
  readonly id: string
  readonly revision: number
  readonly name: string
  readonly responsibility: string
  readonly parentId?: string
  readonly archived: boolean
  /** Id of the role whose holder coordinates the team. */
  readonly coordinatorRoleId: string
}

/** One role with its team. */
export interface OrgRole {
  readonly id: string
  readonly name: string
  readonly responsibility: string
  readonly teamId: string
  readonly teamName: string
  /** Whether the role's team is archived. */
  readonly archived: boolean
  /** Whether this is its team's coordinator role. */
  readonly coordinator: boolean
  readonly filled: boolean
  /** Absent for a vacant role and for a holder the viewer may not read. */
  readonly holder?: OrgRoleHolder
}

/** One role held by a person. */
export interface OrgHeldRole {
  readonly roleId: string
  readonly role: string
  readonly teamId: string
  readonly team: string
}

/** One agent or human member, with zero or more roles. */
export interface OrgPerson {
  readonly kind: 'agent' | 'human'
  /** Resident id for an agent, principal id for a human. */
  readonly id: string
  readonly name: string
  readonly roles: readonly OrgHeldRole[]
  /** Space membership of a human, when the member directory lists them. */
  readonly member?: SpaceMemberEntry
  /** Roster row of an agent, when the roster is readable. */
  readonly agent?: RosterAgent
}

/** Everything the page shows. */
export interface OrgModel {
  /** Whether the viewer is the organization owner; everyone else sees the structure read-only. */
  readonly canEdit: boolean
  readonly teams: readonly OrgTeam[]
  readonly roles: readonly OrgRole[]
  readonly people: readonly OrgPerson[]
}

/** Entity kinds offered by the shared filter. */
export const orgKinds = ['all', 'team', 'role', 'agent', 'member', 'unassigned', 'archived'] as const

/** One filter chip. */
export type OrgKind = typeof orgKinds[number]

/** The page's four views. */
export type OrgTab = 'chart' | 'graph' | 'roles' | 'roster'

/** Filter shared by all views. */
export interface OrgFilter {
  readonly search: string
  /** Selected team id, or empty for all teams. */
  readonly teamId: string
  readonly kind: OrgKind
}

const tabKinds: Record<OrgTab, readonly OrgKind[]> = {
  chart: ['all', 'team', 'role', 'agent', 'member', 'unassigned'],
  graph: ['all', 'team', 'role', 'agent', 'member', 'unassigned'],
  roles: ['all', 'agent', 'member', 'unassigned'],
  roster: ['all', 'agent', 'member', 'unassigned', 'archived'],
}

/**
 * Whether a view can apply a kind chip.
 * @param tab - view on screen.
 * @param kind - chip.
 * @returns true when the chip is offered.
 */
export function kindApplies(tab: OrgTab, kind: OrgKind): boolean {
  return tabKinds[tab].includes(kind)
}

/**
 * Merge the three sources. Chart role holders are used when the chart is readable, otherwise the roster's roles.
 * @param chart - organization structure, readable by the organization owner.
 * @param roster - humans and agents, readable by any member.
 * @param members - active Space members.
 * @returns the merged model.
 */
export function buildOrgModel(
  chart: OrgChartView | undefined, roster: AgentRoster | undefined, members: readonly SpaceMemberEntry[],
): OrgModel {
  const circles = chart?.circles ?? []
  const teams = circles.map((circle): OrgTeam => ({
    id: circle.id, revision: circle.revision, name: circle.name, responsibility: circle.responsibility,
    ...(circle.parentId === undefined ? {} : { parentId: circle.parentId }),
    archived: circle.archivedAt !== undefined, coordinatorRoleId: circle.coordinatorRoleId,
  }))
  const roles = circles.flatMap(circle => circle.roles.map((role): OrgRole => ({
    ...role, teamId: circle.id, teamName: circle.name, archived: circle.archivedAt !== undefined,
    coordinator: role.id === circle.coordinatorRoleId,
  })))
  const held = new Map<string, { readonly holder: OrgRoleHolder; readonly roles: OrgHeldRole[] }>()
  for (const role of roles) {
    if (role.holder === undefined) continue
    const key = personKey(role.holder.kind, role.holder.id)
    const entry = held.get(key) ?? { holder: role.holder, roles: [] }
    entry.roles.push({ roleId: role.id, role: role.name, teamId: role.teamId, team: role.teamName })
    held.set(key, entry)
  }
  const rolesOf = (key: string, fallback: readonly { roleId: string; role: string; circleId: string; circle: string }[]) =>
    chart !== undefined ? held.get(key)?.roles ?? []
      : fallback.map(row => ({ roleId: row.roleId, role: row.role, teamId: row.circleId, team: row.circle }))
  const people = new Map<string, OrgPerson>()
  const rosterHumans = new Map(roster?.humans.map(row => [row.principalId, row]))
  for (const member of members) {
    if (!member.human) continue
    const key = personKey('human', member.principalId)
    people.set(key, {
      kind: 'human', id: member.principalId, name: member.name, member,
      roles: rolesOf(key, rosterHumans.get(member.principalId)?.roles ?? []),
    })
  }
  if (members.length === 0) {
    for (const human of rosterHumans.values()) {
      const key = personKey('human', human.principalId)
      people.set(key, { kind: 'human', id: human.principalId, name: human.name, roles: rolesOf(key, human.roles) })
    }
  }
  for (const agent of roster?.agents ?? []) {
    const key = personKey('agent', agent.residentId)
    people.set(key, { kind: 'agent', id: agent.residentId, name: agent.name, agent, roles: rolesOf(key, agent.roles) })
  }
  for (const [key, { holder, roles: heldRoles }] of held) {
    if (!people.has(key)) people.set(key, { kind: holder.kind, id: holder.id, name: holder.name, roles: heldRoles })
  }
  return { canEdit: chart?.canEdit === true, teams, roles, people: [...people.values()] }
}

/**
 * Identity of a person across sources.
 * @param kind - agent or human.
 * @param id - resident or principal id.
 * @returns the combined key.
 */
export function personKey(kind: OrgPerson['kind'], id: string): string {
  return `${kind}:${id}`
}

/**
 * The holder of a team's coordinator role.
 * @param model - merged organization.
 * @param team - team to read.
 * @returns the holder, or `undefined` when the role is vacant, not yet created, or its holder is not visible.
 */
export function coordinatorOf(model: OrgModel, team: OrgTeam): OrgRoleHolder | undefined {
  return model.roles.find(role => role.id === team.coordinatorRoleId)?.holder
}

/**
 * Whether a person is an archived agent.
 * @param person - roster entry.
 * @returns true for an archived agent.
 */
export function isArchived(person: OrgPerson): boolean {
  return person.agent?.status === 'archived'
}

/**
 * The selected team and its sub-teams.
 * @param teams - all teams.
 * @param teamId - selected team, or empty for all teams.
 * @returns the ids in scope, or `undefined` without a team filter.
 */
export function teamScope(teams: readonly OrgTeam[], teamId: string): ReadonlySet<string> | undefined {
  if (teamId === '') return undefined
  const scope = new Set([teamId])
  for (let size = 0; size !== scope.size;) {
    size = scope.size
    for (const team of teams) if (team.parentId !== undefined && scope.has(team.parentId)) scope.add(team.id)
  }
  return scope
}

/**
 * Case-insensitive search over displayed names.
 * @param search - search field value.
 * @param values - names of one row.
 * @returns true when the search is empty or any name contains it.
 */
export function matchesSearch(search: string, ...values: readonly string[]): boolean {
  const query = search.trim().toLocaleLowerCase()
  return query === '' || values.some(value => value.toLocaleLowerCase().includes(query))
}

/**
 * Rows of the role list.
 * @param model - merged organization.
 * @param filter - shared filter with a kind the view offers.
 * @returns roles of active teams that match.
 */
export function filterRoles(model: OrgModel, filter: OrgFilter): readonly OrgRole[] {
  const scope = teamScope(model.teams, filter.teamId)
  return model.roles.filter(role => !role.archived && (scope === undefined || scope.has(role.teamId))
    && (filter.kind !== 'agent' || role.holder?.kind === 'agent')
    && (filter.kind !== 'member' || role.holder?.kind === 'human')
    && (filter.kind !== 'unassigned' || !role.filled)
    && matchesSearch(filter.search, role.name, role.teamName, role.holder?.name ?? ''))
}

/**
 * Rows of the roster. Archived agents appear only under the archived chip.
 * @param model - merged organization.
 * @param filter - shared filter with a kind the view offers.
 * @returns people that match.
 */
export function filterPeople(model: OrgModel, filter: OrgFilter): readonly OrgPerson[] {
  const scope = teamScope(model.teams, filter.teamId)
  return model.people.filter(person => (filter.kind === 'archived') === isArchived(person)
    && (scope === undefined || person.roles.some(role => scope.has(role.teamId)))
    && (filter.kind !== 'agent' || person.kind === 'agent')
    && (filter.kind !== 'member' || person.kind === 'human')
    && (filter.kind !== 'unassigned' || person.roles.length === 0)
    && matchesSearch(filter.search, person.name, person.member?.email ?? '', ...person.roles.map(role => role.role)))
}
