/**
 * Polymorphic entity adapters for `person`, `agent`, `team`, and `role` backed by `ctx.workspaceStore`.
 * @module @moonweaveai/orsus-experimental-client-ui-people/client/entity-adapters
 */

import { createElement, type ReactNode } from 'react'
import type { EntityAdapter, EntityRegistryService, EntityRenderProps, EntitySearchCandidate, EntitySnapshot } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { EntityPillShell, kit, matchesEntityQuery, type EntityStatusTone } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { PeopleT } from './locales.ts'
import { formatCount } from './count-label.ts'
import { ROLE_PEEK_PREFIX, TEAM_PEEK_PREFIX } from './Peek.tsx'
import { teamDisplayName } from './team-name.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'

/** Navigation and copy dependencies for the People entity adapters. */
export interface PeopleEntityAdapterOptions {
  readonly store: WorkspaceStore
  readonly t: PeopleT
  readonly openPeek: (id: string) => void
  readonly openPanel: () => void
  /** The catalog name of an agent's stored model route; the route itself when absent. */
  readonly modelName?: ((route: string) => string) | undefined
}

function personStatusMeta(person: PersonEntity, t: PeopleT): { readonly badge: string; readonly tone: EntityStatusTone } {
  if (person.status === 'retired') {
    return { badge: t('retired'), tone: 'neutral' }
  }
  if (person.status === 'removed') {
    return { badge: t('state.removed'), tone: 'neutral' }
  }
  if (person.status === 'invited') {
    return { badge: t('invited.pending'), tone: 'warning' }
  }
  if (person.paused === true) {
    return { badge: t('state.paused'), tone: 'warning' }
  }
  if ((person.waiting?.length ?? 0) > 0 || person.state === 'waiting') {
    return { badge: t('state.waiting'), tone: 'warning' }
  }
  switch (person.state) {
    case 'blocked':
      return { badge: t('state.blocked'), tone: 'danger' }
    case 'working':
      return { badge: t('state.working'), tone: 'info' }
    case 'thinking':
      return { badge: t('state.thinking'), tone: 'info' }
    case 'online':
      return { badge: t('state.online'), tone: 'success' }
    case 'idle':
      return { badge: t('state.idle'), tone: 'neutral' }
    default:
      return {
        badge: person.kind === 'agent' ? t('agent') : t('member'),
        tone: person.kind === 'human' ? 'success' : 'neutral',
      }
  }
}

function findPersonRole(store: WorkspaceStore, person: PersonEntity): RoleEntity | undefined {
  const roles = store.view('role')
  if (person.roleId !== undefined) {
    const direct = roles.byId.get(person.roleId)
    if (direct !== undefined) return direct
  }
  return roles.items.find(role => role.holder === person.id)
}

function personSubtitle(
  store: WorkspaceStore, person: PersonEntity, role: RoleEntity | undefined, t: PeopleT, modelName: (route: string) => string,
): string | undefined {
  const team = role !== undefined ? store.view('team').byId.get(role.team) : undefined
  const handle = person.kind === 'agent' ? person.model === undefined ? undefined : modelName(person.model) : person.email
  const parts = [role?.name ?? person.title, teamDisplayName(team, t), handle]
    .filter((part): part is string => part !== undefined && part.trim() !== '')
  return parts.length > 0 ? parts.join(' · ') : undefined
}

function snapshotOfPerson(
  store: WorkspaceStore,
  person: PersonEntity,
  kind: 'person' | 'agent',
  t: PeopleT,
  modelName: (route: string) => string,
): EntitySnapshot {
  const role = findPersonRole(store, person)
  const { badge, tone } = personStatusMeta(person, t)
  const icon = person.kind === 'agent' ? 'agent' : 'person'
  const subtitle = personSubtitle(store, person, role, t, modelName)
  const excerpt = person.about?.trim()
  return {
    status: 'ready',
    kind,
    id: person.id,
    title: person.name.trim() || person.email || person.id,
    ...(subtitle === undefined ? {} : { subtitle }),
    badge,
    icon,
    statusTone: tone,
    ...(excerpt === undefined || excerpt === '' ? {} : { excerpt }),
    data: person,
  }
}

