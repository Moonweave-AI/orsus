// @vitest-environment jsdom
/** Polymorphic Tier 1/2/3 `goal` entity adapter tests for client-ui-goals-dashboards. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type {
  EntityAdapter,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { EntitySurfaceRef } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceState, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { registerGoalEntityAdapter } from '../src/client/entity-adapter.tsx'
import { registerPages } from '../src/client/pages.ts'
import type { GoalFields } from '../src/goals/entity.ts'
import { en, type GoalsKey } from '../src/goals/locales.ts'
import type { GoalsTranslate } from '../src/goals/model.ts'
import { PANEL_ID } from '../src/goals/mount.ts'

afterEach(cleanup)

const t = ((key: GoalsKey, params?: Record<string, string | number>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''))
}) as GoalsTranslate

type GoalRow = GoalFields & { readonly id: string; readonly rev: number }

function createTestRegistry() {
  const adapters = new Map<string, EntityAdapter>()
  const unsubs = new Map<string, () => void>()
  let version = 0
  return {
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
}

function makeStore(goals: readonly GoalRow[], people: readonly { readonly id: string; readonly name: string }[] = []) {
  const listeners = new Set<() => void>()
  const state = {
    link: 'live' as const,
    kinds: {
      goal: {
        status: 'ready' as const,
        refreshing: false,
        items: goals,
        byId: new Map(goals.map(g => [g.id, g])),
      },
      person: {
        status: 'ready' as const,
        refreshing: false,
        items: people,
        byId: new Map(people.map(p => [p.id, p])),
      },
    },
  } as never as WorkspaceState
  const store = {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    select: <T,>(pick: (value: WorkspaceState) => T) => ({
      getSnapshot: () => pick(state),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }),
    view: (kind: string) => (state.kinds as Record<string, unknown>)[kind],
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
  } as never as WorkspaceStore
  return { store, emit: () => { for (const listener of listeners) listener() } }
}

describe('client-ui-goals-dashboards entity adapter', () => {
  it('computes Tier 1 confidence tones and KR progress badge, and renders Tier 2 hover & Tier 3 embed cards', async () => {
    const goals: GoalRow[] = [
      {
        id: 'g-on',
        rev: 1,
        title: 'Lift activation to 40%',
        desc: 'Streamline first-run workspace setup and templates.',
        owner: 'p1',
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        confidence: 'on',
        projects: [],
        progress: 0.64,
        krs: [
          { id: 'kr1', name: 'Day-7 activation', start: 0, current: 64, target: 100, progress: 0.64, unit: '%', updatedAt: 1 },
          { id: 'kr2', name: 'Template adoption', start: 0, current: 64, target: 100, progress: 0.64, unit: '%', updatedAt: 1 },
          { id: 'kr3', name: 'Time to first task', start: 0, current: 64, target: 100, progress: 0.64, unit: '%', updatedAt: 1 },
          { id: 'kr4', name: 'Invite conversion', start: 0, current: 64, target: 100, progress: 0.64, unit: '%', updatedAt: 1 },
        ],
        checkins: [],
      },
      {
        id: 'g-risk',
        rev: 1,
        title: 'Cut latency below 120ms',
        owner: null,
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        confidence: 'risk',
        projects: [],
        progress: 0,
        krs: [],
        checkins: [],
      },
      {
        id: 'g-off',
        rev: 1,
        title: 'Migrate legacy storage',
        owner: 'p1',
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        confidence: 'off',
        projects: [],
        progress: 0.2,
        krs: [{ id: 'kr-off', name: 'Shards migrated', start: 0, current: 2, target: 10, progress: 0.2, unit: '', updatedAt: 1 }],
        checkins: [],
      },
      {
        id: 'g-unassessed',
        rev: 1,
        title: 'Freshly created goal',
        owner: 'p1',
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        projects: [],
        progress: 0,
        krs: [],
        checkins: [],
      },
      {
        id: 'g-trashed',
        rev: 1,
        title: 'Old goal',
        owner: null,
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'dropped',
        trashedAt: 123,
        projects: [],
        progress: 0,
        krs: [],
        checkins: [],
      },
    ]

    const { store, emit } = makeStore(goals, [{ id: 'p1', name: 'Yuki Lin' }])
    const registry = createTestRegistry()
    const openGoalsPanel = vi.fn()
    const dispose = registerGoalEntityAdapter(registry as never, { store, t, openGoalsPanel })

    const onSnap = registry.readSnapshot({ kind: 'goal', id: 'g-on' })
    expect(onSnap).toMatchObject({
      status: 'ready',
      kind: 'goal',
      title: 'Lift activation to 40%',
      badge: '64%',
      statusTone: 'success',
      icon: 'goal',
    })
    expect(onSnap.subtitle).toContain(en['health.on'])
    expect(onSnap.subtitle).toContain('Yuki Lin')

    expect(registry.readSnapshot({ kind: 'goal', id: 'g-risk' }).statusTone).toBe('warning')
    expect(registry.readSnapshot({ kind: 'goal', id: 'g-off' }).statusTone).toBe('danger')
    const unassessedSnap = registry.readSnapshot({ kind: 'goal', id: 'g-unassessed' })
    expect(unassessedSnap.statusTone).toBe('neutral')
    expect(unassessedSnap.subtitle).toContain(en['health.unassessed'])
    expect(unassessedSnap.subtitle).not.toContain(en['health.on'])
    expect(registry.readSnapshot({ kind: 'goal', id: 'g-trashed' }).status).toBe('deleted')
    expect(registry.readSnapshot({ kind: 'goal', id: 'g-missing' }).status).toBe('missing')

    const adapter = registry.getAdapter('goal')!
    const openSpy = vi.fn()

    // Tier 2 hover card renders description, confidence, and up to 3 KRs + overflow
    const hoverView = render(adapter.renderHover!({ ref: { kind: 'goal', id: 'g-on' }, snapshot: onSnap, open: openSpy }))
    expect(hoverView.getByText('Lift activation to 40%')).toBeTruthy()
    expect(hoverView.getByText('Streamline first-run workspace setup and templates.')).toBeTruthy()
    expect(hoverView.getByText('Day-7 activation')).toBeTruthy()
    expect(hoverView.getByText(en['kr.moreOne'])).toBeTruthy()
    cleanup()

    // Tier 3 embed card renders KR values and triggers open on click
    const embedView = render(adapter.renderEmbed!({ ref: { kind: 'goal', id: 'g-on' }, snapshot: onSnap, open: openSpy }))
    expect(embedView.getAllByText('64/100%')).toHaveLength(4)
    fireEvent.click(embedView.getByRole('button'))
    expect(openSpy).toHaveBeenCalledWith('peek')
    cleanup()

    // Empty KRs render localized empty text
    const riskSnap = registry.readSnapshot({ kind: 'goal', id: 'g-risk' })
    const riskView = render(adapter.renderEmbed!({ ref: { kind: 'goal', id: 'g-risk' }, snapshot: riskSnap, open: openSpy }))
    expect(riskView.getByText(en['kr.noneShort'])).toBeTruthy()
    cleanup()

    // Search returns live goals and excludes trashed goals
    const results = await registry.search('activation', 10)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ kind: 'goal', id: 'g-on', badge: '64%', icon: 'goal' })

    const allResults = await registry.search('', 10)
    expect(allResults.map(r => r.id)).not.toContain('g-trashed')

    // Store subscription invalidates registry
    const versionBefore = registry.getVersion()
    emit()
    expect(registry.getVersion()).toBeGreaterThan(versionBefore)

    // Router opens Goals panel
    registry.open({ kind: 'goal', id: 'g-on' }, 'peek')
    expect(openGoalsPanel).toHaveBeenCalledTimes(1)

    dispose()
    expect(registry.listKinds()).toEqual([])
  })

  it('renders orsus:// links cleanly via EntityRichText in hover/embed cards and normalizes 0..1 percentage KRs', () => {
    const goals: GoalRow[] = [
      {
        id: 'g-rich',
        rev: 1,
        title: 'Launch Milestone',
        desc: 'Unblocks [Release](orsus://project/p1) launch',
        owner: 'p1',
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        confidence: 'on',
        projects: [],
        progress: 0.75,
        krs: [
          { id: 'kr-1', name: 'Ship [Core](orsus://project/p1)', start: 0, current: 0.75, target: 1, progress: 0.75, unit: '%', updatedAt: 1 },
        ],
        checkins: [],
      },
    ]
    const { store } = makeStore(goals, [{ id: 'p1', name: 'Yuki Lin' }])
    const registry = createTestRegistry()
    const dispose = registerGoalEntityAdapter(registry as never, { store, t, openGoalsPanel: vi.fn() })
    try {
      const snap = registry.readSnapshot({ kind: 'goal', id: 'g-rich' })
      expect(snap.badge).toBe('75%')
      const adapter = registry.getAdapter('goal')!
      const hoverView = render(adapter.renderHover!({ ref: { kind: 'goal', id: 'g-rich' }, snapshot: snap, open: vi.fn() }))
      expect(hoverView.container.textContent).not.toContain('orsus://project/p1')
      expect(hoverView.container.textContent).toContain('Release')
      cleanup()

      const embedView = render(adapter.renderEmbed!({ ref: { kind: 'goal', id: 'g-rich' }, snapshot: snap, open: vi.fn() }))
      expect(embedView.container.textContent).not.toContain('orsus://project/p1')
      expect(embedView.getByText('75/100%')).toBeTruthy()
      cleanup()
    } finally {
      dispose()
    }
  })

  it('registers the goal adapter from registerPages when entityRegistry is mounted', async () => {
    const ctx = new Context()
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    const { store } = makeStore([
      {
        id: 'g-wire',
        rev: 1,
        title: 'Wired goal',
        owner: null,
        people: [],
        startsAt: 0,
        endsAt: Date.now() + 86_400_000,
        state: 'active',
        confidence: 'on',
        projects: [],
        progress: 0,
        krs: [],
        checkins: [],
      },
    ])
    const registry = createTestRegistry()
    const selectPanel = vi.fn()
    ctx.provide('locale', locale)
    ctx.provide('workspaceStore', store)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ signal: new AbortController().signal, revision: 1 }), subscribe: () => () => undefined })
    ctx.provide('slots', { inject: () => () => undefined, register: () => () => undefined, entries: () => [] } as never)
    ctx.provide('layout', { selectPanel } as never)
    ctx.provide('entityRegistry', registry as never)

    const plugin = ctx.plugin({ apply: registerPages })
    await plugin.await()
    await vi.waitFor(() => { expect(registry.listKinds()).toEqual(['goal']) })
    expect(registry.readSnapshot({ kind: 'goal', id: 'g-wire' }).title).toBe('Wired goal')
    registry.open({ kind: 'goal', id: 'g-wire' }, 'main')
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)
    await ctx.fiber.dispose()
  })
})
