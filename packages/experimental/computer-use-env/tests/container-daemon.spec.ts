/** Persistent in-container AT-SPI2 + X11/Wayland JSON-RPC daemon multiplexing and crash recovery. */
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { Request } from '@moonweaveai/orsus-cua/protocol'
import { ContainerDaemonClient, buildContainerDaemonScript } from '../src/container-daemon.ts'
import { AgentOperations } from '../src/operations.ts'
import { createRig, drive, ENVIRONMENT } from './support/rig.ts'

interface MockDaemonProcess {
  readonly stdin: PassThrough
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly handle: SubprocessHandle
  readonly received: Array<{ readonly id: string; readonly method: string; readonly params: Record<string, unknown> }>
  readonly crash: (code?: number) => void
  readonly emitLine: (payload: object) => void
}

type MockDaemonRequest = {
  readonly id: string
  readonly method: string
  readonly params: Record<string, unknown>
}

function createMockDaemonProcess(
  onRequest: (proc: MockDaemonProcess, req: MockDaemonRequest) => void,
): MockDaemonProcess {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const done = Promise.withResolvers<SubprocessOutcome>()
  void done.promise.catch(() => {})
  const received: MockDaemonProcess['received'] = []
  let lineBuf = ''

  const proc: MockDaemonProcess = {
    stdin,
    stdout,
    stderr,
    received,
    emitLine: (payload: object) => {
      stdout.write(`${JSON.stringify(payload)}\n`)
    },
    crash: (code = 137) => {
      done.resolve({ exitCode: code, signal: null })
      stdout.end()
    },
    handle: {
      stdin,
      stdout,
      stderr,
      control: undefined,
      collected: {},
      done: done.promise,
      terminate: () => { done.resolve({ exitCode: null, signal: 'SIGTERM' }) },
      waitForExit: async () => true,
    },
  }

  stdin.on('data', (chunk: Buffer) => {
    lineBuf += chunk.toString('utf8')
    for (;;) {
      const nl = lineBuf.indexOf('\n')
      if (nl < 0) break
      const line = lineBuf.slice(0, nl).trim()
      lineBuf = lineBuf.slice(nl + 1)
      if (line.length === 0) continue
      const parsed = JSON.parse(line) as { readonly id: string; readonly method: string; readonly params: Record<string, unknown> }
      received.push(parsed)
      onRequest(proc, parsed)
    }
  })

  // Emit startup ready banner asynchronously.
  queueMicrotask(() => {
    proc.emitLine({ jsonrpc: '2.0', event: 'ready', atspi: true, display: 'x11' })
  })

  return proc
}