function snapshotOfTeam(store: WorkspaceStore, team: TeamEntity, t: PeopleT): EntitySnapshot {
  const roleCount = store.view('role').items.filter(role => role.team === team.id).length
  const owner = team.owner !== undefined ? store.view('person').byId.get(team.owner) : undefined
  const subtitle = owner !== undefined ? `${t('coordinator')}: ${owner.name}` : t('team')
  const excerpt = team.nameKey !== undefined && team.purpose === team.name ? '' : team.purpose.trim()
  return {
    status: 'ready',
    kind: 'team',
    id: team.id,
    title: teamDisplayName(team, t).trim() || team.id,
    subtitle,
    badge: formatCount(t, 'count.roles', roleCount),
    icon: 'team',
    statusTone: 'info',
    ...(excerpt === '' ? {} : { excerpt }),
    data: team,
  }
}

/** What a role shows wherever it is referenced: its name, its team and holder, and whether it is vacant. */
function roleSummary(role: RoleEntity, teamName: string | undefined, holder: PersonEntity | undefined, t: PeopleT) {
  const subtitleParts = [teamName, holder !== undefined ? `${t('holder')}: ${holder.name}` : t('vacant')]
    .filter((part): part is string => part !== undefined && part.trim() !== '')
  return {
    kind: 'role',
    id: role.id,
    title: role.name.trim() || role.id,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(' · ') } : {}),
    badge: holder !== undefined ? holder.name : t('vacant'),
    icon: 'role' as const,
  }
}

function snapshotOfRole(store: WorkspaceStore, role: RoleEntity, t: PeopleT): EntitySnapshot {
  const team = store.view('team').byId.get(role.team)
  const holder = role.holder !== undefined ? store.view('person').byId.get(role.holder) : undefined
  const excerpt = role.desc.trim()
  return {
    status: 'ready',
    ...roleSummary(role, teamDisplayName(team, t), holder, t),
    statusTone: holder !== undefined ? 'success' : 'warning',
    ...(excerpt === '' ? {} : { excerpt }),
    data: role,
  }
}

function searchPeople(
  store: WorkspaceStore,
  t: PeopleT,
  filterKind: 'human' | 'agent',
  entityKind: 'person' | 'agent',
  query: string,
  limit: number,
  modelName: (route: string) => string,
): readonly EntitySearchCandidate[] {
  const out: EntitySearchCandidate[] = []
  for (const person of store.view('person').items) {
    if (person.kind !== filterKind) continue
    const role = findPersonRole(store, person)
    const team = role !== undefined ? store.view('team').byId.get(role.team) : undefined
    const fields = [person.name, person.email, person.title, person.model,
      person.model === undefined ? undefined : modelName(person.model), person.about, role?.name, teamDisplayName(team, t), person.id]
    if (!matchesEntityQuery(query, fields)) {
      continue
    }
    const subtitle = personSubtitle(store, person, role, t, modelName)
    const { badge } = personStatusMeta(person, t)
    out.push({
      kind: entityKind,
      id: person.id,
      title: person.name.trim() || person.email || person.id,
      ...(subtitle === undefined ? {} : { subtitle }),
      badge,
      icon: entityKind,
    })
    if (out.length >= limit) break
  }
  return out
}

function isPersonData(value: unknown): value is PersonEntity {
  if (typeof value !== 'object' || value === null) return false
  const rec = value as { readonly id?: unknown; readonly kind?: unknown; readonly name?: unknown }
  return typeof rec.id === 'string' && (rec.kind === 'human' || rec.kind === 'agent') && typeof rec.name === 'string'
}

function renderPersonChip({ snapshot, open }: EntityRenderProps): ReactNode {
  if (snapshot.status !== 'ready' || !isPersonData(snapshot.data)) return undefined
  const person = snapshot.data
  const displayName = person.name.trim() || snapshot.title
  return createElement(EntityPillShell, {
    kind: snapshot.icon ?? person.kind,
    title: snapshot.title,
    badge: snapshot.badge,
    statusTone: snapshot.statusTone,
    size: 'sm',
    leading: createElement(kit.PersonAvatar, {
      id: person.id,
      name: displayName,
      kind: person.kind,
      ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
      size: 14,
    }),
    onClick: (event) => {
      event.preventDefault()
      event.stopPropagation()
      open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
    },
  })
}

