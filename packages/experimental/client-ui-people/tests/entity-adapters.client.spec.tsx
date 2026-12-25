// @vitest-environment jsdom
/** Polymorphic entity adapters for person, agent, team, and role in client-ui-people. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  EntityAdapter,
  EntityRegistryService,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { EntitySurfaceRef } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { registerPeopleEntityAdapters } from '../src/client/entity-adapters.ts'
import { apply, PANEL_ID, PEOPLE_PEEK } from '../src/client/index.ts'
import { en, type PeopleKey, type PeopleT } from '../src/client/locales.ts'
import { ROLE_PEEK_PREFIX, TEAM_PEEK_PREFIX } from '../src/client/Peek.tsx'
import type { PersonEntity, RoleEntity, TeamEntity } from '../src/client/types.ts'

afterEach(cleanup)

const id = (raw: string): EntityId => brandString<EntityId>(raw)

const t: PeopleT = (key: PeopleKey, params?: Record<string, string | number>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''))
}

function createTestRegistry() {
  const adapters = new Map<string, EntityAdapter>()
  const unsubs = new Map<string, () => void>()
  let version = 0
  const registry = {
    register(adapter: EntityAdapter): () => void {
      const kind = adapter.kind.trim().toLowerCase()
      unsubs.get(kind)?.()
      adapters.set(kind, adapter)
      if (adapter.subscribe !== undefined) {
        unsubs.set(kind, adapter.subscribe(() => { version += 1 }))
      }
      version += 1
      return () => {
        if (adapters.get(kind) === adapter) {
          adapters.delete(kind)
          unsubs.get(kind)?.()
          unsubs.delete(kind)
          version += 1
        }
      }
    },
    getAdapter: (kind: string): EntityAdapter | undefined => adapters.get(kind.trim().toLowerCase()),
    listKinds: (): readonly string[] => [...adapters.keys()].sort(),
    getVersion: (): number => version,
    readSnapshot(ref: EntitySurfaceRef): EntitySnapshot {
      const kind = ref.kind.trim().toLowerCase()
      const hot = adapters.get(kind)?.peek?.(ref.id, ref.spaceId)
      return hot ?? { status: 'missing', kind, id: ref.id, title: ref.label ?? `${kind}:${ref.id}`, icon: kind }
    },
    async search(query: string, limit = 24): Promise<readonly EntitySearchCandidate[]> {
      const perKind = Math.max(4, Math.ceil(limit / Math.max(1, adapters.size)))
      const lists = await Promise.all([...adapters.values()].map(a => Promise.resolve(a.search?.(query, perKind) ?? [])))
      return lists.flat().slice(0, limit)
    },
    open(ref: EntitySurfaceRef, mode: 'peek' | 'main' = 'peek'): void {
      adapters.get(ref.kind.trim().toLowerCase())?.open?.(ref, mode)
    },
  }
  return registry
}

function makeStore(data: {
  readonly people?: readonly PersonEntity[]
  readonly teams?: readonly TeamEntity[]
  readonly roles?: readonly RoleEntity[]
}) {
  const listeners = new Set<() => void>()
  const makeView = <T extends { readonly id: string }>(items: readonly T[]) => ({
    status: 'ready' as const,
    refreshing: false,
    items,
    byId: new Map(items.map(item => [item.id, item])),
  })
  const views = {
    person: makeView(data.people ?? []),
    team: makeView(data.teams ?? []),
    role: makeView(data.roles ?? []),
    allowance: makeView([]),
  }
  const store = {
    view: (kind: keyof typeof views) => views[kind],
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => ({ link: 'live' as const, kinds: views }),
    load: vi.fn(async () => undefined),
  } as never as WorkspaceStore
  return {
    store,
    emit: () => { for (const listener of listeners) listener() },
  }
}

describe('client-ui-people entity adapters', () => {
  it('registers person, agent, team, and role snapshots with status tones, search, and open routing', async () => {
    const people: PersonEntity[] = [
      { id: id('p1'), rev: 1, kind: 'human', name: 'Ming Chen', status: 'active', email: 'ming@example.com', roleId: 'r1', state: 'online', about: 'Design systems lead' },
      { id: id('p2'), rev: 1, kind: 'human', name: 'Invited User', status: 'invited', email: 'invite@example.com' },
      { id: id('p3'), rev: 1, kind: 'human', name: 'Removed User', status: 'removed', email: 'removed@example.com' },
      { id: id('a1'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', model: 'claude-sonnet', roleId: 'r2', state: 'working', about: 'Researches release risks' },
      { id: id('a2'), rev: 1, kind: 'agent', name: 'Archivist', status: 'retired', model: 'gpt-4.1' },
      { id: id('a3'), rev: 1, kind: 'agent', name: 'Paused Bot', status: 'active', paused: true },
      { id: id('a4'), rev: 1, kind: 'agent', name: 'Waiting Bot', status: 'active', waiting: [{ id: 'w1', title: 'Approve', at: 1 }] },
      { id: id('a5'), rev: 1, kind: 'agent', name: 'Blocked Bot', status: 'active', state: 'blocked' },
      { id: id('a6'), rev: 1, kind: 'agent', name: 'Thinking Bot', status: 'active', state: 'thinking' },
      { id: id('a7'), rev: 1, kind: 'agent', name: 'Idle Bot', status: 'active', state: 'idle' },
      { id: id('a8'), rev: 1, kind: 'agent', name: 'Default Bot', status: 'active' },
    ]
    const teams: TeamEntity[] = [
      { id: id('t1'), rev: 1, name: 'Product Design', purpose: 'Craft core product flows', owner: 'p1' },
      { id: id('t2'), rev: 1, name: 'Platform', purpose: '' },
    ]
    const roles: RoleEntity[] = [
      { id: id('r1'), rev: 1, name: 'Design Lead', team: 't1', desc: 'Owns visual language', holder: 'p1' },
      { id: id('r2'), rev: 1, name: 'Release Analyst', team: 't1', desc: 'Tracks regressions', holder: 'a1' },
      { id: id('r3'), rev: 1, name: 'Security Reviewer', team: 't2', desc: 'Audits permissions' },
    ]

    const { store, emit } = makeStore({ people, teams, roles })
    const registry = createTestRegistry()
    const openPeek = vi.fn()
    const openPanel = vi.fn()
    const dispose = registerPeopleEntityAdapters(registry as never, { store, t, openPeek, openPanel, modelName: route => route === 'gpt-4.1' ? 'GPT 4.1' : route })

    expect(registry.listKinds()).toEqual(['agent', 'person', 'role', 'team'])

    // Tier 1/2/3 snapshots for person, agent, team, role
    const ming = registry.readSnapshot({ kind: 'person', id: 'p1' })
    expect(ming).toMatchObject({
      status: 'ready',
      kind: 'person',
      id: 'p1',
      title: 'Ming Chen',
      subtitle: 'Design Lead · Product Design · ming@example.com',
      badge: en['state.online'],
      icon: 'person',
      statusTone: 'success',
      excerpt: 'Design systems lead',
    })

    const scout = registry.readSnapshot({ kind: 'agent', id: 'a1' })
    expect(scout).toMatchObject({
      status: 'ready',
      kind: 'agent',
      id: 'a1',
      title: 'Scout',
      subtitle: 'Release Analyst · Product Design · claude-sonnet',
      badge: en['state.working'],
      icon: 'agent',
      statusTone: 'info',
      excerpt: 'Researches release risks',
    })

    expect(registry.readSnapshot({ kind: 'person', id: 'p2' }).statusTone).toBe('warning')
    expect(registry.readSnapshot({ kind: 'person', id: 'p3' })).toMatchObject({
      badge: en['state.removed'],
      statusTone: 'neutral',
    })
    expect(registry.readSnapshot({ kind: 'agent', id: 'a2' }).badge).toBe(en.retired)
    // A stored model route reads as its catalog name, in the pill and in search.
    expect(registry.readSnapshot({ kind: 'agent', id: 'a2' }).subtitle).toBe('GPT 4.1')
    expect((await registry.getAdapter('agent')!.search!('GPT 4.1', 5)).map(found => found.id)).toEqual(['a2'])
    expect(registry.readSnapshot({ kind: 'agent', id: 'a3' }).badge).toBe(en['state.paused'])
    expect(registry.readSnapshot({ kind: 'agent', id: 'a4' }).badge).toBe(en['state.waiting'])
    expect(registry.readSnapshot({ kind: 'agent', id: 'a5' }).statusTone).toBe('danger')
    expect(registry.readSnapshot({ kind: 'agent', id: 'a6' }).statusTone).toBe('info')
    expect(registry.readSnapshot({ kind: 'agent', id: 'a7' }).badge).toBe(en['state.idle'])
    expect(registry.readSnapshot({ kind: 'agent', id: 'a8' }).badge).toBe(en.agent)
    expect(registry.readSnapshot({ kind: 'person', id: 'missing' }).status).toBe('missing')

    const team = registry.readSnapshot({ kind: 'team', id: 't1' })
    expect(team).toMatchObject({
      status: 'ready',
      kind: 'team',
      title: 'Product Design',
      subtitle: `${en.coordinator}: Ming Chen`,
      badge: '2 roles',
      icon: 'team',
      statusTone: 'info',
      excerpt: 'Craft core product flows',
    })
    expect(registry.readSnapshot({ kind: 'team', id: 't2' }).subtitle).toBe(en.team)

    const heldRole = registry.readSnapshot({ kind: 'role', id: 'r1' })
    expect(heldRole).toMatchObject({
      status: 'ready',
      kind: 'role',
      title: 'Design Lead',
      badge: 'Ming Chen',
      icon: 'role',
      statusTone: 'success',
      excerpt: 'Owns visual language',
    })
    const vacantRole = registry.readSnapshot({ kind: 'role', id: 'r3' })
    expect(vacantRole).toMatchObject({
      status: 'ready',
      kind: 'role',
      title: 'Security Reviewer',
      badge: en.vacant,
      icon: 'role',
      statusTone: 'warning',
    })

    // Store updates bump registry version via subscribe()
    const versionBefore = registry.getVersion()
    emit()
    expect(registry.getVersion()).toBeGreaterThan(versionBefore)

    // Search deduplicates humans vs agents across adapters
    const scoutMatches = await registry.search('Scout', 10)
    expect(scoutMatches.filter(c => c.id === 'a1')).toHaveLength(1)
    expect(scoutMatches[0]).toMatchObject({ kind: 'agent', id: 'a1', icon: 'agent' })

    const designMatches = await registry.search('Design', 10)
    expect(designMatches.some(c => c.kind === 'person' && c.id === 'p1')).toBe(true)
    expect(designMatches.some(c => c.kind === 'team' && c.id === 't1')).toBe(true)
    expect(designMatches.some(c => c.kind === 'role' && c.id === 'r1')).toBe(true)

    // Open routing (peek vs main)
    registry.open({ kind: 'person', id: 'p1' }, 'peek')
    expect(openPeek).toHaveBeenCalledWith('p1')
    expect(openPanel).not.toHaveBeenCalled()

    registry.open({ kind: 'agent', id: 'a1' }, 'main')
    expect(openPanel).toHaveBeenCalledTimes(1)
    expect(openPeek).toHaveBeenCalledWith('a1')

    registry.open({ kind: 'team', id: 't1' }, 'peek')
    expect(openPanel).toHaveBeenCalledTimes(2)
    expect(openPeek).toHaveBeenCalledWith(`${TEAM_PEEK_PREFIX}t1`)

    // Agent & Person adapters render custom chip using PersonAvatar with persisted look
    const agentAdapter = registry.getAdapter('agent')!
    expect(typeof agentAdapter.renderChip).toBe('function')
    const chipView = render(agentAdapter.renderChip!({
      ref: { kind: 'agent', id: 'a1' },
      snapshot: scout,
      open: vi.fn(),
    }))
    expect(chipView.container.textContent).toContain('Scout')
    expect(chipView.container.querySelector('svg')).toBeTruthy()
    cleanup()

    registry.open({ kind: 'role', id: 'r1' }, 'peek')
    expect(openPeek).toHaveBeenCalledWith('p1')

    registry.open({ kind: 'role', id: 'r3' }, 'main')
    expect(openPanel).toHaveBeenCalledTimes(3)
    expect(openPeek).toHaveBeenCalledWith(`${ROLE_PEEK_PREFIX}r3`)

    dispose()
    expect(registry.listKinds()).toEqual([])
  })

  it('shows the model route itself without a catalog, and nothing for an agent that is gone', () => {
    const { store } = makeStore({ people: [{ id: id('a1'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', model: 'p/sonnet' }] })
    const registry = createTestRegistry()
    registerPeopleEntityAdapters(registry as never, { store, t, openPeek: vi.fn(), openPanel: vi.fn() })
    expect(JSON.stringify(registry.readSnapshot({ kind: 'agent', id: 'a1' }))).toContain('p/sonnet')
    expect(registry.readSnapshot({ kind: 'agent', id: 'gone' }).title).not.toBe('Scout')
  })

  it('projects localized default team titles and vacant roles and falls back to the id for blank titles', async () => {
    const registry = createTestRegistry()
    const { store } = makeStore({
      teams: [
        { id: id('team-default'), rev: 1, name: '默认', purpose: '默认', isDefault: true, nameKey: 'team.default' },
        { id: id('team-legacy'), rev: 1, name: '  ', purpose: 'Legacy records' },
      ],
      roles: [{ id: id('r-vacant'), rev: 1, name: 'Reviewer', team: 'team-default', desc: '' }],
    })
    const dispose = registerPeopleEntityAdapters(registry as never, { store, t, openPeek: vi.fn(), openPanel: vi.fn() })
    try {
      const defaultTeam = registry.readSnapshot({ kind: 'team', id: 'team-default' })
      expect(defaultTeam).toMatchObject({ status: 'ready', title: 'Default' })
      expect(defaultTeam).not.toHaveProperty('excerpt')
      expect(registry.readSnapshot({ kind: 'team', id: 'team-legacy' })).toMatchObject({
        status: 'ready', title: 'team-legacy', excerpt: 'Legacy records',
      })
      const teamAdapter = registry.getAdapter('team')
      const roleAdapter = registry.getAdapter('role')
      expect(await teamAdapter?.search?.('Legacy records', 4)).toEqual([expect.objectContaining({ title: 'team-legacy' })])
      expect(await roleAdapter?.search?.('Default', 4)).toEqual([
        expect.objectContaining({ title: 'Reviewer', subtitle: 'Default · Vacant', badge: 'Vacant' }),
      ])
    } finally {
      dispose()
    }
  })

  it('wires adapters into entityRegistry from apply() when ctx.inject is available', () => {
    const registry = createTestRegistry()
    const { store } = makeStore({
      people: [
        { id: id('p1'), rev: 1, kind: 'human', name: 'Ana', status: 'active' },
        { id: id('a1'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', model: 'p/sonnet' },
      ],
    })
    const selectPanel = vi.fn()
    const sidePeekOpen = vi.fn()
    const disposers: Array<() => void> = []
    const ctx = {
      effect: (fn: () => (() => void) | undefined) => {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      },
      inject: (
        _deps: readonly string[],
        fn: (scope: { entityRegistry: EntityRegistryService; effect: (cb: () => (() => void) | undefined) => void }) => void,
      ) => {
        fn({
          entityRegistry: registry as never,
          effect: (cb) => {
            const d = cb()
            if (typeof d === 'function') disposers.push(d)
          },
        })
      },
      get: () => undefined,
      layout: { selectPanel },
      locale: { register: () => () => undefined, bind: () => t, subscribe: () => () => undefined },
      workspaceStore: store,
      uiSpaceMemberAccess: { subscribe: () => () => undefined, getSnapshot: () => ({ revision: 1, signal: new AbortController().signal }) },
      sidePeek: { open: sidePeekOpen, register: () => () => undefined },
      breadcrumbs: { register: () => () => undefined },
      slots: { inject: (_slot: string, fn: () => void) => { fn() }, register: () => () => undefined },
    }
    apply(ctx as never)
    expect(registry.listKinds()).toEqual(['agent', 'person', 'role', 'team'])
    expect(registry.readSnapshot({ kind: 'person', id: 'p1' }).title).toBe('Ana')
    // With no model catalog loaded the snapshot names the recorded route.
    expect(JSON.stringify(registry.readSnapshot({ kind: 'agent', id: 'a1' }))).toContain('p/sonnet')
    registry.open({ kind: 'person', id: 'p1' }, 'main')
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)
    expect(sidePeekOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: PEOPLE_PEEK, id: 'p1' }))
    for (const dispose of disposers) dispose()
    expect(registry.listKinds()).toEqual([])
  })
})
