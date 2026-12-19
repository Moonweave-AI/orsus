/** Lazy start, idle stop, restart, and teardown of the environment display stack. */
import { describe, expect, it } from 'vitest'
import { ComputerEnvironmentError } from '../src/errors.ts'
import { planStack } from '../src/desktop.ts'
import { Config, resolveConfig } from '../src/config.ts'
import { createRig, drive, ENVIRONMENT, fakeOwnedDisplay } from './support/rig.ts'

const never = new AbortController().signal
const names = (rig: ReturnType<typeof createRig>, index = 0): string[] => rig.worlds[index]?.started.map(entry => entry.argv[0] ?? '') ?? []
const isVncProbe = (argv: readonly string[]): boolean => argv[1] === '-c' && argv[2]?.includes('invalid RFB greeting') === true

describe('DesktopPool', () => {
  it('starts nothing until the first operation, then starts the stack in order', async () => {
    const rig = createRig()
    expect(rig.worlds).toHaveLength(0)

    const generations: number[] = []
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop) => { generations.push(desktop.generation); return Promise.resolve() }))

    expect(generations).toEqual([1])
    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'Xvfb', 'xdotool', 'startxfce4', 'x11vnc', 'xdotool', '/usr/bin/python3'])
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

  it('waits for idle teardown before reopening the same environment', async () => {
    const rig = createRig()
    const teardown = Promise.withResolvers<undefined>()
    const closing = Promise.withResolvers<undefined>()
    rig.hooks.onWorld = (world) => {
      if (rig.worlds.length !== 0) return
      world.world.close = async () => { closing.resolve(undefined); await teardown.promise; world.closed += 1 }
    }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await rig.clock.advance(rig.config.idleStopMs)
    await closing.promise
    const next = rig.pool.use(ENVIRONMENT, '/work', never, desktop => Promise.resolve(desktop.generation))
    await rig.clock.advance(rig.config.pollIntervalMs)
    expect(rig.worlds).toHaveLength(1)
    teardown.resolve(undefined)
    expect(await drive(rig, next)).toBe(2)
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('refuses to replace an idle stack when a process may still be running', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.stubborn.add('Xvfb') }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    await rig.clock.advance(rig.config.idleStopMs + rig.config.stopGraceMs)
    await expect(drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_STOP' })
    expect(rig.worlds).toHaveLength(1)
    await rig.pool.dispose()
  })

  it('does not stop the stack while an operation is still running', async () => {
    const rig = createRig()
    const release = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const running = rig.pool.use(ENVIRONMENT, '/work', never, () => { entered.resolve(undefined); return release.promise })
    await drive(rig, entered.promise)
    await rig.clock.advance(5000)
    expect(rig.worlds[0]?.closed).toBe(0)
    release.resolve(undefined)
    await running
    await rig.pool.dispose()
  })

  it('probes until the display answers', async () => {
    const rig = createRig()
    let probes = 0
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: argv[1] === 'getdisplaygeometry' && ++probes < 3 ? 1 : 0 }) }
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve()))
    expect(probes).toBe(3)
    await rig.pool.dispose()
  })

  it('keeps probing when the probe command itself cannot run', async () => {
    const rig = createRig()
    let probes = 0
    rig.hooks.onWorld = (world) => { world.respond = argv => argv[1] === 'getdisplaygeometry' && ++probes < 2 ? Promise.reject(new Error('helper hiccup')) : {} }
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
    expect(failure).toMatchObject({ code: 'COMPUTER_ENV_START', cause: { command: 'Xvfb', stderr: 'Server is already active' } })
    expect((failure as Error).message).not.toContain('Server is already active')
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
    expect(failure).toMatchObject({ code: 'COMPUTER_ENV_START', cause: { command: 'Xvfb', stderr: '' } })
    await rig.pool.dispose()
  })

  it('waits for the window manager and the VNC greeting before dispatching the first operation', async () => {
    const rig = createRig()
    let windowProbes = 0
    let vncProbes = 0
    rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[1] === 'get_desktop') return { exitCode: ++windowProbes === 1 ? 1 : 0 }
        if (isVncProbe(argv)) return { exitCode: ++vncProbes === 1 ? 1 : 0 }
        return {}
      }
    }
    const firstOperation = await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve({ windowProbes, vncProbes })))
    expect(firstOperation).toEqual({ windowProbes: 2, vncProbes: 2 })
    await rig.pool.dispose()
  })

  it.each(['startxfce4', 'x11vnc'])('rejects the first operation when %s exits during its readiness probe', async (program) => {
    const rig = createRig()
    let dispatched = false
    rig.hooks.onWorld = (world) => {
      world.respond = (argv) => {
        if (argv[1] === 'get_desktop' || isVncProbe(argv)) world.started.find(entry => entry.argv[0] === program)?.exit(1, 'startup failure')
        return {}
      }
    }
    await expect(drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => { dispatched = true; return Promise.resolve() })))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_START', cause: { command: program, stderr: 'startup failure' } })
    expect(dispatched).toBe(false)
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('rejects startup when a live VNC process never sends a greeting', async () => {
    const rig = createRig()
    rig.hooks.onWorld = (world) => { world.respond = argv => ({ exitCode: isVncProbe(argv) ? 1 : 0 }) }
    await expect(drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_START', message: expect.stringContaining('VNC server') as string })
    expect(rig.worlds[0]?.closed).toBe(1)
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

describe('DesktopPool with the environment display', () => {
  const useOnce = (rig: ReturnType<typeof createRig>): Promise<void> => rig.pool.use(ENVIRONMENT, '/work', never, () => Promise.resolve())

  it('attaches to a display the environment already runs and starts no second X server or VNC server', async () => {
    const display = fakeOwnedDisplay()
    display.servers = 1
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))

    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'xdotool', 'startxfce4', 'xdotool'])
    expect(display.servers).toBe(1)
    await rig.pool.dispose()
  })

  it('starts no second desktop session when the environment runs its own on the display', async () => {
    const display = fakeOwnedDisplay(['display', 'dbus', 'desktop', 'vnc', 'browser'])
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))

    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'xdotool', 'xdotool'])
    expect(names(rig)).not.toContain('startxfce4')
    await rig.pool.dispose()
  })

  it('keeps application handles valid across an idle stop while the environment session keeps running', async () => {
    const display = fakeOwnedDisplay(['display', 'dbus', 'desktop', 'vnc', 'browser'])
    const rig = createRig({}, display)
    const generationOf = (): Promise<number> => rig.pool.use(ENVIRONMENT, '/work', never, desktop => Promise.resolve(desktop.generation))
    const first = await drive(rig, generationOf())
    await rig.clock.advance(1100)
    await drive(rig, Promise.resolve())
    expect(rig.worlds[0]?.closed).toBe(1)

    expect(await drive(rig, generationOf())).toBe(first)
    expect(rig.worlds).toHaveLength(2)

    display.stop()
    expect(await drive(rig, generationOf())).not.toBe(first)
    await rig.pool.dispose()
  })

  it('starts the environment display itself before the desktop when the desktop is used first', async () => {
    const display = fakeOwnedDisplay()
    const rig = createRig({}, display)
    expect(display.servers).toBe(0)
    await drive(rig, useOnce(rig))

    expect(display.servers).toBe(1)
    expect(names(rig)).not.toContain('Xvfb')
    await display.ensure(ENVIRONMENT, never)
    expect(display.servers).toBe(1)
    await rig.pool.dispose()
  })

  it('serves the GUI user and the desktop with one display in either order', async () => {
    for (const desktopFirst of [true, false]) {
      const display = fakeOwnedDisplay()
      const rig = createRig({}, display)
      if (!desktopFirst) await display.ensure(ENVIRONMENT, never)
      await drive(rig, useOnce(rig))
      if (desktopFirst) await display.ensure(ENVIRONMENT, never)
      expect(display.servers).toBe(1)
      expect(rig.worlds.flatMap(world => world.started).filter(entry => entry.argv[0] === 'Xvfb')).toEqual([])
      await rig.pool.dispose()
    }
  })

  it('keeps starting x11vnc when the environment display has no VNC service', async () => {
    const rig = createRig({}, fakeOwnedDisplay(['display']))
    await drive(rig, useOnce(rig))
    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'xdotool', 'startxfce4', 'x11vnc', 'xdotool', '/usr/bin/python3'])
    await rig.pool.dispose()
  })

  it('starts its own display stack when the image declares no on-demand services', async () => {
    const display = fakeOwnedDisplay([])
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))
    expect(names(rig)).toEqual(['mkdir', 'dbus-daemon', 'Xvfb', 'xdotool', 'startxfce4', 'x11vnc', 'xdotool', '/usr/bin/python3'])
    expect(display.calls).toEqual({ ensure: 1, touch: 0 })
    await rig.pool.dispose()
  })

  it('never asks the environment for an X display when the configured display is Wayland', async () => {
    const display = fakeOwnedDisplay()
    const rig = createRig({ display: 'wayland', displayName: 'wayland-1' }, display)
    await drive(rig, useOnce(rig))
    expect(display.calls.ensure).toBe(0)
    await rig.pool.dispose()
  })

  it('fails the operation and starts nothing when the environment display cannot start', async () => {
    const display = fakeOwnedDisplay()
    display.ensure = () => Promise.reject(new Error('display exited before it settled'))
    const rig = createRig({}, display)
    await expect(drive(rig, useOnce(rig))).rejects.toThrow('display exited before it settled')
    expect(rig.worlds).toHaveLength(0)
    await rig.pool.dispose()
  })

  it('keeps the environment display awake around every operation', async () => {
    const display = fakeOwnedDisplay()
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))
    expect(display.calls.touch).toBe(2)
    await rig.pool.dispose()
  })

  it('replaces the stack when the environment stops its display, starting the display again', async () => {
    const display = fakeOwnedDisplay()
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))
    display.stop()

    let generation = 0
    await drive(rig, rig.pool.use(ENVIRONMENT, '/work', never, (desktop) => { generation = desktop.generation; return Promise.resolve() }))
    expect(generation).toBe(2)
    expect(display.servers).toBe(1)
    expect(display.calls.ensure).toBe(2)
    await rig.pool.dispose()
  })

  it('leaves the environment display running when the desktop stops', async () => {
    const display = fakeOwnedDisplay()
    const rig = createRig({}, display)
    await drive(rig, useOnce(rig))
    await drive(rig, rig.pool.dispose())
    expect(rig.worlds[0]?.closed).toBe(1)
    expect(display.servers).toBe(1)
  })

  it('releases a dead stack before the replacement starts', async () => {
    const rig = createRig()
    let closedWhenReopened: number | undefined
    await drive(rig, useOnce(rig))
    rig.worlds[0]?.started.find(entry => entry.argv[0] === 'Xvfb')?.exit(1)
    rig.hooks.onWorld = () => { closedWhenReopened = rig.worlds[0]?.closed }
    await drive(rig, useOnce(rig))
    expect(closedWhenReopened).toBe(1)
    await rig.pool.dispose()
  })

  it('defers idle stop while an approval hold is active and re-arms once released', async () => {
    const rig = createRig()
    await drive(rig, useOnce(rig))
    const releaseA = rig.pool.hold(ENVIRONMENT, 'pending-approval')
    const releaseB = rig.pool.hold(ENVIRONMENT, 'takeover')
    expect(rig.pool.holdCount(ENVIRONMENT)).toBe(2)

    await rig.clock.advance(rig.config.idleStopMs + 600_000)
    expect(rig.worlds[0]?.closed).toBe(0)

    releaseA()
    releaseA()
    expect(rig.pool.holdCount(ENVIRONMENT)).toBe(1)
    await rig.clock.advance(rig.config.idleStopMs + 100)
    expect(rig.worlds[0]?.closed).toBe(0)

    releaseB()
    expect(rig.pool.holdCount(ENVIRONMENT)).toBe(0)
    await rig.clock.advance(rig.config.idleStopMs)
    await drive(rig, Promise.resolve())
    expect(rig.worlds[0]?.closed).toBe(1)
    await rig.pool.dispose()
  })

  it('still stops a held stack unconditionally on pool dispose', async () => {
    const rig = createRig()
    await drive(rig, useOnce(rig))
    const release = rig.pool.hold(ENVIRONMENT, 'pending-approval')
    await rig.pool.dispose()
    expect(rig.worlds[0]?.closed).toBe(1)
    release()
  })
})

describe('planStack with a shared display', () => {
  const config = resolveConfig(Config({}))

  it('omits Xvfb and, when the environment serves VNC, x11vnc', () => {
    const own = planStack(config)
    expect([...own.first, ...own.second].map(entry => entry.argv[0])).toEqual(['dbus-daemon', 'Xvfb', 'startxfce4', 'x11vnc'])
    const withVnc = planStack(config, { vnc: true, desktop: false })
    expect([...withVnc.first, ...withVnc.second].map(entry => entry.argv[0])).toEqual(['dbus-daemon', 'startxfce4'])
    const withoutVnc = planStack(config, { vnc: false, desktop: false })
    expect([...withoutVnc.first, ...withoutVnc.second].map(entry => entry.argv[0])).toEqual(['dbus-daemon', 'startxfce4', 'x11vnc'])
    const withDesktop = planStack(config, { vnc: true, desktop: true })
    expect([...withDesktop.first, ...withDesktop.second].map(entry => entry.argv[0])).toEqual(['dbus-daemon'])
  })
})
