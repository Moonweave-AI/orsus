/** Lazy start, idle stop, restart, and teardown of the environment display stack. */
import { describe, expect, it } from 'vitest'
import { ComputerEnvironmentError } from '../src/errors.ts'
import { createRig, drive, ENVIRONMENT } from './support/rig.ts'

const never = new AbortController().signal
const names = (rig: ReturnType<typeof createRig>, index = 0): string[] => rig.worlds[index]?.started.map(entry => entry.argv[0] ?? '') ?? []

describe('DesktopPool', () => {
  it('starts nothing until the first operation, then starts the stack in order', async () => {
    const rig = createRig()
    expect(rig.worlds).toHaveLength(0)

    const generations: number[] = []
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop) => { generations.push(desktop.generation); return Promise.resolve() }))

    expect(generations).toEqual([1])
    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'Xvfb', 'xdotool', 'startxfce4', 'x11vnc'])
    expect(rig.worlds[0]?.started[3]?.env).toMatchObject({ DISPLAY: ':99' })
    await rig.pool.dispose()
  })

  it('reuses the running stack for later operations and runs them in order', async () => {
    const rig = createRig()
    const order: string[] = []
    const gate = Promise.withResolvers<undefined>()
    const first = rig.pool.use(ENVIRONMENT, '/work', never, async () => { order.push('first:start'); await gate.promise; order.push('first:end') })
    const second = rig.pool.use(ENVIRONMENT, '/work', never, () => { order.push('second'); return Promise.resolve() })
    await rig.clock.advance(50)
    gate.resolve(undefined)
    await drive(rig, Promise.all([first, second]))

    expect(order).toEqual(['first:start', 'first:end', 'second'])
    expect(rig.worlds).toHaveLength(1)
    await rig.pool.dispose()
  })

  it('stops the stack after the idle time and starts a new generation on the next operation', async () => {
    const rig = createRig()
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await rig.clock.advance(800)
    expect(rig.worlds[0]?.closed).toBe(0)

    await rig.clock.advance(250)
    await drive(rig, Promise.resolve())
    const long = rig.worlds[0]?.started.filter(entry => ['dbus-daemon', 'Xvfb', 'startxfce4', 'x11vnc'].includes(entry.argv[0] ?? '')) ?? []
    expect(long.map(entry => entry.terminated)).toEqual([true, true, true, true])
    expect(rig.worlds[0]?.closed).toBe(1)

    let generation = 0
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop) => { generation = desktop.generation; return Promise.resolve() }))
    expect(generation).toBe(2)
    expect(rig.worlds).toHaveLength(2)
    await rig.pool.dispose()
  })

  it('restarts the idle countdown on each operation', async () => {
    const rig = createRig()
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await rig.clock.advance(800)
    await rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())
    await rig.clock.advance(800)
    expect(rig.worlds[0]?.closed).toBe(0)
    await rig.clock.advance(300)
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('does not stop the stack while an operation is still running', async () => {
    const rig = createRig()
    const release = Promise.withResolvers<undefined>()
    const running = rig.pool.use(ENVIRONMENT, '/work', never, () => release.promise)
    await drive(rig, Promise.resolve())
    await rig.clock.advance(5000)
    expect(rig.worlds[0]?.closed).toBe(0)
    release.resolve(undefined)
    await running
    await rig.pool.dispose()
  })

  it('probes until the display answers', async () => {
    const rig = createRig()
    let probes = 0
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: argv[0] === 'xdotool' && ++probes < 3 ? 1 : 0 }) }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    expect(probes).toBe(3)
    await rig.pool.dispose()
  })

  it('keeps probing when the probe command itself cannot run', async () => {
    const rig = createRig()
    let probes = 0
    rig.hooks.onWorld = (world) => { world.respond = argv => argv[0] === 'xdotool' && ++probes < 2 ? Promise.reject(new Error('helper hiccup')) : {} }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    expect(probes).toBe(2)
    await rig.pool.dispose()
  })

  it('fails the start when the display never answers and releases the world', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: argv[0] === 'xdotool' ? 1 : 0, stderr: 'cannot open display' }) }
    const failure = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'COMPUTER_ENV_START' })
    expect((failure as Error).message).toContain('no answer within 1000 ms')
    expect(rig.worlds[0]?.closed).toBe(1)
    expect(rig.worlds[0]?.started.filter(entry => entry.argv[0] === 'Xvfb').every(entry => entry.terminated)).toBe(true)
    await rig.pool.dispose()
  })

  it('fails the start when a process exits early and reports its diagnostic', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = (argv) => { if (argv[0] === 'xdotool') world.started.find(entry => entry.argv[0] === 'Xvfb')?.exit(1, 'Server is already active'); return { exitCode: argv[0] === 'xdotool' ? 1 : 0 } } }
    const failure = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ComputerEnvironmentError)
    expect((failure as Error).message).toContain('Xvfb exited early: Server is already active')
    await rig.pool.dispose()
  })

  it('abandons a process that ignores termination after the grace time', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.stubborn.add('Xvfb') }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await rig.clock.advance(1000)
    expect(rig.worlds[0]?.closed).toBe(0)
    await rig.clock.advance(200)
    await drive(rig, Promise.resolve())
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('stops waiting for the display when the operation is cancelled', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: argv[0] === 'xdotool' ? 1 : 0 }) }
    const abort = new AbortController()
    const pending = rig.pool.use(ENVIRONMENT, '/work', abort.signal, () => Promise.resolve()).catch((error: unknown) => error)
    await rig.clock.advance(50)
    abort.abort(new Error('user cancelled'))
    expect(await pending).toMatchObject({ message: 'user cancelled' })
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('names a process that exits early without output', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = (argv) => { if (argv[0] === 'xdotool') world.started.find(entry => entry.argv[0] === 'Xvfb')?.exit(1); return { exitCode: argv[0] === 'xdotool' ? 1 : 0 } } }
    const failure = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())).catch((error: unknown) => error)
    expect((failure as Error).message).toMatch(/Xvfb exited early$/u)
    await rig.pool.dispose()
  })

  it('replaces a stack whose process died', async () => {
    const rig = createRig()
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    rig.worlds[0]?.started.find(entry => entry.argv[0] === 'Xvfb')?.exit(1)
    await drive(rig, Promise.resolve())

    let generation = 0
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop) => { generation = desktop.generation; return Promise.resolve() }))
    expect(generation).toBe(2)
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('rejects an operation whose signal is already aborted without starting anything', () => {
    const rig = createRig()
    const abort = new AbortController()
    abort.abort(new Error('stopped'))
    expect(() => rig.pool.use(ENVIRONMENT, '/work', abort.signal, () => Promise.resolve())).toThrow('stopped')
    expect(rig.worlds).toHaveLength(0)
  })

  it('stops every stack on dispose and refuses later operations', async () => {
    const rig = createRig()
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await drive(rig, rig.pool.dispose())
    expect(rig.worlds[0]?.closed).toBe(1)
    await expect(rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())).rejects.toMatchObject({ code: 'COMPUTER_ENV_CLOSED' })
  })

  it('cancels a start in progress on dispose', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: argv[0] === 'xdotool' ? 1 : 0 }) }
    const pending = rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()).catch((error: unknown) => error)
    await rig.clock.advance(150)
    await rig.pool.dispose()
    expect(await pending).toBeDefined()
    expect(rig.worlds[0]?.closed).toBe(1)
  })

  it('reports a background stop that fails', async () => {
    const rig = createRig()
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    const world = rig.worlds[0]
    if (world === undefined) throw new Error('no world')
    world.world.close = () => Promise.reject(new Error('lease release failed'))
    await rig.clock.advance(1000)
    await drive(rig, Promise.resolve())
    expect(rig.warnings).toEqual(['An environment desktop did not stop cleanly.'])
    await rig.pool.dispose()
  })

  it('runs commands against the display and checks exit codes', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = argv => argv[0] === 'fail' ? { exitCode: 3, stderr: 'boom' } : { stdout: 'ok' } }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, async (desktop, signal) => {
      expect((await desktop.exec(['echo'], signal)).stdout.toString()).toBe('ok')
      expect((await desktop.exec(['fail'], signal)).exitCode).toBe(3)
      await expect(desktop.execChecked(['fail'], signal)).rejects.toThrow('fail failed with exit code 3: boom')
    }))
    await rig.pool.dispose()
  })
})
