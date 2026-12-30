import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config,
  createEnvironmentPlugin,
  EnvironmentBindings,
  EnvironmentBindingConfig,
  formatEnvironment,
  isEnvironmentBindingMode,
  normalizeResidentEnvironmentSection,
  environmentBindingProjection,
  loggedBinding,
  type EnvironmentBoundData,
  type EnvironmentBindingState,
  type EnvironmentChangedData,
} from '../src/index.ts'
import { createFakeHelperConnection, createFakeProvider, type FakeProviderHarness } from './support.ts'

const IMAGE = `orsus/env-gui@sha256:${'b'.repeat(64)}`

/** Builds a test double that implements only the members a test reads. */
function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

interface LoggedEvent { type: string; data: EnvironmentBoundData | EnvironmentChangedData }

function fakeAgent(id: string, options: { parent?: string; seeded?: boolean; status?: 'idle' | 'running' } = {}): { agent: Agent; events: LoggedEvent[]; setStatus: (status: 'idle' | 'running') => void } {
  const events: LoggedEvent[] = []
  let status = options.status ?? 'idle'
  const session = fakeOf<Session>({
    id,
    header: { id, cwd: '/work/project-a', isSeeded: options.seeded ?? false, parentSession: options.parent },
    append: (type: string, data: LoggedEvent['data']) => { events.push({ type, data }) },
    snapshotEvents: () => events,
  })
  const agent = { id: id as SessionId, session, get status() { return status } } as Agent
  return { agent, events, setStatus: (next) => { status = next } }
}

/** Folds the fake Session's events through the real projection definition. */
function loggedFolded(session: Session): EnvironmentBindingState {
  let state = environmentBindingProjection.init()
  for (const event of session.snapshotEvents()) state = environmentBindingProjection.apply(state, event)
  return state
}

