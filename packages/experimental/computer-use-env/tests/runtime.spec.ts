/** Provider registration, the `cua` tool, Agent placement, and screenshot handling over fake services. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import { brandString } from '@moonweaveai/orsus-brand'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import * as ComputerEnvironment from '../src/index.ts'
import { Config, createComputerEnvironmentPlugin } from '../src/index.ts'
import { parseRequest } from '../src/session.ts'
import { pngHeader, fakeWorld, type FakeWorld } from './support/fake-world.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const sid = (value: string): SessionId => brandString<SessionId>(value)
const env = (value: string): EnvironmentId => brandString<EnvironmentId>(value)

interface Place { environmentId: EnvironmentId; isolation: 'container' | 'same-world' }

describe('computer-use-env plugin', () => {
  let ctx: Context
  let tool: ToolDefinition | undefined
  let sections: string[]
  let guidance: ((context: { agent?: Agent }) => string)[]
  let worlds: FakeWorld[]
  let places: Map<Agent, Place>
  let requested: { width: number; height: number }[]
  let withImages = true
  let gui: 'unavailable' | 'running' | 'broken' = 'unavailable'
  let guiCalls: EnvironmentId[] = []
  let touches = 0
  let live: Agent[] = []
  let routed = true
  let modalities = ['text', 'image']
  let sizes = true
  const clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))

  function agentOf(id: string, place: Place | null = { environmentId: env('env-a'), isolation: 'container' }): Agent {
    const agent = fakeOf<Agent>({
      id: sid(id), ctx: new Context(),
      session: { requestHeader: () => routed ? { config: { provider: 'p', model: 'm' } } : undefined },
      options: { provider: 'q', model: 'n' },
    })
    live.push(agent)
    if (place !== null) places.set(agent, place)
    return agent
  }

  const longRunning = (): (string | undefined)[] => (worlds[0]?.started ?? []).map(entry => entry.argv[0]).filter(program => ['dbus-daemon', 'Xvfb', 'startxfce4', 'x11vnc'].includes(program ?? ''))

  function execute(agent: Agent | undefined, args: unknown): Promise<unknown> {
    if (tool === undefined) throw new Error('tool not registered')
    return Promise.resolve(tool.execute(args, fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal })))
  }

  async function mount(config: Partial<Config> = {}, bare = false): Promise<void> {
    const inputLeases = new InputLeaseController(clock)
    const supervisedBrowsers = new SupervisedBrowserRegistry()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (value: SessionId) => live.find(candidate => candidate.id === value) }))
    ctx.provide('environments', fakeOf<Context['environments']>({
      ensureGui: (id: EnvironmentId, signal?: AbortSignal) => {
        guiCalls.push(id)
        if (signal?.aborted === true) return Promise.reject(new Error('aborted'))
        return gui === 'unavailable'
          ? Promise.reject(Object.assign(new Error('no on-demand services'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' }))
          : gui === 'broken' ? Promise.reject(Object.assign(new Error('display exited'), { code: 'ENVIRONMENT_GUI_FAILED' }))
            : Promise.resolve({ running: true, services: ['display', 'vnc', 'browser'] })
      },
      guiStatus: () => ({ running: gui === 'running', services: [] }),
      touchGui: () => { touches += 1; return true },
      acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
        inputLeases.acquireInputLease(id, op),
      beginExclusiveInput: (
        id: EnvironmentId,
        owner: string,
        opts?: { drainTimeoutMs?: number; signal?: AbortSignal },
      ) => inputLeases.beginExclusiveInput(id, owner, opts),
      endExclusiveInput: (
        id: EnvironmentId,
        token: Parameters<InputLeaseController['endExclusiveInput']>[1],
      ) => inputLeases.endExclusiveInput(id, token),
      isInputBlocked: (id: EnvironmentId) => inputLeases.isInputBlocked(id),
      activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
      registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
      getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
      listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (agent: Agent) => {
        const place = places.get(agent)
        return place === undefined ? undefined : fakeOf<EnvironmentBinding>({ data: { ...place, workspacePath: '/work' } })
      },
    }))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { tool = definition; return () => { tool = undefined } },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 1,
      section: (section: { text: (context: { agent?: Agent }) => string }) => {
        sections.push(section.text({}))
        guidance.push(section.text)
        return () => {}
      },
    }))
    if (withImages) {
      ctx.provide('attachments', fakeOf<Context['attachments']>({
        saveImages: () => Promise.resolve([fakeOf<ImageAttachmentRef>(
          sizes ? { width: 800, height: 600, originalDimensions: { width: 800, height: 600 } } : { width: 800, height: 600 },
        )]),
        readImageRequest: (_ref: unknown, target: { maxWidth?: number }) => {
          requested.push({ width: target.maxWidth ?? 0, height: 0 })
          return Promise.resolve({ mediaType: 'image/png', data: pngHeader(400, 300), width: 400, height: 300 })
        },
      }))
      ctx.provide('llm', fakeOf<Context['llm']>({
        resolveModelInfo: () => Promise.resolve({ inputModalities: modalities }),
        imageRequestTarget: () => ({ maxWidth: 400 }),
      }))
    }
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createComputerEnvironmentPlugin(bare ? {} : {
      clock,
      worlds: () => {
        const world = fakeWorld('/work')
        world.respond = (argv) => {
          if (argv[0] === 'import') return { stdout: pngHeader(800, 600) }
          if (argv[0] === '/usr/bin/python3' && argv[3] === 'apps') return { stdout: JSON.stringify({ apps: [{ pid: 4, name: 'Files' }] }) }
          if (argv[0] === '/usr/bin/python3' && argv[3] === 'tree') {
            return { stdout: JSON.stringify({ status: 'tree', truncated: false, elements: [{
              index: 0, depth: 0, reference: ':1.4:/app', role: 'application', name: 'Files', text: null, states: [], actions: [], bounds: null,
            }] }) }
          }
          if (argv[0] === 'xdotool' && argv[1] === 'getwindowgeometry') return { stdout: 'X=0\nY=0\nWIDTH=800\nHEIGHT=600\n' }
          return {}
        }
        worlds.push(world)
        return Promise.resolve(world.world)
      },
    }), Config({ pollIntervalMs: 1, startTimeoutMs: 2000, idleStopMs: 600_000, ...config }))
  }

  beforeEach(() => {
    ctx = new Context()
    tool = undefined
    sections = []
    guidance = []
    worlds = []
    places = new Map()
    live = []
    requested = []
    withImages = true
    gui = 'unavailable'
    guiCalls = []
    touches = 0
    routed = true
    modalities = ['text', 'image']
    sizes = true
  })
  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('registers the provider, the cua tool, and prompt guidance', async () => {
    await mount()
    expect(ctx.computerUse.providerName).toBe('orsus-computer-use-env')
    expect(tool?.name).toBe('cua')
    expect(tool?.description).toContain('inside the Agent')
    expect(tool?.parameters.type).toBe('object')
    for (const forbidden of ['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not']) {
      expect(forbidden in (tool?.parameters ?? {})).toBe(false)
    }
    expect(sections[0]).toContain('runs inside your bound environment')
    expect(ComputerEnvironment.name).toBe('experimental-computer-use-env')
    expect(worlds).toHaveLength(0)
  })

  it('shows its guidance only to an Agent bound to an isolated desktop', async () => {
    await mount()
    expect(guidance[0]?.({ agent: agentOf('isolated') })).toContain('runs inside your bound environment')
    expect(guidance[0]?.({ agent: agentOf('host-bound', { environmentId: env('host'), isolation: 'same-world' }) })).toBe('')
  })

  it('adds PTC initialization to the guidance in a persistent REPL', async () => {
    ctx.provide('ptcRuntime', fakeOf<Context['ptcRuntime']>({ programFormat: 'repl' }))
    await mount()
    expect(sections[0]).toContain('connectCua(() => tools.cua')
  })

  it('refuses a second provider and invalid configuration before registering', async () => {
    await mount()
    expect(() => ctx.computerUse.register(ComputerUseProviderName('another'))).toThrow('already registered')
    const bare = new Context()
    expect(() => { createComputerEnvironmentPlugin({ clock }).apply(bare, Config({ runtimeDir: 'relative' })) }).toThrow('runtimeDir')
    expect(() => { ComputerEnvironment.apply(bare, Config({ displayName: 'x' })) }).toThrow('displayName')
  })

  it('starts the desktop on the first call and serves the Agent', async () => {
    await mount()
    const agent = agentOf('alice')
    expect(worlds).toHaveLength(0)
    expect(await execute(agent, { method: 'listApps', params: {} })).toEqual([{ pid: 4, name: 'Files' }])
    expect(worlds).toHaveLength(1)
    expect(worlds[0]?.commands()[0]).toBe('mkdir -p /tmp/orsus-desktop/home')
  })

  it('observes applications with the env-gui system interpreter using the default config', async () => {
    await mount()
    const agent = agentOf('alice')
    expect(await execute(agent, { method: 'listApps', params: {} })).toEqual([{ pid: 4, name: 'Files' }])
    const { appHandle } = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    expect(await execute(agent, { method: 'getState', params: { appHandle } })).toMatchObject({ tree: '[0] application "Files"' })
  })

  it('attaches to the environment display when its image serves one and keeps it awake', async () => {
    gui = 'running'
    await mount()
    const alice = agentOf('alice')
    expect(await execute(alice, { method: 'listApps', params: {} })).toEqual([{ pid: 4, name: 'Files' }])
    expect(guiCalls).toEqual([env('env-a')])
    expect(longRunning()).toEqual(['dbus-daemon', 'startxfce4'])
    expect(touches).toBe(2)
    await execute(alice, { method: 'listApps', params: {} })
    expect(worlds).toHaveLength(1)
  })

  it('starts its own display when the image declares no on-demand services', async () => {
    await mount()
    await execute(agentOf('alice'), { method: 'listApps', params: {} })
    expect(longRunning()).toEqual(['dbus-daemon', 'Xvfb', 'startxfce4', 'x11vnc'])
  })

  it('reports an environment display that failed to start instead of starting a second one', async () => {
    gui = 'broken'
    await mount()
    await expect(execute(agentOf('alice'), { method: 'listApps', params: {} })).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
    expect(worlds).toHaveLength(0)
  })

  it('refuses Agents without an environment and Agents bound to the Host when no Host provider is registered', async () => {
    await mount()
    await expect(execute(agentOf('loose', null), { method: 'listApps', params: {} })).rejects.toMatchObject({ code: 'COMPUTER_ENV_NOT_BOUND' })
    await expect(execute(agentOf('host', { environmentId: env('host'), isolation: 'same-world' }), { method: 'listApps', params: {} }))
      .rejects.toMatchObject({
        code: 'COMPUTER_ENV_UNSUPPORTED',
        message: expect.stringContaining('build:native') as string,
      })
    await expect(execute(undefined, { method: 'listApps', params: {} })).rejects.toThrow('agent-owned')
    expect(worlds).toHaveLength(0)
  })

  it('coexists with a Host CUA provider and delegates same-world Agent calls through ctx.computerUse.resolveFor', async () => {
    await mount()
    expect(ctx.computerUse.hasIsolatedProvider()).toBe(true)
    expect(ctx.computerUse.hasHostProvider()).toBe(false)

    const hostCalls: Array<{ args: Record<string, unknown>; agentId: string | undefined }> = []
    const disposeHost = ctx.computerUse.register(ComputerUseProviderName('orsus-cua'), {
      scope: 'host',
      execute: async (args, execution) => {
        const exec = execution as { agent?: Agent }
        hostCalls.push({ args, agentId: exec.agent?.id })
        return [{ pid: 99, name: 'Finder' }]
      },
    })
    try {
      expect(ctx.computerUse.hasHostProvider()).toBe(true)
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(true)

      const hostAgent = agentOf('host-routed', { environmentId: env('host'), isolation: 'same-world' })
      const hostResult = await execute(hostAgent, { method: 'listApps', params: {} })
      expect(hostResult).toEqual([{ pid: 99, name: 'Finder' }])
      expect(hostCalls).toEqual([{ args: { method: 'listApps', params: {} }, agentId: hostAgent.id }])
      expect(worlds).toHaveLength(0)

      // Container-bound Agent still routes to computer-use-env.
      const containerAgent = agentOf('container-routed', { environmentId: env('env-a'), isolation: 'container' })
      expect(await execute(containerAgent, { method: 'listApps', params: {} })).toEqual([{ pid: 4, name: 'Files' }])
      expect(worlds).toHaveLength(1)
    } finally {
      await disposeHost()
    }
  })

  it('defaults to the system clock and the leased world opener', async () => {
    await mount({}, true)
    await expect(execute(agentOf('loose', null), { method: 'listApps', params: {} })).rejects.toMatchObject({ code: 'COMPUTER_ENV_NOT_BOUND' })
  })

  it('rejects malformed requests', async () => {
    await mount()
    await expect(execute(agentOf('alice'), { method: 'nope', params: {} })).rejects.toThrow()
    expect(() => parseRequest({ method: 'getApp', params: {} })).toThrow()
  })

  it('forgets accessibility snapshots when the Agent changes environment', async () => {
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    expect(app.appHandle).toBe('app:1:4')
    ctx.emit('environment/changed', sid('nobody'), { reason: 'command', previous: undefined as never })
    await execute(agent, { method: 'listWindows', params: { appHandle: app.appHandle } })
    const prior = await execute(agent, { method: 'getState', params: { appHandle: app.appHandle } }) as { snapshotId: string }
    ctx.emit('environment/changed', agent.id, { reason: 'command', previous: undefined as never })
    await expect(execute(agent, { method: 'click', params: { appHandle: app.appHandle, snapshotId: prior.snapshotId, elementIndex: 0 } })).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
  })

  it('refuses the input after a failed call in the same reply and accepts input in the next reply', async () => {
    await mount()
    const agent = agentOf('alice')
    ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'attempt' as never, revision: 1, turn: 1, step: 1 } })
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    await expect(execute(agent, { method: 'click', params: { appHandle: app.appHandle, snapshotId: 'gone', elementIndex: 0 } })).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
    await expect(execute(agent, { method: 'typeText', params: { appHandle: app.appHandle, text: 'blind' } })).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
    expect(worlds[0]?.commands().some(command => command.includes('blind'))).toBe(false)
    ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'attempt' as never, revision: 1, turn: 1, step: 2 } })
    await execute(agent, { method: 'typeText', params: { appHandle: app.appHandle, text: 'seen' } })
    expect(worlds[0]?.commands().some(command => command.includes('seen'))).toBe(true)
  })

  it('maps a click on a resized whole-display screenshot to display pixels and draws the viewer cursor there', async () => {
    await mount()
    const activity: { x?: number; y?: number; method: string }[] = []
    ctx.on('cua/activity' as never, ((payload: { x?: number; y?: number; method: string }) => { activity.push(payload) }) as never)
    const agent = agentOf('alice')
    const shot = await execute(agent, { method: 'screenshot', params: {} }) as Record<string, unknown>
    expect(shot).toMatchObject({ pixelWidth: 400, pixelHeight: 300, coordinateSpace: 'screenshot-pixels' })
    expect(shot).not.toHaveProperty('windowId')
    await execute(agent, { method: 'click', params: { x: 100, y: 50 } })
    expect(worlds[0]?.commands()).toContain('xdotool mousemove 200 100 click --repeat 1 --delay 80 1')
    expect(activity.at(-1)).toMatchObject({ method: 'click', x: 200, y: 100 })
  })

  it('names a handle from an earlier desktop run before asking for a fresh window screenshot', async () => {
    await mount()
    const agent = agentOf('alice')
    await expect(execute(agent, { method: 'click', params: { appHandle: 'app:9:4', windowId: 5, x: 1, y: 1 } })).rejects.toMatchObject({ code: 'STALE_APP' })
  })

  it('returns screenshots resized for the model with an attachment', async () => {
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    const shot = await execute(agent, { method: 'screenshot', params: { appHandle: app.appHandle, windowId: 5 } }) as Record<string, unknown>
    expect(shot).toMatchObject({ pixelWidth: 400, pixelHeight: 300, coordinateSpace: 'screenshot-pixels', mimeType: 'image/png', windowId: 5 })
    expect(requested).toEqual([{ width: 400, height: 0 }])
    const blocks = tool?.output.render?.({ method: 'screenshot' }, shot as never)
    expect(blocks?.map(block => block.type)).toEqual(['text', 'image'])
    expect(JSON.stringify(blocks?.[0])).not.toContain('"data"')
    expect(tool?.output.render?.({ method: 'listApps' }, [] as never)).toEqual([{ type: 'text', text: '[]' }])
  })

  it('rejects a screenshot whose pixels disagree with the decoded image', async () => {
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    const world = worlds[0]
    if (world === undefined) throw new Error('no world')
    const previous = world.respond
    world.respond = argv => argv[0] === 'import' ? { stdout: pngHeader(10, 10) } : previous(argv)
    await expect(execute(agent, { method: 'screenshot', params: { appHandle: app.appHandle, windowId: 5 } })).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' })
  })

  it('falls back to the Agent options for the route and accepts an image without original dimensions', async () => {
    routed = false
    sizes = false
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    expect(await execute(agent, { method: 'screenshot', params: { appHandle: app.appHandle, windowId: 5 } })).toMatchObject({ pixelWidth: 400 })
  })

  it('refuses a model that does not declare image input', async () => {
    modalities = ['text']
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    await expect(execute(agent, { method: 'screenshot', params: { appHandle: app.appHandle, windowId: 5 } })).rejects.toThrow('declare image input')
  })

  it('refuses screenshots without an image-capable route', async () => {
    withImages = false
    await mount()
    const agent = agentOf('alice')
    const app = await execute(agent, { method: 'getApp', params: { selector: 'Files' } }) as { appHandle: string }
    await expect(execute(agent, { method: 'screenshot', params: { appHandle: app.appHandle, windowId: 5 } })).rejects.toMatchObject({ code: 'SCREENSHOT_UNAVAILABLE' })
  })

  it('reports a desktop that does not stop cleanly through the logger', async () => {
    await mount()
    const warn = vi.spyOn(ctx.logger, 'warn')
    await execute(agentOf('alice'), { method: 'listApps', params: {} })
    const world = worlds[0]
    if (world === undefined) throw new Error('no world')
    world.world.close = () => Promise.reject(new Error('lease release failed'))
    await ctx.fiber.dispose()
    expect(warn).toHaveBeenCalledWith('An environment desktop did not stop cleanly.', expect.anything())
  })

  it('stops the desktop and releases the world when the plugin is disposed', async () => {
    await mount()
    await execute(agentOf('alice'), { method: 'listApps', params: {} })
    await ctx.fiber.dispose()
    expect(worlds[0]?.closed).toBe(1)
    expect(worlds[0]?.started.filter(entry => entry.argv[0] === 'Xvfb').every(entry => entry.terminated)).toBe(true)
    expect(ctx.computerUse).toBeUndefined()
  })
})
