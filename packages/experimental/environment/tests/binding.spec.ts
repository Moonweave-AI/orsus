import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Session, SessionId } from '@moonweaveai/dsh-session'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import {
  Config,
  createEnvironmentPlugin,
  EnvironmentBindings,
  EnvironmentBindingConfig,
  formatEnvironment,
  isEnvironmentBindingMode,
  loggedBinding,
  type EnvironmentBoundData,
  type EnvironmentChangedData,
} from '../src/index.ts'
import { createFakeHelperConnection, createFakeProvider, type FakeProviderHarness } from './support.ts'

const IMAGE = `cantilune/env-gui@sha256:${'b'.repeat(64)}`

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

describe('environment binding', () => {
  let ctx: Context
  let clock: FakeClock
  const agents = new Map<string, Agent>()
  const commands: { handler: (input: { agent: Agent; rawInput: string }) => unknown }[] = []
  const emitted: string[] = []
  let docker: FakeProviderHarness
  let bindingFiber: Awaited<ReturnType<Context['plugin']>>

  async function mount(mode: Parameters<typeof EnvironmentBindingConfig>[0] = {}): Promise<EnvironmentBindings> {
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
    docker = createFakeProvider({
      kind: 'docker',
      connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: createFakeHelperConnection(), close: () => Promise.resolve() }),
    })
    ctx.environments.registerProvider(docker.provider)
    ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as Context['agents'])
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getContextOrder: () => 126, context: () => () => {} }))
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
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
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
    expect(data).toMatchObject({ mode: 'host', source: 'default', provider: 'host', isolation: 'same-world', workspacePath: '/work/project-a', display: 'unavailable', owner: { kind: 'project', id: 'host' } })
    expect(emitted).toEqual(['bound:host'])
    expect(loggedBinding(agent.session)).toEqual(data)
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
    ['own', { kind: 'session', id: 's1' }],
    ['ephemeral', { kind: 'session', id: 's1' }],
    ['project', { kind: 'project', id: '/work/project-a' }],
  ] as const)('binds %s mode to an isolated environment owned by %j', async (mode, owner) => {
    await mount({ mode })
    const { agent, events } = fakeAgent('s1')
    await created(agent)
    expect(events[0]?.data).toMatchObject({ mode, provider: 'docker', isolation: 'container', os: 'linux', workspacePath: '/workspace', display: 'available', owner, egress: { posture: 'balanced', allow: 0, deny: 0 } })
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
    expect(loggedBinding(agent.session)).toMatchObject({ mode: 'own' })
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
      expect(loggedBinding(agent.session)).toBeUndefined()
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
})