/**
 * Register polymorphic `person`, `agent`, `team`, and `role` entity adapters on `ctx.entityRegistry`.
 * @param registry - client entity surface registry.
 * @param options - workspace store, localized translator, and navigation callbacks.
 * @returns disposer unregistering all four adapters.
 */
export function registerPeopleEntityAdapters(
  registry: EntityRegistryService,
  options: PeopleEntityAdapterOptions,
): () => void {
  const { store, t, openPeek, openPanel, modelName = (route: string) => route } = options

  const openPersonOrAgent = (id: string, mode: 'peek' | 'main'): void => {
    if (mode === 'main') openPanel()
    openPeek(id)
  }

  const personAdapter: EntityAdapter = {
    kind: 'person',
    peek: (id) => {
      const person = store.view('person').byId.get(id)
      return person === undefined ? undefined : snapshotOfPerson(store, person, 'person', t, modelName)
    },
    subscribe: listener => store.subscribe(listener),
    search: (query, limit) => searchPeople(store, t, 'human', 'person', query, limit, modelName),
    open: (ref, mode) => { openPersonOrAgent(ref.id, mode) },
    renderChip: renderPersonChip,
  }

  const agentAdapter: EntityAdapter = {
    kind: 'agent',
    peek: (id) => {
      const person = store.view('person').byId.get(id)
      return person === undefined ? undefined : snapshotOfPerson(store, person, 'agent', t, modelName)
    },
    subscribe: listener => store.subscribe(listener),
    search: (query, limit) => searchPeople(store, t, 'agent', 'agent', query, limit, modelName),
    open: (ref, mode) => { openPersonOrAgent(ref.id, mode) },
    renderChip: renderPersonChip,
  }

  const teamAdapter: EntityAdapter = {
    kind: 'team',
    peek: (id) => {
      const team = store.view('team').byId.get(id)
      return team === undefined ? undefined : snapshotOfTeam(store, team, t)
    },
    subscribe: listener => store.subscribe(listener),
    search: (query, limit) => {
      const out: EntitySearchCandidate[] = []
      for (const team of store.view('team').items) {
        const owner = team.owner !== undefined ? store.view('person').byId.get(team.owner) : undefined
        const displayName = teamDisplayName(team, t)
        if (!matchesEntityQuery(query, [displayName, team.purpose, owner?.name, team.id])) continue
        const roleCount = store.view('role').items.filter(role => role.team === team.id).length
        out.push({
          kind: 'team',
          id: team.id,
          title: displayName.trim() || team.id,
          subtitle: owner !== undefined ? `${t('coordinator')}: ${owner.name}` : t('team'),
          badge: formatCount(t, 'count.roles', roleCount),
          icon: 'team',
        })
        if (out.length >= limit) break
      }
      return out
    },
    open: (ref) => {
      openPanel()
      openPeek(`${TEAM_PEEK_PREFIX}${ref.id}`)
    },
  }

  const roleAdapter: EntityAdapter = {
    kind: 'role',
    peek: (id) => {
      const role = store.view('role').byId.get(id)
      return role === undefined ? undefined : snapshotOfRole(store, role, t)
    },
    subscribe: listener => store.subscribe(listener),
    search: (query, limit) => {
      const out: EntitySearchCandidate[] = []
      for (const role of store.view('role').items) {
        const team = store.view('team').byId.get(role.team)
        const holder = role.holder !== undefined ? store.view('person').byId.get(role.holder) : undefined
        const teamName = teamDisplayName(team, t)
        if (!matchesEntityQuery(query, [role.name, role.desc, teamName, holder?.name, role.id])) continue
        out.push(roleSummary(role, teamName, holder, t))
        if (out.length >= limit) break
      }
      return out
    },
    open: (ref, mode) => {
      if (mode === 'main') openPanel()
      const role = store.view('role').byId.get(ref.id)
      openPeek(role?.holder !== undefined ? role.holder : `${ROLE_PEEK_PREFIX}${ref.id}`)
    },
  }

  const disposers = [
    registry.register(personAdapter),
    registry.register(agentAdapter),
    registry.register(teamAdapter),
    registry.register(roleAdapter),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
