// @vitest-environment jsdom
/** Tests for Work Session ModelDirectory sync on agent mount/switch and live-only avatar activity sync. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act as reactAct, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { KindView, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { apply as applyClient, createSessionModelSync } from '../src/client/mount.tsx'
import type { InboxEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { en } from '../src/session/locales.ts'
import {
  createSessionAgentSelectionStore, resolveResidentModelSelection, SessionHeaderAgent, WorkspaceAgentChip,
  type ModelCatalogGroupFace, type SessionModelSelection,
} from '../src/session/SessionAgentSeat.tsx'
import type { SessionTranslate } from '../src/session/translate.ts'

type SeatSessionId = NonNullable<Parameters<typeof WorkspaceAgentChip>[0]['sessionId']>

afterEach(() => {
  cleanup()
  reactAct(() => {
    kit.setAgentActivity('test-role-2', 'idle')
    kit.setAgentActivity('atlas', 'idle')
    kit.setAgentActivity('scout', 'idle')
  })
})

const t: SessionTranslate = ((key: keyof typeof en, params?: Record<string, string | number>) => {
  let out: string = en[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}) as SessionTranslate

const CATALOG_GROUPS: readonly ModelCatalogGroupFace[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    models: [
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        reasoning: {
          defaultEffort: 'low',
          efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        },
      },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    models: [
      { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    models: [
      {
        id: 'claude-sonnet-4',
        name: 'Claude Sonnet 4',
        reasoning: {
          defaultEffort: 'medium',
          efforts: [{ id: 'medium', name: 'Medium' }],
        },
      },
    ],
  },
]

function createMockModelEnv(options: {
  readonly blank?: boolean
  readonly projectedNext?: SessionModelSelection | null
  readonly projectedLastUsed?: SessionModelSelection | null
  readonly initialCurrent?: SessionModelSelection | null
  readonly groups?: readonly ModelCatalogGroupFace[]
  readonly startUnloaded?: boolean
} = {}) {
  let blank = options.blank ?? true
  let projectedNext: SessionModelSelection | null = options.projectedNext ?? null
  let projectedLastUsed: SessionModelSelection | null = options.projectedLastUsed ?? null
  const defaultCurrent: SessionModelSelection = options.initialCurrent ?? {
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'low',
  }
  let current: SessionModelSelection | null = defaultCurrent
  let loadedGroups: readonly ModelCatalogGroupFace[] = options.startUnloaded === true ? [] : (options.groups ?? CATALOG_GROUPS)
  let status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error' = options.startUnloaded === true ? 'idle' : 'ready'

  const load = vi.fn(async () => {
    loadedGroups = options.groups ?? CATALOG_GROUPS
    status = 'ready'
    return { current, groups: loadedGroups, status, pending: null }
  })
  const select = vi.fn(async (selection: SessionModelSelection) => {
    current = selection
    projectedNext = selection
    return { ok: true as const }
  })
  const directory = {
    store: {
      getSnapshot: () => ({ current, groups: loadedGroups, status, pending: null }),
    },
    load,
    select,
  }
  const directoryFor = vi.fn(() => directory)
  const sessions = {
    fork: vi.fn(async () => 'forked'),
    binding: vi.fn(() => ({
      session: {
        command: vi.fn(async () => ({ ok: true })),
        getSnapshot: () => ({ blank }),
        projections: {
          faceOf: (key: string) => (key === 'modelSelection'
            ? { getSnapshot: () => ({ next: projectedNext, lastUsed: projectedLastUsed }) }
            : undefined),
        },
      },
    })),
  }
  const ctx = {
    get: (key: string) => {
      if (key === 'modelDirectories') return { directoryFor }
      if (key === 'sessions') return sessions
      return undefined
    },
  } as never as ClientContext

  return {
    ctx,
    directory,
    directoryFor,
    load,
    select,
    getCurrent: () => current,
    setBlank: (next: boolean) => { blank = next },
    setUserModelSelection: (next: SessionModelSelection) => {
      current = next
      projectedNext = next
    },
    setLastUsed: (next: SessionModelSelection | null) => { projectedLastUsed = next },
  }
}

describe('resolveResidentModelSelection', () => {
  it('matches provider/model strings, structured pairs, and bare ids against catalog entries with default reasoning effort', () => {
    expect(resolveResidentModelSelection('openai/gpt-4o-mini', CATALOG_GROUPS)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(resolveResidentModelSelection('anthropic/claude-sonnet-4', CATALOG_GROUPS)).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      reasoningEffort: 'medium',
    })
    expect(resolveResidentModelSelection({ provider: 'openai', model: 'gpt-4o-mini' }, CATALOG_GROUPS)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(resolveResidentModelSelection('gpt-4o-mini', CATALOG_GROUPS)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(resolveResidentModelSelection('missing/unknown-model', CATALOG_GROUPS)).toBeUndefined()
    expect(resolveResidentModelSelection('openai/gpt-4o-mini', [])).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
  })

  it('matches providers and model ids case-insensitively and carries a configured effort into an unloaded catalog', () => {
    expect(resolveResidentModelSelection('OpenAI/GPT-4O-MINI', CATALOG_GROUPS)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(resolveResidentModelSelection({ provider: 'openai', model: 'gpt-4o-mini', reasoningEffort: ' high ' }, [])).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
      reasoningEffort: 'high',
    })
  })

  it('falls back to a model whose id is the whole provider/model string, and rejects models missing from the provider', () => {
    const gateway: readonly ModelCatalogGroupFace[] = [{ id: 'gateway', name: 'Gateway', models: [{ id: 'openai/gpt-4o-mini', name: 'Routed' }] }]
    expect(resolveResidentModelSelection('openai/gpt-4o-mini', gateway)).toEqual({
      provider: 'gateway',
      model: 'openai/gpt-4o-mini',
    })
    expect(resolveResidentModelSelection('openai/not-in-catalog', CATALOG_GROUPS)).toBeUndefined()
    expect(resolveResidentModelSelection({ provider: 'openai', model: 'not-in-catalog' }, CATALOG_GROUPS)).toBeUndefined()
  })
})

describe('SessionAgentSeat model synchronization', () => {
  const people: readonly PersonEntity[] = [
    { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
    { id: EntityId('test-role-2'), rev: 1, kind: 'agent', name: 'test role 2', status: 'active', self: false, model: 'openai/gpt-4o-mini' } as PersonEntity,
    { id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', self: false, model: 'anthropic/claude-sonnet-4' } as PersonEntity,
  ]

  it('automatically syncs ModelDirectory on blank session mount to test role 2 configured model instead of global default', async () => {
    const env = createMockModelEnv({ blank: true, projectedNext: null, startUnloaded: true })
    const syncModel = createSessionModelSync(env.ctx)
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_1' }))
    const selection = createSessionAgentSelectionStore({ act } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'blank-sync-1' as SeatSessionId

    render(
      <div>
        <WorkspaceAgentChip
          sessionId={sessionId}
          useWorkSessions={useWorkSessions}
          usePeople={usePeople}
          selection={selection}
          onSyncSessionModel={syncModel}
          t={t}
        />
        <SessionHeaderAgent
          sessionId={sessionId}
          isBlank
          useWorkSessions={useWorkSessions}
          usePeople={usePeople}
          selection={selection}
          onSyncSessionModel={syncModel}
          t={t}
        />
      </div>,
    )

    await waitFor(() => {
      expect(env.select).toHaveBeenCalledTimes(1)
    })
    expect(env.load).toHaveBeenCalled()
    expect(env.select).toHaveBeenCalledWith({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(env.getCurrent()).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
  })

  it('immediately syncs ModelDirectory when the user switches agents in SessionAgentSeat', async () => {
    const env = createMockModelEnv({ blank: true, projectedNext: null })
    const syncModel = createSessionModelSync(env.ctx)
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_2' }))
    const selection = createSessionAgentSelectionStore({ act } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'switch-seat-1' as SeatSessionId

    render(
      <WorkspaceAgentChip
        sessionId={sessionId}
        useWorkSessions={useWorkSessions}
        usePeople={usePeople}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(env.select).toHaveBeenCalledWith({ provider: 'openai', model: 'gpt-4o-mini' })
    })

    // User switches from test role 2 -> Scout (anthropic/claude-sonnet-4).
    fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Scout/ }))

    await waitFor(() => {
      expect(env.select).toHaveBeenCalledWith({
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        reasoningEffort: 'medium',
      })
    })
    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'switch-seat-1', agent: 'scout' })
    expect(env.getCurrent()).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      reasoningEffort: 'medium',
    })
  })

  it('still binds the picked agent when the model sync request rejects', async () => {
    const syncModel = vi.fn(async () => { throw new Error('model directory unavailable') })
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_reject' }))
    const selection = createSessionAgentSelectionStore({ act } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }

    render(
      <WorkspaceAgentChip
        sessionId={'reject-sync-1' as SeatSessionId}
        useWorkSessions={select => select(emptySessions)}
        usePeople={select => select(people)}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Scout/ }))

    await waitFor(() => { expect(syncModel).toHaveBeenCalledWith('reject-sync-1', 'anthropic/claude-sonnet-4', { reason: 'agent-switch' }) })
    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'reject-sync-1', agent: 'scout' })
  })

  it('preserves an explicit user model switch without reverting back to the bound agent default', async () => {
    const env = createMockModelEnv({
      blank: true,
      projectedNext: { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'medium' },
      initialCurrent: { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'medium' },
    })
    const syncModel = createSessionModelSync(env.ctx)
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_3' }))
    const selection = createSessionAgentSelectionStore({ act } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'user-override-1' as SeatSessionId

    render(
      <WorkspaceAgentChip
        sessionId={sessionId}
        useWorkSessions={useWorkSessions}
        usePeople={usePeople}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )

    // Re-picking the same already-selected agent must NOT overwrite the user's explicit model selection.
    fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /test role 2/ }))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(env.select).not.toHaveBeenCalled()
    expect(env.getCurrent()).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      reasoningEffort: 'medium',
    })

    // Non-blank mid-session must also never be overwritten by automatic sync (neither explicitSwitch: false nor reason: 'init').
    env.setBlank(false)
    env.setLastUsed({ provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'medium' })
    expect(await syncModel(sessionId, 'openai/gpt-4o-mini', { explicitSwitch: false })).toBe(false)
    expect(await syncModel(sessionId, 'openai/gpt-4o-mini', { reason: 'init' })).toBe(false)
    expect(env.select).not.toHaveBeenCalled()

    // Explicit reason: 'resident-changed' bypasses blank === false and projected.next != null to update ModelDirectory.
    expect(await syncModel(sessionId, 'openai/gpt-4o-mini', { reason: 'resident-changed' })).toBe(true)
    expect(env.select).toHaveBeenCalledTimes(1)
    expect(env.select).toHaveBeenCalledWith({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(env.getCurrent()).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })

    // Repeating with the same model short-circuits without echoing another select call.
    expect(await syncModel(sessionId, 'openai/gpt-4o-mini', { reason: 'resident-changed' })).toBe(true)
    expect(env.select).toHaveBeenCalledTimes(1)
  })

  it('live-syncs ModelDirectory when a person patch updates the bound Org Agent model on an already-open non-blank Work Session without echo loops', async () => {
    const env = createMockModelEnv({
      blank: false,
      projectedLastUsed: { provider: 'openai', model: 'gpt-4o-mini' },
      initialCurrent: { provider: 'openai', model: 'gpt-4o-mini' },
    })
    const syncModel = createSessionModelSync(env.ctx)
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_live' }))
    const selection = createSessionAgentSelectionStore({ act } as never as WorkspaceStore)
    const sessionId = 'non-blank-live-1' as SeatSessionId
    const workSessions: KindView<SessionEntity> = {
      status: 'ready',
      refreshing: false,
      items: [{
        id: EntityId('w1'),
        rev: 1,
        title: 'Active work',
        agent: 'test-role-2',
        status: 'idle',
        created: 1,
        sessionId: 'non-blank-live-1',
      }],
      byId: new Map(),
    }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(workSessions)
    let currentPeople: readonly PersonEntity[] = people
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(currentPeople)

    const { rerender } = render(
      <SessionHeaderAgent
        sessionId={sessionId}
        isBlank={false}
        useWorkSessions={useWorkSessions}
        usePeople={usePeople}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )

    // Initial mount on a non-blank session does NOT call select.
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(env.select).not.toHaveBeenCalled()

    // Org Agent model is edited from Org & Agents -> person patch updates test-role-2 model to anthropic/claude-sonnet-4.
    currentPeople = [
      people[0],
      { ...people[1], rev: 2, model: 'anthropic/claude-sonnet-4' },
      people[2],
    ]
    rerender(
      <SessionHeaderAgent
        sessionId={sessionId}
        isBlank={false}
        useWorkSessions={useWorkSessions}
        usePeople={usePeople}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(env.select).toHaveBeenCalledWith({
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        reasoningEffort: 'medium',
      })
    })
    expect(env.select).toHaveBeenCalledTimes(1)

    // Echo suppression: if user switched ModelDirectory to deepseek with custom 'high' effort and person patch echoes deepseek,
    // createSessionModelSync short-circuits with ZERO directory.select call and preserves reasoningEffort.
    env.setUserModelSelection({ provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' })
    currentPeople = [
      people[0],
      { ...people[1], rev: 3, model: 'deepseek/deepseek-v4.1-flash' },
      people[2],
    ]
    rerender(
      <SessionHeaderAgent
        sessionId={sessionId}
        isBlank={false}
        useWorkSessions={useWorkSessions}
        usePeople={usePeople}
        selection={selection}
        onSyncSessionModel={syncModel}
        t={t}
      />,
    )
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(env.select).toHaveBeenCalledTimes(1)
    expect(env.getCurrent()).toEqual({
      provider: 'deepseek',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'high',
    })
  })
})

describe('syncActivity live session gating', () => {
  function mountWithActivitySources(options: {
    readonly people: readonly PersonEntity[]
    readonly workSessions: readonly SessionEntity[]
    readonly inbox?: readonly InboxEntity[]
    readonly liveStatuses?: Map<string, { readonly running?: boolean; readonly pendingInteraction?: unknown }>
  }) {
    let currentWorkSessions = options.workSessions
    const storeListeners = new Set<() => void>()
    const statusListeners = new Set<() => void>()
    const liveStatuses = options.liveStatuses ?? new Map<string, { readonly running?: boolean; readonly pendingInteraction?: unknown }>()
    const cleanups: (() => void)[] = []

    const store = {
      select: vi.fn(() => ({ getSnapshot: () => false, subscribe: () => () => undefined })),
      load: vi.fn(() => Promise.resolve()),
      refetch: vi.fn(() => Promise.resolve()),
      act: vi.fn(() => Promise.resolve({ ok: true as const })),
      selectKind: vi.fn(() => ({
        getSnapshot: () => ({ status: 'ready' as const, refreshing: false, items: [], byId: new Map() }),
        subscribe: () => () => undefined,
      })),
      project: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      selectList: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      all: vi.fn((kind: string) => {
        if (kind === 'person') return options.people
        if (kind === 'session') return currentWorkSessions
        if (kind === 'inbox') return options.inbox ?? []
        return []
      }),
      subscribe: (listener: () => void) => {
        storeListeners.add(listener)
        return () => { storeListeners.delete(listener) }
      },
    } as never

    const statusSource = {
      getSnapshot: () => liveStatuses,
      subscribe: (listener: () => void) => {
        statusListeners.add(listener)
        return () => { statusListeners.delete(listener) }
      },
    }

    const ctx = {
      workspaceStore: store,
      locale: {
        register: () => () => undefined,
        bind: (ns: string) => (key: string) => `${ns}:${key}`,
        subscribe: () => () => undefined,
      },
      breadcrumbs: { register: () => () => undefined },
      slots: {
        inject: (_name: string, fn: () => () => void) => { cleanups.push(fn()) },
        register: () => () => undefined,
      },
      effect: (fn: () => (() => void) | undefined) => {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      provide: () => () => undefined,
      get: (key: string) => {
        if (key === 'uiSession') return { sessionStatus: statusSource }
        return undefined
      },
      inject: () => undefined,
    } as never as ClientContext

    applyClient(ctx)

    return {
      setWorkSessions(next: readonly SessionEntity[]) {
        currentWorkSessions = next
        for (const listener of storeListeners) listener()
      },
      setLiveStatus(sessionId: string, next: { readonly running?: boolean; readonly pendingInteraction?: unknown } | undefined) {
        if (next === undefined) liveStatuses.delete(sessionId)
        else liveStatuses.set(sessionId, next)
        for (const listener of statusListeners) listener()
      },
      dispose() {
        for (const cleanupFn of cleanups) cleanupFn()
      },
    }
  }

  function ActivityProbe({ agentId }: { readonly agentId: string }) {
    const snap = kit.useAgentActivity(agentId)
    return <span data-testid={`activity-${agentId}`}>{snap.activity}</span>
  }

  it('keeps avatar idle despite stale running work-session DB rows and animates thinking only when live session status is running', () => {
    const people: readonly PersonEntity[] = [
      { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
      { id: EntityId('test-role-2'), rev: 1, kind: 'agent', name: 'test role 2', status: 'active', self: false },
    ]
    const staleWorkSessions: readonly SessionEntity[] = [
      { id: EntityId('ses_zombie_1'), rev: 1, title: 'Zombie run', agent: 'test-role-2', status: 'running', created: 1, sessionId: 'prod-zombie' },
      { id: EntityId('ses_zombie_2'), rev: 1, title: 'Orphan run', agent: 'test-role-2', status: 'running', created: 2 },
      { id: EntityId('ses_blank'), rev: 1, title: '新会话', agent: 'test-role-2', status: 'idle', created: 3, sessionId: 'prod-blank' },
    ]
    const liveStatuses = new Map<string, { readonly running?: boolean; readonly pendingInteraction?: unknown }>([
      ['prod-zombie', { running: false }],
      ['prod-blank', { running: false }],
    ])

    const env = mountWithActivitySources({
      people,
      workSessions: staleWorkSessions,
      liveStatuses,
    })

    render(<ActivityProbe agentId="test-role-2" />)
    // Stale work.status === 'running' rows must NOT animate bouncing thinking dots on an idle session.
    expect(screen.getByTestId('activity-test-role-2').textContent).toBe('idle')

    // When the live session actually starts running, the avatar animates to 'thinking'.
    reactAct(() => {
      env.setLiveStatus('prod-blank', { running: true })
    })
    expect(screen.getByTestId('activity-test-role-2').textContent).toBe('thinking')

    // When the live session stops running, the avatar leaves 'thinking' (transitions to 'done' then settles).
    reactAct(() => {
      env.setLiveStatus('prod-blank', { running: false })
    })
    expect(screen.getByTestId('activity-test-role-2').textContent).toBe('done')

    env.dispose()
  })

  it('syncs an already-open non-blank Work Session ModelDirectory on a person model patch even when SessionHeaderAgent is unmounted', async () => {
    const modelEnv = createMockModelEnv({
      blank: false,
      projectedNext: { provider: 'openai', model: 'gpt-4o-mini' },
      projectedLastUsed: { provider: 'openai', model: 'gpt-4o-mini' },
      initialCurrent: { provider: 'openai', model: 'gpt-4o-mini' },
    })
    let currentPeople: readonly PersonEntity[] = [
      { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
      { id: EntityId('test-role-2'), rev: 1, kind: 'agent', name: 'test role 2', status: 'active', self: false, model: 'openai/gpt-4o-mini' } as PersonEntity,
    ]
    const workSessions: readonly SessionEntity[] = [
      { id: EntityId('ses_open'), rev: 1, title: 'Active session', agent: 'test-role-2', status: 'idle', created: 1, sessionId: 'open-non-blank-1' },
    ]
    const storeListeners = new Set<() => void>()
    const cleanups: (() => void)[] = []
    const store = {
      select: vi.fn(() => ({ getSnapshot: () => false, subscribe: () => () => undefined })),
      load: vi.fn(() => Promise.resolve()),
      refetch: vi.fn(() => Promise.resolve()),
      act: vi.fn(() => Promise.resolve({ ok: true as const })),
      selectKind: vi.fn(() => ({
        getSnapshot: () => ({ status: 'ready' as const, refreshing: false, items: [], byId: new Map() }),
        subscribe: () => () => undefined,
      })),
      project: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      selectList: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      all: vi.fn((kind: string) => {
        if (kind === 'person') return currentPeople
        if (kind === 'session') return workSessions
        return []
      }),
      subscribe: (listener: () => void) => {
        storeListeners.add(listener)
        return () => { storeListeners.delete(listener) }
      },
    } as never
    const ctx = {
      workspaceStore: store,
      locale: {
        register: () => () => undefined,
        bind: (ns: string) => (key: string) => `${ns}:${key}`,
        subscribe: () => () => undefined,
      },
      breadcrumbs: { register: () => () => undefined },
      slots: {
        inject: (_name: string, fn: () => () => void) => { cleanups.push(fn()) },
        register: () => () => undefined,
      },
      effect: (fn: () => (() => void) | undefined) => {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      provide: () => () => undefined,
      get: (key: string) => (modelEnv.ctx as { get(name: string): unknown }).get(key),
      inject: () => undefined,
    } as never as ClientContext

    applyClient(ctx)
    expect(modelEnv.select).not.toHaveBeenCalled()

    // Simulate remote person SSE patch while user is on Org & Agents (SessionHeaderAgent unmounted).
    currentPeople = [
      currentPeople[0],
      { ...currentPeople[1], rev: 2, model: 'anthropic/claude-sonnet-4' },
    ]
    for (const listener of storeListeners) listener()

    await waitFor(() => {
      expect(modelEnv.select).toHaveBeenCalledWith({
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        reasoningEffort: 'medium',
      })
    })
    expect(modelEnv.select).toHaveBeenCalledTimes(1)
    for (const cleanupFn of cleanups) cleanupFn()
  })
})
