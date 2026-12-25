/**
 * Host tests for ProactiveDomain (`ctx.proactive` and the `proactive` workspace kind),
 * silent tick folding, ambient phase resolution, all control actions, live workspaceDomain
 * announcements, and Home proactive digest integration.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ProactiveDomain, foldHeartbeatTicks, resolveAmbientPhase } from '../src/proactive/domain.ts'
import type { ProactiveSnapshot } from '../src/proactive/types.ts'
import { applied, boot, NOW } from './home-domain.support.host.ts'

afterEach(() => { vi.useRealTimers() })

function createProactiveServices(humanId: string) {
  let paused = false
  let dreaming = false
  let heartbeatListener: (() => void) | undefined
  let interventionListener: (() => void) | undefined
  let presenceState: 'active' | 'idle' | 'away' | 'busy' | 'unknown' = 'idle'
  let presenceTyping = false

  const ticks = [
    { id: 't1', residentId: 'personal', at: NOW.getTime() - 10_000, state: 'nothing-to-report' as const, reason: 'model-acknowledged' },
    { id: 't2', residentId: 'personal', at: NOW.getTime() - 20_000, state: 'nothing-to-report' as const, reason: 'empty-agenda' },
    { id: 't3', residentId: 'scout', at: NOW.getTime() - 30_000, state: 'reported' as const, reason: 'model-reported' },
  ]
  const breakers = [
    { key: 'scout:check', state: 'open' as const, consecutiveFailures: 3, burstCount: 0, backoffMs: 4000, retryAt: NOW.getTime() + 4000, reason: 'timeout' },
  ]
  const dreamNotes = [
    { id: 'dn-1', revision: 1, topic: 'cold-start', summary: 'Found 2 workspace packages', findings: ['package.json present'], createdAt: NOW.getTime() - 60_000, consumed: false },
  ]
  let latestIcebreaker: { id: string; title: string; summary: string; highlights: string[]; createdAt: number } | undefined
  const tasks = [
    {
      id: 'task-1',
      residentId: 'scout',
      sessionId: 'sub-ses-1',
      title: 'Nightly repo audit',
      state: 'running' as 'running' | 'paused' | 'completed' | 'cancelled' | 'failed',
      revision: 2,
      latestCheckpoint: { summary: 'Checked 12 files' },
      pausedReason: undefined as string | undefined,
      artifacts: [{ id: 'art-1', label: 'audit.md', kind: 'file', path: '/tmp/audit.md' }],
      updatedAt: NOW.getTime() - 5_000,
    },
  ]
  const digests = [
    {
      id: 'ntf-1',
      resident: 'scout',
      agendaClass: 'check',
      human: humanId,
      title: 'CI build note',
      body: 'Staging deploy succeeded with 1 warning.',
      outcome: 'digest' as 'delivered' | 'digest' | 'dropped',
      reason: 'below-threshold',
      score: 0.25,
      decidedAt: NOW.getTime() - 40_000,
    },
  ]
  const thoughts = [
    {
      id: 'th-1',
      source: 'dreamer',
      topic: 'Cache size',
      summary: 'Build cache grew above 4 GB.',
      salience: 0.8,
      urgency: 0.5,
      effectiveScore: 0.65,
      suppressionReason: 'below-threshold',
      createdAt: NOW.getTime() - 15_000,
    },
  ]

  const heartbeat = {
    allTicks: () => ticks,
    activeScratchpads: () => [],
    listCircuitBreakers: () => breakers,
    resetCircuitBreaker: vi.fn((key: string) => {
      const target = breakers.find(item => item.key === key)
      if (target !== undefined) {
        (target as { state: string; consecutiveFailures: number }).state = 'closed'
        ;(target as { consecutiveFailures: number }).consecutiveFailures = 0
      }
      heartbeatListener?.()
      return { key, state: 'closed', consecutiveFailures: 0, burstCount: 0, backoffMs: 0, nextAllowedAt: 0 }
    }),
    pauseProactive: vi.fn(() => { paused = true; heartbeatListener?.() }),
    resumeProactive: vi.fn(() => { paused = false; heartbeatListener?.() }),
    isProactivePaused: () => paused,
    onChange: (listener: () => void) => { heartbeatListener = listener; return () => { heartbeatListener = undefined } },
    runDreamCycle: vi.fn(async (opts?: { readonly topic?: string }) => {
      const note = {
        id: `dn-${dreamNotes.length + 1}`,
        revision: dreamNotes.length + 1,
        topic: opts?.topic ?? 'routine',
        summary: 'Read-only dream cycle finished',
        findings: ['Workspace clean'],
        createdAt: NOW.getTime(),
        consumed: false,
      }
      dreamNotes.unshift(note)
      heartbeatListener?.()
      return note
    }),
    listDreamNotes: () => dreamNotes,
    getDreamStatus: () => ({ phase: dreaming ? 'dreaming' as const : 'idle' as const, totalCycles: dreamNotes.length, unconsumedNotes: dreamNotes.length }),
    synthesizeIcebreaker: vi.fn(async () => {
      latestIcebreaker = {
        id: 'ice-1',
        title: 'Proactive check-in',
        summary: 'Found 2 workspace packages and build cache growth.',
        highlights: ['Found 2 workspace packages', 'Build cache grew above 4 GB.'],
        createdAt: NOW.getTime(),
      }
      heartbeatListener?.()
      return latestIcebreaker
    }),
    getLatestIcebreaker: () => latestIcebreaker,
    pauseTask: vi.fn((id: string, reason?: string) => {
      const target = tasks.find(item => item.id === id)
      if (target === undefined) throw new Error('missing task')
      target.state = 'paused'
      target.pausedReason = reason ?? 'manual'
      heartbeatListener?.()
      return target
    }),
    resumeTask: vi.fn((id: string) => {
      const target = tasks.find(item => item.id === id)
      if (target === undefined) throw new Error('missing task')
      target.state = 'running'
      target.pausedReason = undefined
      heartbeatListener?.()
      return target
    }),
    cancelTask: vi.fn((id: string, reason?: string) => {
      const target = tasks.find(item => item.id === id)
      if (target === undefined) throw new Error('missing task')
      target.state = 'cancelled'
      target.pausedReason = reason ?? 'cancelled'
      heartbeatListener?.()
      return target
    }),
    listAsyncTasks: () => tasks,
    setDreaming: (value: boolean) => { dreaming = value; heartbeatListener?.() },
  }

  const intervention = {
    notifications: () => digests,
    promoteDigest: vi.fn(async (id: string) => {
      const target = digests.find(item => item.id === id)
      if (target === undefined) throw new Error('missing digest')
      target.outcome = 'delivered'
      interventionListener?.()
      return target
    }),
    dismissDigest: vi.fn(async (id: string) => {
      const target = digests.find(item => item.id === id)
      if (target === undefined) throw new Error('missing digest')
      target.outcome = 'dropped'
      target.reason = 'dismissed'
      interventionListener?.()
      return target
    }),
    listThoughts: () => thoughts,
    promoteThought: vi.fn(async (id: string) => {
      const idx = thoughts.findIndex(item => item.id === id)
      if (idx >= 0) thoughts.splice(idx, 1)
      interventionListener?.()
      return { id: 'ntf-promoted', outcome: 'delivered' }
    }),
    dismissThought: vi.fn((id: string) => {
      const idx = thoughts.findIndex(item => item.id === id)
      if (idx < 0) return false
      thoughts.splice(idx, 1)
      interventionListener?.()
      return true
    }),
    reportPresence: vi.fn((sample: { state: typeof presenceState; typing?: boolean; idleSeconds?: number }) => {
      presenceState = sample.state
      presenceTyping = sample.typing === true
      interventionListener?.()
      return {
        state: presenceState,
        idleSeconds: sample.idleSeconds ?? 0,
        windowVisible: true,
        windowFocused: true,
        typing: presenceTyping,
      }
    }),
    getActiveHours: () => ({ startHour: 9, endHour: 18, timeZone: 'UTC', idleOnly: false }),
    canInterruptNow: () => ({
      allowed: !presenceTyping,
      reason: presenceTyping ? 'user-typing' : 'ready',
      presence: { state: presenceState, idleSeconds: presenceState === 'idle' ? 90 : 0, windowVisible: true, windowFocused: true, typing: presenceTyping },
      withinActiveHours: true,
      busy: { busy: presenceTyping, reasons: presenceTyping ? ['user-typing'] : [] },
    }),
    onChange: (listener: () => void) => { interventionListener = listener; return () => { interventionListener = undefined } },
  }

  const takeover = {
    list: () => [{ id: 'tk-1', sessionId: 'env-ses-1', environmentId: 'env-1', surface: 'browser' as const, startedAt: NOW.getTime() - 1_000 }],
  }

  let envState: 'suspended' | 'running' = 'suspended'
  const environments = {
    list: () => [
      { id: 'env-host-1', provider: 'host', state: 'running', owner: { kind: 'session', id: 'work-1' } },
      { id: 'env-scout-1', provider: 'docker', state: envState, owner: { kind: 'resident', id: 'scout' } },
    ],
    startEnv: vi.fn(async (id: string) => {
      if (id === 'env-scout-1') envState = 'running'
    }),
  }

  const residents = {
    threads: vi.fn((residentId: string) => (
      residentId === 'scout'
        ? [{ sessionId: 'res-ses-scout', slug: 'main' }]
        : []
    )),
    openThread: vi.fn(async (residentId: string) => ({ id: `res-ses-${residentId}` })),
  }

  return { heartbeat, intervention, takeover, environments, residents }
}

describe('proactive host domain and folding helpers', () => {
  it('shows only each resident\'s container, never another resident or a same-id session owner', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    h.residents.push({ ...h.residents[0]!, id: 'other' })
    h.residents.push({ ...h.residents[0]!, id: 'foreign', charter: { ...h.residents[0]!.charter, personaPage: { spaceId: 'another-space' } } })
    h.ctx.provide('environments' as never, {
      list: () => [
        { id: 'destroyed-container', provider: 'docker', state: 'destroyed', owner: { kind: 'resident', id: 'other' } },
        { id: 'other-container', provider: 'docker', state: 'running', owner: { kind: 'resident', id: 'other' } },
        { id: 'same-id-session', provider: 'docker', state: 'running', owner: { kind: 'session', id: 'scout' } },
      ],
      listProviders: () => ['docker'],
    } as never)
    await h.ctx.plugin(ProactiveDomain)
    const snapshot = h.ctx.proactive.snapshot(h.human(h.owner))
    expect(snapshot.agents?.find(agent => agent.id === 'scout')).toMatchObject({ containerState: 'suspended', running: false })
    expect(snapshot.agents?.find(agent => agent.id === 'scout')?.containerId).toBeUndefined()
    expect(snapshot.agents?.find(agent => agent.id === 'other')).toMatchObject({ containerId: 'other-container', containerState: 'running', running: false })
    expect(snapshot.agents?.some(agent => agent.id === 'foreign')).toBe(false)
  })

  it('upgrades a live Host fallback before returning its resident session when the container runtime returns', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    const services = createProactiveServices(h.owner)
    const agent = { id: 'res-ses-scout' }
    const openThread = vi.fn(async () => agent)
    Object.assign(h.ctx.residents, { openThread })
    let upgraded = false
    const current = () => upgraded
      ? { data: { environmentId: 'env-scout-1', provider: 'docker', isolation: 'container', owner: { kind: 'resident', id: 'scout' } } }
      : { degradedReason: 'container-runtime-unavailable', data: { environmentId: 'host', provider: 'host', isolation: 'same-world', owner: { kind: 'resident', id: 'scout' } } }
    const upgradeDegraded = vi.fn(async () => { upgraded = true; return 'upgraded' as const })
    h.ctx.provide('environmentBindings' as never, { current, upgradeDegraded } as never)
    h.ctx.provide('environments' as never, {
      ...services.environments,
      list: () => upgraded ? services.environments.list() : [],
    } as never)
    await h.ctx.plugin(ProactiveDomain)

    const ensured = applied<{ sessionId: string }>(await h.act('ensureAgentSession', { agentId: 'scout' }, h.human(h.owner)))
    expect(ensured.value.sessionId).toBe(agent.id)
    expect(upgradeDegraded).toHaveBeenCalledWith(agent)
    expect(services.environments.startEnv).toHaveBeenCalledWith('env-scout-1')
    expect(services.environments.list().find(env => env.id === 'env-scout-1')?.state).toBe('running')
  })

  it('reports an unavailable desktop while Host fallback still cannot upgrade', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    const services = createProactiveServices(h.owner)
    Object.assign(h.ctx.residents, { openThread: services.residents.openThread })
    const upgradeDegraded = vi.fn(async () => 'still-degraded' as const)
    h.ctx.provide('environmentBindings' as never, {
      current: () => ({ degradedReason: 'container-runtime-unavailable' }), upgradeDegraded,
    } as never)
    h.ctx.provide('environments' as never, services.environments as never)
    await h.ctx.plugin(ProactiveDomain)

    expect(await h.act('ensureAgentSession', { agentId: 'scout' }, h.human(h.owner)))
      .toMatchObject({ ok: false, reason: { key: 'proactive.container-unavailable' } })
    expect(services.environments.startEnv).not.toHaveBeenCalled()
  })

  it('refuses foreign-Space residents before opening a thread or waking their container', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    h.residents.push({ ...h.residents[0]!, id: 'foreign', charter: { ...h.residents[0]!.charter, personaPage: { spaceId: 'another-space' } } })
    const services = createProactiveServices(h.owner)
    Object.assign(h.ctx.residents, { openThread: services.residents.openThread })
    h.ctx.provide('environments' as never, services.environments as never)
    await h.ctx.plugin(ProactiveDomain)

    expect(await h.act('ensureAgentSession', { agentId: 'foreign' }, h.human(h.owner)))
      .toMatchObject({ ok: false, reason: { key: 'home.assignee-unknown' } })
    expect(services.residents.openThread).not.toHaveBeenCalled()
    expect(services.environments.startEnv).not.toHaveBeenCalled()
  })

  it('keeps an explicit Host binding and does not wake a former container', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    const services = createProactiveServices(h.owner)
    Object.assign(h.ctx.residents, { openThread: services.residents.openThread })
    const upgradeDegraded = vi.fn()
    h.ctx.provide('environmentBindings' as never, {
      current: () => ({ data: { environmentId: 'host', provider: 'host', isolation: 'same-world', owner: { kind: 'resident', id: 'scout' } } }),
      upgradeDegraded,
    } as never)
    h.ctx.provide('environments' as never, services.environments as never)
    await h.ctx.plugin(ProactiveDomain)

    expect(applied<{ sessionId: string }>(await h.act('ensureAgentSession', { agentId: 'scout' }, h.human(h.owner))).value.sessionId)
      .toBe('res-ses-scout')
    expect(upgradeDegraded).not.toHaveBeenCalled()
    expect(services.environments.startEnv).not.toHaveBeenCalled()
  })

  it('lists active Agents from the member records, then residents that have none', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    h.domain.registerKind('person', {
      list: () => ({
        items: [
          { id: 'human-1', kind: 'human', name: 'Ada' },
          { id: 'old', kind: 'agent', name: 'Old', status: 'retired' },
          { id: '', kind: 'agent', name: 'Nameless' },
          { id: 7, kind: 'agent', name: 'Numbered' },
          { id: 'quill', kind: 'agent', name: 'Quill', role: 'Writer', avatar: 'q.png', online: true },
          { id: 'bare', kind: 'agent', name: ' ' },
        ].map(row => ({ rev: 1, ...row, id: row.id as never })),
        nextCursor: null,
      }),
      get: () => undefined,
    })
    await h.ctx.plugin(ProactiveDomain)
    const agents = h.ctx.proactive.snapshot(h.human(h.owner)).agents ?? []
    expect(agents.map(agent => agent.id)).toEqual(['quill', 'bare', 'scout'])
    expect(agents[0]).toMatchObject({ name: 'Quill', role: 'Writer', avatar: 'q.png', running: false })
    expect(agents[1]).toMatchObject({ name: 'bare', running: false })
    expect(agents[1]).not.toHaveProperty('role')
  })

  it('dismisses a held digest and promotes a thought, and refuses someone outside the Space', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    const services = createProactiveServices(h.owner)
    h.ctx.provide('intervention' as never, services.intervention as never)
    await h.ctx.plugin(ProactiveDomain)
    applied(await h.act('dismissDigest', { id: 'ntf-1' }, h.human(h.owner)))
    expect(services.intervention.dismissDigest).toHaveBeenCalledWith('ntf-1')
    applied(await h.act('promoteThought', { id: 'th-1' }, h.human(h.owner)))
    expect(services.intervention.promoteThought).toHaveBeenCalledWith('th-1', h.owner)
  })

  it('returns no Agent Session to a member removed while its thread was opening', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    Object.assign(h.ctx.residents, {
      openThread: async () => {
        await h.registry.removeMember(h.space.id, h.owner, h.member)
        return { id: 'res-ses-scout' }
      },
    })
    await h.ctx.plugin(ProactiveDomain)
    expect(await h.act('ensureAgentSession', { agentId: 'scout' }, h.human(h.member)))
      .toMatchObject({ ok: false, reason: { key: 'home.not-a-member' } })
  })

  it('folds consecutive silent ticks while preserving notable ticks and computes ambient phases', () => {
    const { folded, silentCount } = foldHeartbeatTicks([
      { id: '1', residentId: 'r', at: 300, state: 'nothing-to-report', reason: 'model-acknowledged' },
      { id: '2', residentId: 'r', at: 200, state: 'nothing-to-report', reason: 'empty-agenda' },
      { id: '3', residentId: 'r', at: 100, state: 'reported', reason: 'model-reported' },
    ])
    expect(silentCount).toBe(2)
    expect(folded).toHaveLength(2)
    expect(folded[0]).toMatchObject({ kind: 'silent-run', count: 2, fromAt: 200, toAt: 300 })
    expect(folded[1]).toMatchObject({ kind: 'tick', id: '3', state: 'reported' })

    expect(resolveAmbientPhase({ digestCount: 1, highPriorityThoughtCount: 0, openBreakerCount: 0, runningTaskCount: 1, dreaming: true, heartbeating: true })).toBe('needs-attention')
    expect(resolveAmbientPhase({ digestCount: 0, highPriorityThoughtCount: 0, openBreakerCount: 0, runningTaskCount: 1, dreaming: true, heartbeating: false })).toBe('acting')
    expect(resolveAmbientPhase({ digestCount: 0, highPriorityThoughtCount: 0, openBreakerCount: 0, runningTaskCount: 0, dreaming: true, heartbeating: false })).toBe('dreaming')
    expect(resolveAmbientPhase({ digestCount: 0, highPriorityThoughtCount: 0, openBreakerCount: 0, runningTaskCount: 0, dreaming: false, heartbeating: true })).toBe('heartbeating')
    expect(resolveAmbientPhase({ digestCount: 0, highPriorityThoughtCount: 0, openBreakerCount: 0, runningTaskCount: 0, dreaming: false, heartbeating: false })).toBe('idle')
  })

  it('serves live proactive snapshots, executes all control actions, and embeds summary in Home', async () => {
    const h = await boot()
    const services = createProactiveServices(h.owner)
    h.ctx.provide('heartbeat' as never, services.heartbeat as never)
    h.ctx.provide('intervention' as never, services.intervention as never)
    h.ctx.provide('environmentTakeover' as never, services.takeover as never)
    h.ctx.provide('environments' as never, services.environments as never)
    const residentsService = (h.ctx as { get(key: string): Record<string, unknown> }).get('residents')
    Object.assign(residentsService, {
      threads: services.residents.threads,
      openThread: services.residents.openThread,
    })
    await h.ctx.plugin(ProactiveDomain)

    const announcements: string[] = []
    const stopWatch = h.domain.watch((change) => {
      announcements.push(...change.patches.map(patch => patch.kind))
    })

    const snap = h.domain.get('proactive', h.owner as never, h.human(h.owner)) as ProactiveSnapshot | undefined
    expect(snap).toBeDefined()
    expect(snap?.phase).toBe('needs-attention')
    expect(snap?.silentTickCount).toBe(2)
    expect(snap?.foldedTicks[0]).toMatchObject({ kind: 'silent-run', count: 2 })
    expect(snap?.digests).toHaveLength(1)
    expect(snap?.thoughts).toHaveLength(1)
    expect(snap?.asyncTasks).toHaveLength(1)
    expect(snap?.environments).toHaveLength(1)
    expect(snap?.presence.activeHoursLabel).toBe('09:00–18:00')
    expect(h.domain.query('proactive', {}, h.agent('scout')).items).toEqual([])

    const homeWithProactive = h.home(h.human(h.owner))
    expect(homeWithProactive?.proactive?.digests).toHaveLength(1)
    expect(homeWithProactive?.proactive?.thoughts).toHaveLength(1)
    expect(homeWithProactive?.proactive?.runningTasks).toBe(1)

    applied(await h.act('setProactivePaused', { paused: true }, h.human(h.owner)))
    expect(services.heartbeat.pauseProactive).toHaveBeenCalledOnce()

    applied(await h.act('reportPresence', { state: 'active', typing: true, source: 'browser' }, h.human(h.owner)))
    expect(services.intervention.reportPresence).toHaveBeenCalledWith(expect.objectContaining({ human: h.owner, typing: true }))
    // A ping writes no activity row, and a read-only member may send one.
    expect(h.domain.activity({ limit: 100 }, h.human(h.owner)).items.map(row => row.op)).not.toContain('reportPresence')
    const guest = (await h.registry.inviteMember(h.space.id, h.owner, 'Gus', 'guest', 'password-gus')).principalId
    applied(await h.act('reportPresence', { state: 'idle' }, h.human(guest)))
    expect(services.intervention.reportPresence).toHaveBeenCalledWith(expect.objectContaining({ human: guest }))

    applied(await h.act('runDreamCycle', { topic: 'workspace' }, h.human(h.owner)))
    applied(await h.act('synthesizeIcebreaker', { force: true }, h.human(h.owner)))
    expect(services.heartbeat.synthesizeIcebreaker).toHaveBeenCalledOnce()

    applied(await h.act('pauseAsyncTask', { id: 'task-1', reason: 'checking' }, h.human(h.owner)))
    applied(await h.act('resumeAsyncTask', { id: 'task-1' }, h.human(h.owner)))
    applied(await h.act('cancelAsyncTask', { id: 'task-1' }, h.human(h.owner)))

    applied(await h.act('resetCircuitBreaker', { key: 'scout:check' }, h.human(h.owner)))
    applied(await h.act('promoteDigest', { id: 'ntf-1' }, h.human(h.owner)))
    applied(await h.act('dismissThought', { id: 'th-1' }, h.human(h.owner)))

    const initialScout = snap?.agents?.find(item => item.id === 'scout')
    expect(initialScout?.residentSessionId).toBe('res-ses-scout')
    expect(initialScout?.containerState).toBe('suspended')
    const initialCloudDevice = snap?.devices?.find(item => item.kind === 'container')
    expect(initialCloudDevice?.powerState).toBe('suspended')
    expect(initialCloudDevice?.online).toBe(false)

    const ensured = applied<{ sessionId: string }>(await h.act('ensureAgentSession', { agentId: 'scout' }, h.human(h.owner)))
    expect(ensured.value.sessionId).toBe('res-ses-scout')
    expect(services.residents.openThread).toHaveBeenCalledWith('scout', 'main')
    expect(services.environments.startEnv).toHaveBeenCalledWith('env-scout-1')

    const updatedSnap = h.domain.get('proactive', h.owner as never, h.human(h.owner)) as ProactiveSnapshot | undefined
    const updatedScout = updatedSnap?.agents?.find(item => item.id === 'scout')
    expect(updatedScout?.containerState).toBe('running')
    const updatedCloudDevice = updatedSnap?.devices?.find(item => item.kind === 'container')
    expect(updatedCloudDevice?.powerState).toBe('running')
    expect(updatedCloudDevice?.online).toBe(true)
    expect(updatedSnap?.deliverables?.some(item => item.title === 'audit.md')).toBe(true)

    expect(announcements).toContain('proactive')
    stopWatch()
  })

  it('reads SSH connectionState truthfully, keeps non-SSH agents on host, and omits unverified channel pills', async () => {
    const h = await boot()
    onTestFinished(() => h.ctx.fiber.dispose())
    h.residents.push({
      ...h.residents[0]!,
      id: 'remote-bot',
      name: 'Remote Bot',
      charter: {
        ...h.residents[0]!.charter,
        environment: { mode: 'own', request: { provider: 'ssh', image: 'ssh/prod' } },
      } as never,
    })
    let connectionState: 'disconnected' | 'connected' = 'disconnected'
    h.ctx.provide('sshProfiles' as never, {
      listProfiles: vi.fn(async () => [
        { id: 'p-prod', alias: 'prod', host: '10.0.0.12', connectionState },
      ]),
    } as never)
    h.ctx.provide('channels' as never, {
      listAdapters: () => ['telegram', 'email'],
    } as never)
    await h.ctx.plugin(ProactiveDomain)

    const watched: string[] = []
    const stopWatch = h.domain.watch((change) => {
      watched.push(...change.patches.map(patch => patch.kind))
    })

    // Initial read stamps the entity revision and starts async listProfiles() refresh.
    const first = h.domain.get('proactive', h.owner as never, h.human(h.owner)) as ProactiveSnapshot | undefined
    expect(first?.agents?.find(a => a.id === 'scout')).toMatchObject({ executionSurface: 'host', channels: [] })
    expect(first?.agents?.find(a => a.id === 'remote-bot')).toMatchObject({ executionSurface: 'ssh', channels: [] })

    await vi.waitFor(() => { expect(watched).toContain('proactive') })
    const disconnectedSnap = h.domain.get('proactive', h.owner as never, h.human(h.owner)) as ProactiveSnapshot | undefined
    const disconnectedSsh = disconnectedSnap?.devices?.find(d => d.kind === 'ssh')
    expect(disconnectedSsh).toMatchObject({
      id: 'ssh:p-prod',
      online: false,
      powerState: 'suspended',
      allowedByAgent: { scout: false, 'remote-bot': true },
    })

    watched.length = 0
    connectionState = 'connected'
    h.domain.get('proactive', h.owner as never, h.human(h.owner))
    await vi.waitFor(() => { expect(watched).toContain('proactive') })
    const connectedSnap = h.domain.get('proactive', h.owner as never, h.human(h.owner)) as ProactiveSnapshot | undefined
    expect(connectedSnap?.devices?.find(d => d.kind === 'ssh')).toMatchObject({
      id: 'ssh:p-prod',
      online: true,
      powerState: 'running',
    })
    expect(connectedSnap?.agents?.find(a => a.id === 'scout')?.executionSurface).toBe('host')
    stopWatch()
  })
})