describe('ContainerDaemonClient', () => {
  it('multiplexes concurrent JSON-RPC requests over a single persistent daemon and tracks metrics', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const spawned: MockDaemonProcess[] = []
    const pendingReplies: Array<() => void> = []

    const subprocess: Pick<SubprocessRuntime, 'spawn'> = {
      spawn: vi.fn(() => {
        const proc = createMockDaemonProcess((p, req) => {
          pendingReplies.push(() => {
            p.emitLine({ jsonrpc: '2.0', id: req.id, result: { method: req.method, echo: req.params } })
          })
        })
        spawned.push(proc)
        return proc.handle
      }),
    }

    const client = new ContainerDaemonClient({
      subprocess,
      cwd: '/work',
      env: { DISPLAY: ':99' },
      pythonCommand: '/usr/bin/python3',
      clock,
      requestTimeoutMs: 5000,
      maxResponseBytes: 1024 * 1024,
      stopGraceMs: 1000,
    })

    const first = client.call('apps', {})
    const second = client.call('windows', { pid: 42 })
    await vi.waitFor(() => { expect(pendingReplies).toHaveLength(2) })

    // Deliver responses out of order (second before first) to verify ID-based multiplexing.
    pendingReplies[1]?.()
    pendingReplies[0]?.()

    expect(await second).toEqual({ method: 'windows', echo: { pid: 42 } })
    expect(await first).toEqual({ method: 'apps', echo: {} })
    expect(spawned).toHaveLength(1)
    expect(client.metrics()).toMatchObject({ requests: 2, restarts: 0, alive: true })

    await client.dispose()
    expect(client.alive).toBe(false)
  })

  it('restarts automatically after a daemon crash and enforces bounded maxRestarts', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const procs: MockDaemonProcess[] = []
    let spawnIndex = 0

    const subprocess: Pick<SubprocessRuntime, 'spawn'> = {
      spawn: vi.fn(() => {
        const current = ++spawnIndex
        const proc = createMockDaemonProcess((p, req) => {
          if (current === 1 && req.method === 'boom') {
            p.crash(139)
            return
          }
          p.emitLine({ jsonrpc: '2.0', id: req.id, result: { spawn: current, ok: true } })
        })
        procs.push(proc)
        return proc.handle
      }),
    }

    const client = new ContainerDaemonClient({
      subprocess,
      cwd: '/work',
      env: { DISPLAY: ':99' },
      pythonCommand: '/usr/bin/python3',
      clock,
      requestTimeoutMs: 5000,
      maxResponseBytes: 1024 * 1024,
      stopGraceMs: 1000,
      maxRestarts: 1,
    })

    expect(await client.call('ping', {})).toEqual({ spawn: 1, ok: true })
    await expect(client.call('boom', {})).rejects.toThrow(/exited unexpectedly/u)

    // Next request automatically spawns a fresh daemon (restart #1).
    expect(await client.call('ping', {})).toEqual({ spawn: 2, ok: true })
    expect(client.metrics().restarts).toBe(1)

    // A second crash exceeds maxRestarts: 1 and fails loudly.
    procs[1]?.crash(137)
    await expect(client.call('ping', {})).rejects.toThrow(/exceeded 1 automatic restarts/u)
    await client.dispose()
  })

  it('routes AgentOperations apps, windows, and tree calls through the persistent daemon with zero per-call spawns', async () => {
    const rig = createRig({ persistentDaemon: true })
    let daemonSpawns = 0
    const daemonMethods: string[] = []
    const ops = new AgentOperations(rig.config, rig.clock)

    rig.hooks.onWorld = (world) => {
      const baseSpawn = world.world.subprocess.spawn.bind(world.world.subprocess)
      world.world.subprocess.spawn = (spec) => {
        if (spec.argv[0] === '/usr/bin/python3' && spec.argv[1] === '-u' && spec.argv[2] === '-c') {
          daemonSpawns += 1
          const proc = createMockDaemonProcess((p, req) => {
            daemonMethods.push(req.method)
            if (req.method === 'apps') {
              p.emitLine({ jsonrpc: '2.0', id: req.id, result: { apps: [{ pid: 42, name: 'Writer' }] } })
            } else if (req.method === 'windows') {
              p.emitLine({
                jsonrpc: '2.0',
                id: req.id,
                result: {
                  windows: [{ windowId: 100, pid: 42, title: 'Doc', bounds: { x: 0, y: 0, width: 800, height: 600 } }],
                  activeWindowId: 100,
                  cached: daemonMethods.filter(m => m === 'windows').length > 1,
                },
              })
            } else if (req.method === 'tree') {
              p.emitLine({
                jsonrpc: '2.0',
                id: req.id,
                result: {
                  status: 'tree',
                  elements: [
                    { index: 0, depth: 0, reference: ':1.1:/app', role: 'application', name: 'Writer', text: null, states: [], actions: [], bounds: [0, 0, 800, 600] },
                    { index: 1, depth: 1, reference: ':1.1:/btn', role: 'push button', name: 'Save', text: null, states: ['enabled', 'showing'], actions: ['click'], bounds: [10, 20, 60, 24] },
                  ],
                  truncated: false,
                  diff: { stateHash: 'abc123', previousHash: 'abc123', added: 2, removed: 0, changed: 0, stateChanged: false },
                },
              })
            }
          })
          return proc.handle
        }
        return baseSpawn(spec)
      }
    }

    const never = new AbortController().signal
    const app = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop, signal) =>
      ops.dispatch(desktop, Request.parse({ method: 'getApp', params: { selector: 'Writer' } }), {}, signal))) as { appHandle: string }
    const state = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop, signal) =>
      ops.dispatch(desktop, Request.parse({ method: 'getState', params: { appHandle: app.appHandle } }), {}, signal))) as { tree: string }

    expect(state.tree).toContain('[1] push button "Save"')
    expect(daemonSpawns).toBe(1)
    expect(daemonMethods).toEqual(['apps', 'windows', 'tree'])
    expect(buildContainerDaemonScript('wayland')).not.toContain('getactivewindow')
    await rig.pool.dispose()
  })
})