describe('environment binding', () => {
  let ctx: Context
  let clock: FakeClock
  const agents = new Map<string, Agent>()
  const commands: { handler: (input: { agent: Agent; rawInput: string }) => unknown }[] = []
  const emitted: string[] = []
  const mounts: string[] = []
  let docker: FakeProviderHarness
  let bindingFiber: Awaited<ReturnType<Context['plugin']>>

  /** Switches of the fake preset composition and helper service that a test flips before mounting. */
  const fakes = { presets: true, helper: true, composed: false, overlayFails: false }
  const presetFileSystem = fakeOf<FileSystem>({})
  const promptContexts: Array<{ text: (input: { agent?: Agent }) => string }> = []

  async function mount(mode: Parameters<typeof EnvironmentBindingConfig>[0] = {}): Promise<EnvironmentBindings> {
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
    docker = createFakeProvider({
      kind: 'docker',
      connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: createFakeHelperConnection(), close: () => Promise.resolve() }),
    })
    ctx.environments.registerProvider(docker.provider)
    if (fakes.presets) {
      ctx.provide('agentPresets', fakeOf<Context['agentPresets']>({
        composedPreset: () => fakes.composed ? 'standard' : undefined,
        serviceFor: (_agent: Agent, name: string) => name === 'fs' ? presetFileSystem : undefined,
        overlay: (_ctx: Context, overlay: unknown) => {
          if (fakes.overlayFails && overlay !== undefined) return Promise.reject(new Error('overlay refused'))
          mounts.push(overlay === undefined ? 'overlay:clear' : 'overlay:set')
          return Promise.resolve()
        },
      }))
    }
    if (fakes.helper) {
      ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({
        registerConnection: (name: string) => { mounts.push(`register:${name}`); return () => { mounts.push(`unregister:${name}`); return Promise.resolve() } },
      }))
    }
    ctx.provide('sessionProjections', fakeOf<Context['sessionProjections']>({
      register: () => () => {},
      stateOf: (session: Session) => loggedFolded(session),
    }))
    ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as Context['agents'])
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getContextOrder: () => 126,
      context: (definition: { text: (input: { agent?: Agent }) => string }) => { promptContexts.push(definition); return () => {} },
    }))
    ctx.provide('commands', fakeOf<Context['commands']>({ register: (definition: { handler: (input: { agent: Agent; rawInput: string }) => unknown }) => { commands.push(definition); return () => {} } }))
    ctx.on('environment/bound', (_id, data) => { emitted.push(`bound:${data.mode}`) })
    ctx.on('environment/changed', (_id, data) => { emitted.push(`changed:${data.reason}`) })
    bindingFiber = await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig(mode))
    return ctx.environmentBindings
  }

  async function created(agent: Agent): Promise<void> {
    agents.set(agent.id, agent)
    await ctx.serial('agent/created', { agent, source: 'startup' })
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    agents.clear()
    commands.length = 0
    emitted.length = 0
    mounts.length = 0
    promptContexts.length = 0
    Object.assign(fakes, { presets: true, helper: true, composed: false, overlayFails: false })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('reads the filesystem of the Agent preset, and none without a preset composition', async () => {
    const bindings = await mount()
    const { agent } = fakeAgent('s1')
    expect(bindings.filesystemOf(agent)).toBe(presetFileSystem)
  })

  it('reads no filesystem when no preset composition is mounted', async () => {
    fakes.presets = false
    const bindings = await mount()
    expect(bindings.filesystemOf(fakeAgent('s1').agent)).toBeUndefined()
  })

  it('tells the model that a disabled posture is an open Host network but no network in an isolated environment', async () => {
    await mount()
    const { agent, events } = fakeAgent('s1')
    await created(agent)
    const host = events[0]?.data as EnvironmentBoundData
    const disabled = { ...host, egress: { ...host.egress, posture: 'disabled' as const, allow: 0, deny: 0 } }
    expect(formatEnvironment({ ...disabled, isolation: 'same-world' }))
      .toContain('Network egress: unrestricted (direct host network; egress proxy filter disabled).')
    const container = formatEnvironment({ ...disabled, isolation: 'container' })
    expect(container).toContain('Network egress: disabled (0 allowed, 0 denied domains).')
    expect(container).not.toContain('unrestricted')
    expect(formatEnvironment({ ...disabled, notice: 'This server serves files only.' })).toContain('This server serves files only.')
  })

  it('names the four modes', () => {
    expect(['own', 'project', 'host', 'ephemeral', 'x'].map(isEnvironmentBindingMode)).toEqual([true, true, true, true, false])
  })

  it('binds a work Session to the host environment by default and logs the facts once', async () => {
    const bindings = await mount()
    const { agent, events } = fakeAgent('s1')
    await created(agent)
    expect(events).toHaveLength(1)
    const data = events[0]?.data as EnvironmentBoundData
    expect(data).toMatchObject({ mode: 'host', source: 'default', provider: 'host', isolation: 'same-world', workspacePath: '/work/project-a', display: 'unavailable', owner: { kind: 'project', id: '@host' } })
    expect(emitted).toEqual(['bound:host'])
    expect(loggedBinding(ctx.sessionProjections, agent.session)?.current).toEqual(data)
    expect(formatEnvironment(data)).toContain('/work/project-a')
    expect(formatEnvironment(undefined)).toBe('')
    expect(bindings.current(agent)?.lease.active).toBe(true)
  })

  it('shares one host environment among Sessions and releases the lease on disposal', async () => {
    const bindings = await mount()
    const one = fakeAgent('s1')
    const two = fakeAgent('s2')
    await created(one.agent)
    await created(two.agent)
    expect(ctx.environments.list()).toHaveLength(1)
    expect(ctx.environments.activeLeaseCount(ctx.environments.list()[0]!.id)).toBe(2)
    ctx.emit('agent/disposed', { agent: one.agent })
    await Promise.resolve()
    expect(bindings.current(one.agent)).toBeUndefined()
  })

  it.each([
    ['own', 'session', 's1'],
    ['ephemeral', 'session', 's1'],
    ['project', 'project', undefined],
  ] as const)('binds %s mode to an isolated environment owned by a %s', async (mode, kind, id) => {
    await mount({ mode })
    const { agent, events } = fakeAgent('s1')
    await created(agent)
    expect(events[0]?.data).toMatchObject({ mode, provider: 'docker', isolation: 'container', os: 'linux', workspacePath: '/workspace', display: 'available', egress: { posture: 'balanced', allow: 0, deny: 0 } })
    expect(events[0]?.data).toHaveProperty('owner.kind', kind)
    expect(events[0]?.data).toHaveProperty('owner.id', id ?? expect.stringMatching(/^[0-9a-f]{32}$/u))
  })

  it('shares one 8 GiB resident desktop and owner volumes between a charter rebind and simultaneous manual provisioning', async () => {
    const bindings = await mount()
    const { agent } = fakeAgent('olive-main')
    await created(agent)
    const owner = { kind: 'resident', id: 'olive' } as const
    const section = normalizeResidentEnvironmentSection({
      mode: 'own', autoFallbackToHost: false, request: { provider: 'docker', resources: { cpus: 4, memoryMiB: 8192 } },
    })
    const spec = await ctx.environments.resolve(section.request!)
    const [, desktop] = await Promise.all([
      bindings.rebind(agent, section, { source: 'charter', residentId: owner.id }, 'charter'),
      ctx.environments.provision(spec, owner, { kind: 'human', id: agent.id }),
    ])
    expect(ctx.environments.list({ owner })).toHaveLength(1)
    expect(desktop.volumes.map(volume => volume.mountPath)).toEqual(['/workspace', '/workspace/.chromium-profile'])
    expect(bindings.current(agent)?.data).toMatchObject({ environmentId: desktop.id, provider: 'docker', owner })
    expect(bindings.current(agent)?.mounted).toBe(true)
  })

  it('reuses a live sibling by default and honors explicit device ids without substituting another device', async () => {
    const bindings = await mount()
    const { agent } = fakeAgent('olive')
    const owner = { kind: 'resident', id: 'olive' } as const
    const section = { mode: 'own', request: { provider: 'docker' } } as const
    const spec = await ctx.environments.resolve(section.request)
    const actor = { kind: 'human', id: agent.id } as const
    const stopped = await ctx.environments.provision(spec, owner, actor)
    const live = await ctx.environments.provision(spec, owner, actor)
    const lease = await ctx.environments.lease(live.id, { kind: 'human', id: 'desktop', priority: 'work' })
    const initial = await bindings.bind(agent, section, { source: 'charter', residentId: owner.id })
    expect(initial.data.environmentId).toBe(live.id)
    await bindings.rebind(agent, section, { source: 'command', owner, environmentId: stopped.id }, 'command')
    expect(bindings.current(agent)?.data.environmentId).toBe(stopped.id)
    await expect(bindings.rebind(agent, section, {
      source: 'command', owner: { kind: 'resident', id: 'other' }, environmentId: live.id,
    }, 'command')).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
    expect(bindings.current(agent)?.data.environmentId).toBe(stopped.id)
    expect(ctx.environments.list()).toHaveLength(2)
    await lease.release()
  })

  it('reuses the owned environment and uses the resident as owner', async () => {
    const bindings = await mount({ mode: 'none' })
    const { agent } = fakeAgent('s1')
    const first = await bindings.bind(agent, { mode: 'own' }, { source: 'charter', residentId: 'res-1' })
    expect(first.data.owner).toEqual({ kind: 'resident', id: 'res-1' })
    const other = fakeAgent('s2')
    const second = await bindings.bind(other.agent, { mode: 'own' }, { source: 'charter', residentId: 'res-1' })
    expect(second.data.environmentId).toBe(first.data.environmentId)
    await expect(bindings.bind(agent, { mode: 'own' }, { source: 'charter' })).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
  })

  it('leaves declined and unconfigured Agents unbound', async () => {
    const bindings = await mount({ mode: 'none' })
    const plain = fakeAgent('s1')
    await created(plain.agent)
    expect(plain.events).toHaveLength(0)
    const declined = fakeAgent('s2')
    bindings.decline(declined.agent)
    await created(declined.agent)
    expect(declined.events).toHaveLength(0)
  })

  it('lets subagents inherit and forks keep the parent binding', async () => {
    const bindings = await mount({ mode: 'none' })
    const parent = fakeAgent('p')
    await created(parent.agent)
    await bindings.bind(parent.agent, { mode: 'own' }, { source: 'command' })
    const child = fakeAgent('c', { parent: 'p' })
    const fork = fakeAgent('f', { parent: 'p', seeded: true })
    await created(child.agent)
    await created(fork.agent)
    expect(child.events[0]?.data).toMatchObject({ source: 'inherited', mode: 'own' })
    expect(fork.events[0]?.data).toMatchObject({ source: 'fork', mode: 'own' })
    expect((child.events[0]?.data as EnvironmentBoundData).environmentId)
      .toBe((parent.events[0]?.data as EnvironmentBoundData).environmentId)
  })

  it('changes binding at the next turn boundary while a turn runs', async () => {
    const bindings = await mount()
    const { agent, events, setStatus } = fakeAgent('s1')
    await created(agent)
    setStatus('running')
    expect(await bindings.rebind(agent, { mode: 'own' }, { source: 'command' }, 'command')).toBe('queued')
    expect(events).toHaveLength(1)
    await ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ type: 'environment/changed', data: { reason: 'command', previous: { mode: 'host' }, current: { mode: 'own' } } })
    expect(loggedBinding(ctx.sessionProjections, agent.session)?.current).toMatchObject({ mode: 'own' })
    expect(emitted).toEqual(['bound:host', 'changed:command'])
  })

  it('rejects a pre-step without applying a pending change', async () => {
    const bindings = await mount()
    const { agent, events, setStatus } = fakeAgent('s1')
    await created(agent)
    setStatus('running')
    await bindings.rebind(agent, undefined, { source: 'command' }, 'released')
    await ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'reject' }))
    expect(events).toHaveLength(1)
  })

  describe('maintenance', () => {
    it('runs queued steps between the release and the next lease, then reports their outcomes', async () => {
      const bindings = await mount({ mode: 'own' })
      const { agent, events, setStatus } = fakeAgent('s1')
      await created(agent)
      const id = bindings.current(agent)!.data.environmentId
      const seen: string[] = []
      setStatus('running')
      expect(await bindings.maintain(agent, { label: 'first', run: (env) => { seen.push(`${env}:${ctx.environments.activeLeaseCount(env)}`); return Promise.resolve() } })).toBe('queued')
      await bindings.maintain(agent, { label: 'second', run: () => Promise.reject(new Error('boom')) })
      await bindings.maintain(agent, { label: 'third', run: vi.fn().mockRejectedValue('plain') })
      expect(bindings.maintenance(agent)).toEqual({ queued: ['first', 'second', 'third'], outcomes: [] })
      await ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
      expect(seen).toEqual([`${id}:0`])
      expect(bindings.maintenance(agent)).toEqual({
        queued: [],
        outcomes: [{ label: 'first', ok: true }, { label: 'second', ok: false, message: 'boom' }, { label: 'third', ok: false, message: 'plain' }],
      })
      expect(events[1]).toMatchObject({ type: 'environment/changed', data: { reason: 'command', previous: { mode: 'own' }, current: { mode: 'own' } } })
      expect(bindings.current(agent)?.lease.active).toBe(true)
      ctx.emit('agent/disposed', { agent })
      expect(bindings.maintenance(agent).outcomes).toEqual([])
    })

    it('binds an unbound Agent at the turn boundary without running maintenance', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent, events, setStatus } = fakeAgent('s1', { status: 'running' })
      expect(await bindings.rebind(agent, { mode: 'own' }, { source: 'command' }, 'command')).toBe('queued')
      setStatus('running')
      await ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
      expect(events.map(event => event.type)).toEqual(['environment/bound'])
      expect(bindings.maintenance(agent)).toEqual({ queued: [], outcomes: [] })
    })

    it('applies at once for an idle Agent, joins a pending change, and refuses an unbound Agent', async () => {
      const bindings = await mount({ mode: 'own' })
      const { agent, setStatus } = fakeAgent('s1')
      await created(agent)
      expect(await bindings.maintain(agent, { label: 'now', run: () => Promise.resolve() })).toBe('applied')
      expect(bindings.maintenance(agent).outcomes).toEqual([{ label: 'now', ok: true }])
      setStatus('running')
      await bindings.rebind(agent, undefined, { source: 'command' }, 'released')
      await bindings.maintain(agent, { label: 'before-release', run: () => Promise.resolve() })
      await ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
      expect(bindings.current(agent)).toBeUndefined()
      expect(bindings.maintenance(agent).outcomes).toEqual([{ label: 'before-release', ok: true }])
      await expect(bindings.maintain(agent, { label: 'x', run: () => Promise.resolve() })).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
    })
  })

  describe('ephemeral mode', () => {
    it('destroys the environment and its volumes when the Agent is disposed', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const { agent } = fakeAgent('s1')
      await created(agent)
      const id = bindings.current(agent)!.data.environmentId
      expect(ctx.environments.get(id)).toMatchObject({ state: 'running', createdBy: { kind: 'system', id: 'environment-ephemeral' } })
      ctx.emit('agent/disposed', { agent })
      await vi.waitFor(() => { expect(ctx.environments.get(id)?.state).toBe('destroyed') })
      expect(docker.calls.remove).toEqual([{ id: ctx.environments.get(id)?.providerInstanceId, keepVolumes: false }])
    })

    it('keeps the environment of an inheriting subagent until its owner ends', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const parent = fakeAgent('p')
      await created(parent.agent)
      const child = fakeAgent('c', { parent: 'p' })
      await created(child.agent)
      const id = bindings.current(parent.agent)!.data.environmentId
      expect(bindings.current(child.agent)?.data.environmentId).toBe(id)
      ctx.emit('agent/disposed', { agent: child.agent })
      await Promise.resolve()
      expect(ctx.environments.get(id)?.state).toBe('running')
      ctx.emit('agent/disposed', { agent: parent.agent })
      await vi.waitFor(() => { expect(ctx.environments.get(id)?.state).toBe('destroyed') })
    })

    it('destroys the environment when the Agent rebinds to another mode, and keeps owned environments of other modes', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const { agent } = fakeAgent('s1')
      await created(agent)
      const ephemeral = bindings.current(agent)!.data.environmentId
      await bindings.rebind(agent, { mode: 'own' }, { source: 'command' }, 'command')
      expect(ctx.environments.get(ephemeral)?.state).toBe('destroyed')
      const owned = bindings.current(agent)!.data.environmentId
      expect(owned).not.toBe(ephemeral)
      ctx.emit('agent/disposed', { agent })
      await Promise.resolve()
      expect(ctx.environments.get(owned)?.state).toBe('running')
    })

    it('destroys live ephemeral environments when the binding plugin unloads', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const { agent } = fakeAgent('s1')
      await created(agent)
      const id = bindings.current(agent)!.data.environmentId
      await bindingFiber.dispose()
      expect(ctx.environments.get(id)?.state).toBe('destroyed')
    })

    it('logs a failed destroy and still ends the Agent', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const { agent } = fakeAgent('s1')
      await created(agent)
      const id = bindings.current(agent)!.data.environmentId
      ctx.environments.destroy = () => Promise.reject(new Error('engine refused'))
      ctx.emit('agent/disposed', { agent })
      await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain(id) })
      expect(bindings.current(agent)).toBeUndefined()
    })
  })

  describe('mounting the Agent tools', () => {
    it('accepts a valid configured request', async () => {
      await mount({ mode: 'own', request: { image: IMAGE, profile: 'isolated' } })
      const { agent, events } = fakeAgent('s1')
      await created(agent)
      expect(events[0]?.data).toMatchObject({ mode: 'own', image: IMAGE })
    })

    it('shows the live binding in the runtime context', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent } = fakeAgent('s1')
      const text = promptContexts[0]!.text
      expect(text({})).toBe('')
      expect(text({ agent })).toBe('')
      await bindings.bind(agent, { mode: 'own' }, { source: 'command' })
      expect(text({ agent })).toContain(`Your tools run in environment ${bindings.current(agent)!.data.environmentId}`)
    })

    it('mounts on bind and unmounts before the lease is released on release', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent } = fakeAgent('s1')
      const binding = await bindings.bind(agent, { mode: 'own' }, { source: 'command' })
      expect(binding.mounted).toBe(true)
      expect(mounts).toEqual([`register:environment:${agent.id}`, 'overlay:set'])
      await bindings.rebind(agent, undefined, { source: 'command' }, 'released')
      expect(mounts.slice(2)).toEqual(['overlay:clear', `unregister:environment:${agent.id}`])
      expect(binding.lease.active).toBe(false)
    })

    it('keeps Host providers for a host binding and clears an inherited overlay', async () => {
      fakes.composed = true
      const bindings = await mount({ mode: 'none' })
      const binding = await bindings.bind(fakeAgent('s1').agent, { mode: 'host' }, { source: 'command' })
      expect(binding.mounted).toBe(false)
      expect(mounts).toEqual(['overlay:clear'])
    })

    it('does not touch the composition of a host binding without an inherited overlay', async () => {
      const bindings = await mount({ mode: 'none' })
      const binding = await bindings.bind(fakeAgent('s1').agent, { mode: 'host' }, { source: 'command' })
      expect(binding.mounted).toBe(false)
      expect(mounts).toEqual([])
    })

    it.each([
      ['presets', 'no agent preset composition is mounted'],
      ['helper', 'the remote-helper service is not mounted'],
    ] as const)('refuses an isolated binding when %s are missing', async (missing, message) => {
      fakes[missing] = false
      const bindings = await mount({ mode: 'none' })
      const { agent, events } = fakeAgent('s1')
      const refused = bindings.bind(agent, { mode: 'ephemeral' }, { source: 'command' })
      await expect(refused).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
      await expect(refused).rejects.toThrow(message)
      expect(events).toEqual([])
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed'])
    })

    it('unregisters the connection and destroys the record when the overlay fails', async () => {
      fakes.overlayFails = true
      const bindings = await mount({ mode: 'none' })
      const { agent, events } = fakeAgent('s1')
      await expect(bindings.bind(agent, { mode: 'ephemeral' }, { source: 'command' })).rejects.toThrow('overlay refused')
      expect(mounts).toEqual([`register:environment:${agent.id}`, `unregister:environment:${agent.id}`])
      expect(events).toEqual([])
      expect(ctx.environments.list().map(record => [record.state, ctx.environments.activeLeaseCount(record.id)])).toEqual([['destroyed', 0]])
    })

    it('logs a lease that cannot be released when the Agent ends', async () => {
      const bindings = await mount({ mode: 'own' })
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const { agent } = fakeAgent('s1')
      await created(agent)
      bindings.current(agent)!.lease.release = () => Promise.reject(new Error('release refused'))
      ctx.emit('agent/disposed', { agent })
      await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain('release refused') })
    })

    it('records no change when an unbound Agent fails to bind at the turn boundary', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent, events } = fakeAgent('s1')
      ctx.environments.lease = () => Promise.reject(new Error('lease refused'))
      await expect(bindings.rebind(agent, { mode: 'own' }, { source: 'command' }, 'command')).rejects.toThrow('lease refused')
      expect(events).toEqual([])
    })

    it('does nothing when an unbound Agent is released', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent, events } = fakeAgent('s1')
      await bindings.rebind(agent, undefined, { source: 'command' }, 'released')
      expect(events).toEqual([])
    })
  })

  describe('logged facts follow the live binding', () => {
    it('preserves the previous binding atomically when acquiring the new binding fails', async () => {
      const bindings = await mount({ mode: 'own' })
      const { agent, events, setStatus } = fakeAgent('s1')
      await created(agent)
      const previousBinding = bindings.current(agent)
      const lease = ctx.environments.lease.bind(ctx.environments)
      ctx.environments.lease = () => Promise.reject(new Error('lease refused'))
      setStatus('running')
      await bindings.rebind(agent, { mode: 'project' }, { source: 'command', projectId: 'p1' }, 'command')
      await expect(ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))).rejects.toThrow('lease refused')
      ctx.environments.lease = lease
      expect(events.map(event => event.type)).toEqual(['environment/bound'])
      expect(bindings.current(agent)).toBe(previousBinding)
      expect(bindings.current(agent)?.lease.active).toBe(true)
    })

    it('keeps a Host session on Host CUA when a Host computer-use provider is registered', async () => {
      const bindings = await mount({ mode: 'host' })
      ctx.provide('computerUse' as never, { hasHostProvider: () => true } as never)
      const { agent } = fakeAgent('s-cua-host')
      await created(agent)
      expect(bindings.current(agent)?.data.isolation).toBe('same-world')
      await ctx.waterfall(
        'tools/pre-execute',
        { name: 'cua', agent, callId: 'c1', args: {}, signal: new AbortController().signal } as never,
        () => Promise.resolve(undefined as never),
      )
      expect(bindings.current(agent)?.data.isolation).toBe('same-world')
    })

    it('logs the Host world when a resumed Session had a binding and its charter section is gone', async () => {
      const bindings = await mount({ mode: 'own' })
      const first = fakeAgent('s1')
      await created(first.agent)
      const previous = first.events[0]?.data as EnvironmentBoundData
      const resumed = fakeAgent('s2')
      resumed.events.push({ type: 'environment/bound', data: previous })
      bindings.decline(resumed.agent)
      expect(resumed.events[1]).toEqual({ type: 'environment/changed', data: { reason: 'charter', previous } })
      expect(loggedBinding(ctx.sessionProjections, resumed.agent.session)).toEqual({
        current: null,
        lastRemote: previous,
        failed: false,
        connection: 'ready',
      })
      bindings.decline(resumed.agent)
      expect(resumed.events).toHaveLength(2)
    })

    it('logs the Host world when a resumed Session had a binding and no default binds it', async () => {
      await mount({ mode: 'none' })
      const first = fakeAgent('s1')
      const bindings = ctx.environmentBindings
      const bound = await bindings.bind(first.agent, { mode: 'own' }, { source: 'command' })
      const resumed = fakeAgent('s2')
      resumed.events.push({ type: 'environment/bound', data: bound.data })
      await created(resumed.agent)
      expect(resumed.events[1]).toEqual({ type: 'environment/changed', data: { reason: 'command', previous: bound.data } })
    })
  })

  describe('ephemeral maintenance and failures', () => {
    it('keeps the same ephemeral environment across maintenance', async () => {
      const bindings = await mount({ mode: 'ephemeral' })
      const { agent } = fakeAgent('s1')
      await created(agent)
      const id = bindings.current(agent)!.data.environmentId
      const seen: string[] = []
      await bindings.maintain(agent, { label: 'step', run: (env) => { seen.push(`${env}:${ctx.environments.get(env)?.state}`); return Promise.resolve() } })
      expect(seen).toEqual([`${id}:running`])
      expect(bindings.current(agent)?.data.environmentId).toBe(id)
      expect(ctx.environments.get(id)?.state).toBe('running')
      expect(docker.calls.remove).toEqual([])
      expect(ctx.environments.list()).toHaveLength(1)
    })

    it('destroys the record it provisioned when the lease fails', async () => {
      const bindings = await mount({ mode: 'none' })
      ctx.environments.lease = () => Promise.reject(new Error('lease refused'))
      const { agent, events } = fakeAgent('s1')
      await expect(bindings.bind(agent, { mode: 'ephemeral' }, { source: 'command' })).rejects.toThrow('lease refused')
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed'])
      expect(events).toEqual([])
    })

    it('serializes concurrent binds and rebinds of one Agent without leaking a lease', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent } = fakeAgent('s1')
      const results = await Promise.allSettled([
        bindings.bind(agent, { mode: 'own' }, { source: 'command' }),
        bindings.bind(agent, { mode: 'own' }, { source: 'command' }),
      ])
      expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
      const [environment] = ctx.environments.list()
      expect(ctx.environments.activeLeaseCount(environment!.id)).toBe(1)
      await Promise.all([
        bindings.rebind(agent, { mode: 'project' }, { source: 'command', projectId: 'p1' }, 'command'),
        bindings.rebind(agent, undefined, { source: 'command' }, 'released'),
      ])
      expect(bindings.current(agent)).toBeUndefined()
      expect(ctx.environments.list().every(record => ctx.environments.activeLeaseCount(record.id) === 0)).toBe(true)
    })
  })

  describe('configuration and owners', () => {
    it('fails at load when the configured request is invalid', async () => {
      await expect(mount({ mode: 'own', request: { bogus: true } as never })).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })
    })

    it('keeps the Host owner apart from a project named host and hashes path-like project ids', async () => {
      const bindings = await mount({ mode: 'none' })
      const named = await bindings.bind(fakeAgent('s1').agent, { mode: 'project' }, { source: 'command', projectId: 'host' })
      expect(named.data.owner).toEqual({ kind: 'project', id: 'host' })
      await expect(bindings.bind(fakeAgent('s2').agent, { mode: 'project' }, { source: 'command', projectId: '@host' })).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })
      const hostBound = await bindings.bind(fakeAgent('s3').agent, { mode: 'host' }, { source: 'command' })
      expect(hostBound.data.owner).toEqual({ kind: 'project', id: '@host' })
    })
  })

  describe('/environment', () => {
    async function run(agent: Agent, rawInput: string): Promise<{ kind: string; text: string }> {
      const handler = commands[0]?.handler
      if (handler === undefined) throw new Error('command not registered')
      return await handler({ agent, rawInput }) as { kind: string; text: string }
    }

    it('shows, binds, rebinds, and releases', async () => {
      await mount({ mode: 'none' })
      const { agent, events } = fakeAgent('s1')
      await created(agent)
      expect((await run(agent, '')).text).toContain('No environment is bound')
      expect(await run(agent, 'release')).toEqual({ kind: 'success', text: 'No environment is bound.' })
      expect((await run(agent, 'bind own')).text).toBe('Environment bound (own).')
      expect((await run(agent, 'show')).text).toContain('provider docker')
      expect((await run(agent, 'bind host')).text).toBe('Environment bound (host).')
      expect(events.map(event => event.type)).toEqual(['environment/bound', 'environment/changed'])
      expect((await run(agent, 'release')).text).toBe('Environment released.')
      expect(loggedBinding(ctx.sessionProjections, agent.session)?.current ?? undefined).toBeUndefined()
      expect((await run(agent, 'bogus')).kind).toBe('error')
    })

    it('refuses to change a charter binding and reports provisioning failures', async () => {
      const bindings = await mount({ mode: 'none' })
      const { agent, setStatus } = fakeAgent('s1')
      await bindings.bind(agent, { mode: 'own' }, { source: 'charter', residentId: 'r' })
      expect((await run(agent, 'release')).kind).toBe('error')
      const other = fakeAgent('s2')
      await ctx.environments.suspend(bindings.current(agent)!.data.environmentId, { force: true })
      setStatus('idle')
      expect(await run(other.agent, 'bind project')).toMatchObject({ kind: 'success' })
    })

    it('queues a bind while a turn runs and reports a failed bind', async () => {
      const bindings = await mount({ mode: 'none' })
      const running = fakeAgent('s1', { status: 'running' })
      await bindings.bind(running.agent, { mode: 'host' }, { source: 'command' })
      expect((await run(running.agent, 'bind own')).text).toContain('next turn')
      expect((await run(running.agent, 'release')).text).toContain('next turn')
      const bare = fakeAgent('s2')
      Object.defineProperty(bare.agent.session.header, 'cwd', { value: undefined })
      expect((await run(bare.agent, 'bind project')).kind).toBe('error')
    })
  })

  describe('demand-paged GUI promotion', () => {
    it('promotes a host-bound Agent to an isolated GUI environment when cua executes and a provider is available', async () => {
      const bindings = await mount({ mode: 'host' })
      const { agent } = fakeAgent('s-gui-1')
      await created(agent)
      expect(bindings.current(agent)?.data.isolation).toBe('same-world')

      const decision = await ctx.waterfall('tools/pre-execute', {
        callId: 'c-gui-1',
        name: 'cua',
        args: { method: 'screenshot' },
        agent,
        signal: new AbortController().signal,
      } as never, async () => ({ kind: 'allow' as const }))

      expect(decision).toEqual({ kind: 'allow' })
      expect(bindings.current(agent)?.data.isolation).toBe('container')
      expect(bindings.current(agent)?.data.provider).toBe('docker')
    })

    it('keeps the Host binding cleanly when cua executes and no isolated provider is available', async () => {
      const bindings = await mount({ mode: 'host' })
      const { agent } = fakeAgent('s-gui-2')
      await created(agent)
      vi.spyOn(docker.provider, 'probe').mockResolvedValue({ available: false, isolation: 'container', reason: 'docker offline' })

      const decision = await ctx.waterfall('tools/pre-execute', {
        callId: 'c-gui-2',
        name: 'cua',
        args: { method: 'screenshot' },
        agent,
        signal: new AbortController().signal,
      } as never, async () => ({ kind: 'allow' as const }))

      expect(decision).toEqual({ kind: 'allow' })
      expect(bindings.current(agent)?.data.isolation).toBe('same-world')
    })
  })

  describe('remote SSH binding persistence, failure reporting, and retry', () => {
    it('rebinds a resumed SSH Session at its working folder with default mode host, including after a legacy Host overwrite', async () => {
      const bindings = await mount({ mode: 'host' })
      const sshProvider = createFakeProvider({
        kind: 'ssh',
        isolation: 'remote',
        connect: () => Promise.resolve({
          kind: 'remote-helper',
          transport: 'ssh-stdio',
          connection: createFakeHelperConnection(),
          close: () => Promise.resolve(),
        }),
      })
      ctx.environments.registerProvider(sshProvider.provider)

      const first = fakeAgent('ssh-1')
      Object.defineProperty(first.agent.session.header, 'cwd', { value: '/mnt/data2/webapp', configurable: true })
      await bindings.bindSsh(first.agent, 'gpu-1', { source: 'command', workspacePath: '/mnt/data2/webapp' })
      const sshBound = bindings.current(first.agent)!.data
      expect(sshBound).toMatchObject({
        provider: 'ssh',
        isolation: 'remote',
        workspacePath: '/mnt/data2/webapp',
      })

      // Simulate legacy log where a restart previously overwrote `current` with a same-world Host bind.
      const hostOverwrite: EnvironmentBoundData = {
        ...sshBound,
        environmentId: 'env-host' as never,
        provider: 'host',
        isolation: 'same-world',
        mode: 'host',
        source: 'default',
        owner: { kind: 'project', id: '@host' },
      }
      ctx.emit('agent/disposed', { agent: first.agent })
      await Promise.resolve()

      const resumed = fakeAgent('ssh-1')
      Object.defineProperty(resumed.agent.session.header, 'cwd', { value: '/mnt/data2/webapp', configurable: true })
      resumed.events.push({ type: 'environment/bound', data: sshBound })
      resumed.events.push({ type: 'environment/bound', data: hostOverwrite })

      await created(resumed.agent)
      await ctx.waterfall(
        'agent/pre-step',
        { agent: resumed.agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
        () => Promise.resolve({ kind: 'enter', messages: [] }),
      )

      const current = bindings.current(resumed.agent)
      expect(current?.data).toMatchObject({
        provider: 'ssh',
        isolation: 'remote',
        workspacePath: '/mnt/data2/webapp',
      })
      // No new same-world Host bind was appended on resume.
      expect(resumed.events.slice(2).some(
        e => e.type === 'environment/bound' && (e.data as EnvironmentBoundData).isolation === 'same-world',
      )).toBe(false)
    })

    it('fails with a typed localized error naming device and folder when SSH is unreachable, refuses tools, and recovers on retry', async () => {
      await mount({ mode: 'host' })
      let reachable = false
      const sshProvider = createFakeProvider({
        kind: 'ssh',
        isolation: 'remote',
        connect: () => reachable
          ? Promise.resolve({
            kind: 'remote-helper',
            transport: 'ssh-stdio',
            connection: createFakeHelperConnection(),
            close: () => Promise.resolve(),
          })
          : Promise.reject(new Error('Connection timed out')),
      })
      ctx.environments.registerProvider(sshProvider.provider)
      ctx.provide('interfaceLanguage' as never, { current: () => 'zh' } as never)

      const remotePath = '/mnt/data2/webapp'
      const { agent, events } = fakeAgent('ssh-offline')
      Object.defineProperty(agent.session.header, 'cwd', { value: remotePath, configurable: true })
      events.push({
        type: 'environment/bound',
        data: {
          environmentId: 'env-prev-ssh' as never,
          provider: 'ssh',
          isolation: 'remote',
          image: `ssh/gpu-1@sha256:${'0'.repeat(64)}`,
          os: 'linux',
          workspacePath: remotePath,
          display: 'unavailable',
          egress: { posture: 'disabled', allow: 0, deny: 0 },
          mode: 'own',
          source: 'command',
          owner: { kind: 'ssh-profile', id: 'gpu-1' },
        },
      })

      // agent/created returns immediately without throwing while connecting in the background.
      await created(agent)

      let stepErr: unknown
      try {
        await ctx.waterfall(
          'agent/pre-step',
          { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
          () => Promise.resolve({ kind: 'enter', messages: [] }),
        )
      } catch (error) {
        stepErr = error
      }
      expect(stepErr).toMatchObject({
        name: 'EnvironmentError',
        deviceLabel: 'SSH gpu-1',
        workspacePath: remotePath,
        retryable: true,
        actions: ['retry', 'choose-folder'],
      })
      const [sentence, folder, reason] = (stepErr as Error).message.split('\n')
      expect(sentence).toBe('连接不上 SSH gpu-1，暂时无法使用文件夹 webapp。请在设备恢复后继续，或选择其他文件夹。')
      expect(folder).toBe(remotePath)
      expect(reason).toContain('Connection timed out')
      expect(loggedFolded(agent.session)).toMatchObject({
        current: null,
        failed: true,
        connection: 'failed',
      })

      // Tool execution is also refused while unbound.
      await expect(ctx.waterfall(
        'tools/pre-execute',
        { callId: 'c-1', name: 'bash', args: {}, agent, signal: new AbortController().signal } as never,
        async () => ({ kind: 'allow' as const }),
      )).rejects.toMatchObject({
        deviceLabel: 'SSH gpu-1',
        workspacePath: remotePath,
      })

      // Once reachable, retrying the turn succeeds without recreating the Session.
      reachable = true
      await expect(ctx.waterfall(
        'agent/pre-step',
        { agent, messages: [], turn: 2, step: 1, signal: new AbortController().signal },
        () => Promise.resolve({ kind: 'enter', messages: [] }),
      )).resolves.toEqual({ kind: 'enter', messages: [] })
      expect(ctx.environmentBindings.current(agent)?.data).toMatchObject({
        provider: 'ssh',
        workspacePath: remotePath,
      })
      expect(loggedFolded(agent.session)).toMatchObject({
        failed: false,
        connection: 'ready',
      })
    })
  })
})
