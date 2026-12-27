/** Bundled search shutdown observes synthetic child exit without touching user profiles or starting Python. */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startDesktopSearxng } from '../src/searxng-service.ts'

const fixture = vi.hoisted(() => ({ spawn: vi.fn<() => FakeChild>(), probes: [] as boolean[] }))

class FakeChild extends EventEmitter {
  pid: number | undefined = 123
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  kill = vi.fn((_signal: NodeJS.Signals) => { this.killed = true; return true })
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code; this.signalCode = signal
    this.emit('exit', code, signal); this.emit('close', code, signal)
  }
}

vi.mock('node:child_process', () => ({ spawn: fixture.spawn }))
vi.mock('node:fs', () => ({ existsSync: (path: string) => !path.endsWith('profiles') }))
vi.mock('node:fs/promises', () => ({
  mkdir: async () => {}, writeFile: async () => {},
  readdir: () => { throw new Error('Unexpected profile inventory') },
  readFile: () => { throw new Error('Unexpected profile read') },
}))
vi.mock('node:net', () => ({ createConnection: () => {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn(() => {
    void Promise.resolve().then(() => { socket.emit('close') })
  }) })
  const available = fixture.probes.shift() ?? false
  void Promise.resolve().then(() => { socket.emit(available ? 'connect' : 'error') })
  return socket
} }))
vi.mock('node:timers/promises', () => ({ setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
  new Promise<unknown>((resolve, reject) => {
    const signal = options?.signal
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(value) }, ms)
    const abort = () => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort)
      reject(new DOMException('Fixture delay cancelled', 'AbortError'))
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  }) }))

let child: FakeChild
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('ORSUS_DESKTOP_SEARXNG', '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  fixture.probes = [false, true]
  child = new FakeChild(); fixture.spawn.mockReset().mockReturnValue(child)
})
afterEach(() => {
  child.exit(0)
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs()
})

const start = () => startDesktopSearxng({ home: '/synthetic/home', dataDirectory: '/synthetic/data', primaryRuntime: '/synthetic/runtime' })

it('keeps concurrent stop requests pending until the owned child actually exits', async () => {
  const service = await start()
  const first = service.stop()
  let secondSettled = false
  const second = service.stop().then(() => { secondSettled = true })
  await vi.advanceTimersByTimeAsync(0)
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  expect(secondSettled).toBe(false)
  child.exit(0)
  await Promise.all([first, second])
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for child exit after escalating to SIGKILL', async () => {
  const service = await start()
  let settled = false
  const stopping = service.stop().then(() => { settled = true })
  await vi.advanceTimersByTimeAsync(2000)
  expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL'])
  expect(settled).toBe(false)
  child.exit(null, 'SIGKILL')
  await stopping
  expect(vi.getTimerCount()).toBe(0)
})

it('settles the readiness poll when the child exits before startup completes', async () => {
  fixture.probes = [false, false]
  fixture.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => { child.exit(1) })
    return child
  })
  await expect(start()).rejects.toThrow('exited before it accepted connections')
  expect(vi.getTimerCount()).toBe(0)
})

it('reports an unobserved forced exit instead of waiting indefinitely or claiming completion', async () => {
  const service = await start()
  const stopping = expect(service.stop()).rejects.toThrow('did not exit after SIGKILL')
  await vi.advanceTimersByTimeAsync(4000)
  await stopping
  expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL'])
  expect(vi.getTimerCount()).toBe(0)
})

it('reports a failed spawn and drains its readiness probe without sending process signals', async () => {
  const failure = new Error('Synthetic Python launch failed')
  child.pid = undefined
  fixture.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => { child.emit('error', failure) })
    return child
  })
  await expect(start()).rejects.toBe(failure)
  expect(child.kill).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('announces the origin before the instance accepts connections', async () => {
  fixture.probes = [true]
  const onOrigin = vi.fn()
  await startDesktopSearxng({
    home: '/synthetic/home', dataDirectory: '/synthetic/data', primaryRuntime: '/synthetic/runtime', onOrigin,
  })
  expect(onOrigin).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:8080')
})
