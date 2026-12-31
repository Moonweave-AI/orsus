/**
 * On-demand services of an environment (the display, VNC, and Chromium of `env-gui`): they start on first use through the
 * environment's own process service and stop after `guiIdleStopMinutes` that no one holds or uses them.
 * @module @moonweaveai/orsus-experimental-environment/gui
 */

import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { withClearServerNames } from './browser-server-names.ts'
import { abortErrorOf } from './capacity.ts'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentLease, EnvironmentProcessLauncherResolver } from './host-types.ts'
import type { EnvironmentId, ImageRef } from './ids.ts'
import { waitUnlessAborted } from './single-flight-open.ts'
import type {
  EnvironmentGuiStatus,
  EnvironmentGuiStopReason,
  EnvironmentLazyService,
  EnvironmentLeaseHolder,
  EnvironmentLifecycleDetail,
  EnvironmentProcessExit,
  EnvironmentProcessHandle,
  EnvironmentRecord,
} from './types.ts'

/** Collaborators of {@link GuiController}; the service supplies them so the controller owns only GUI state. */
export interface GuiControllerDeps {
  /** Clock owning the idle and settle timers. */
  readonly clock: Clock
  /** Reads the current record; throws `ENVIRONMENT_NOT_FOUND` for an unknown id. */
  readonly record: (id: EnvironmentId) => EnvironmentRecord
  /** Lists the lazy services an image declares, in start order. */
  readonly lazyServices: (image: ImageRef) => readonly EnvironmentLazyService[]
  /** Resolvers registered with the service, newest first so a later registration overrides the built-in one. */
  readonly launchers: () => readonly EnvironmentProcessLauncherResolver[]
  /** Acquires the lease that keeps the environment running while its services run. */
  readonly lease: (id: EnvironmentId, holder: EnvironmentLeaseHolder, signal?: AbortSignal) => Promise<EnvironmentLease>
  /** Emits one lifecycle event for the environment. */
  readonly emit: (id: EnvironmentId, detail: EnvironmentLifecycleDetail) => void
  /** Registers an operation the service awaits before it finishes disposing. */
  readonly track: (operation: Promise<unknown>) => void
  /** Logs a contained failure. */
  readonly warn: (message: string, error: unknown) => void
  /** Times a service is started before its early exit counts; absent starts it once. */
  readonly startAttempts?: number | undefined
}

/**
 * Services the screen works without: the browser (a person can close its last window, and a profile left behind by an
 * earlier computer refuses to start), the web viewer, and the optional desktop-web helper. Their exit leaves the screen up.
 */
const SPARE_SERVICES: ReadonlySet<string> = new Set(['browser', 'novnc', 'desktop-web'])

/** What a known service needs before it starts. Any other service starts after everything the image lists before it. */
const NEEDS: Readonly<Record<string, readonly string[]>> = {
  display: [], dbus: [], desktop: ['display', 'dbus'], vnc: ['display'], novnc: ['vnc'], browser: ['display', 'dbus'],
}

const GUI_PROXY_ENV: readonly string[] = [
  'HTTP_PROXY=http://127.0.0.1:3128',
  'HTTPS_PROXY=http://127.0.0.1:3128',
  'NO_PROXY=localhost,127.0.0.1',
]

function withGuiProxyEnv(argv: readonly string[]): readonly string[] {
  if (argv[0] !== 'env') return argv
  const missing = GUI_PROXY_ENV.filter((entry) => {
    const prefix = entry.slice(0, entry.indexOf('=') + 1)
    return !argv.some(arg => arg.startsWith(prefix))
  })
  return missing.length === 0 ? argv : ['env', ...missing, ...argv.slice(1)]
}

interface LaunchedService {
  readonly name: string
  readonly handle: EnvironmentProcessHandle
}

interface GuiEntry {
  phase: 'starting' | 'running' | 'stopping'
  /** Aborted by `stop` and `dispose`; cancels a start in flight. */
  readonly abort: AbortController
  ready: Promise<EnvironmentGuiStatus>
  stopped: Promise<void> | undefined
  lease: EnvironmentLease | undefined
  launched: LaunchedService[]
  idleTimer: TimerHandle | undefined
  idleMinutes: number
  startedAt: number | undefined
  idleStopAt: number | undefined
}

const STOPPED: EnvironmentGuiStatus = Object.freeze({ running: false, services: Object.freeze([]) })

/**
 * Tracks the on-demand services of every environment. One entry per environment moves through
 * `starting`, `running`, and `stopping`; a second `ensure` while starting shares the first start.
 */
export class GuiController {
  private readonly entries = new Map<EnvironmentId, GuiEntry>()
  /** Number of open views and sessions per environment that need the services to keep running. */
  private readonly holds = new Map<EnvironmentId, number>()
  private disposed = false

  /** @param deps - service-supplied collaborators. */
  constructor(private readonly deps: GuiControllerDeps) {}

  /**
   * Start the services on first use, or report them when running, and restart the idle timer.
   * @param id - environment id.
   * @param signal - stops this caller waiting; a start in flight continues for other callers.
   * @returns the running services.
   * @throws EnvironmentError `ENVIRONMENT_GUI_UNAVAILABLE`, `ENVIRONMENT_GUI_FAILED`, or `ENVIRONMENT_CLOSED`.
   */
  async ensure(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentGuiStatus> {
    this.assertOpen()
    if (signal?.aborted) throw abortErrorOf(signal)
    const existing = this.entries.get(id)
    if (existing?.phase === 'running') {
      this.armIdle(id, existing)
      return statusOf(existing)
    }
    if (existing?.phase === 'starting') return await waitUnlessAborted(existing.ready, signal)
    if (existing !== undefined) {
      // A stop in flight finishes first; the entry is gone when it resolves.
      await waitUnlessAborted(existing.stopped as Promise<void>, signal)
      return await this.ensure(id, signal)
    }
    const record = this.deps.record(id)
    const services = this.deps.lazyServices(record.image)
    if (services.length === 0) {
      throw new EnvironmentError(
        `Environment '${id}' image declares no on-demand services.`,
        'ENVIRONMENT_GUI_UNAVAILABLE',
        { environmentId: id },
      )
    }
    const entry: GuiEntry = {
      phase: 'starting',
      abort: new AbortController(),
      ready: Promise.resolve(STOPPED),
      stopped: undefined,
      lease: undefined,
      launched: [],
      idleTimer: undefined,
      idleMinutes: record.guiIdleStopMinutes,
      startedAt: undefined,
      idleStopAt: undefined,
    }
    entry.ready = this.start(id, entry, services)
    this.entries.set(id, entry)
    // The start owns its cleanup; this handler runs before any stop continuation, so the map still holds this entry.
    entry.ready.catch(() => { this.entries.delete(id) })
    this.deps.track(entry.ready.catch(() => undefined))
    return await waitUnlessAborted(entry.ready, signal)
  }

  /**
   * Restart the idle timer.
   * @param id - environment id.
   * @returns `true` when the services were running.
   */
  touch(id: EnvironmentId): boolean {
    const entry = this.entries.get(id)
    if (entry?.phase !== 'running') return false
    this.armIdle(id, entry)
    return true
  }

  /**
   * Keep the services from stopping for lack of activity, also those of a later start.
   * @param id - environment id.
   * @returns releases the hold and restarts the idle timer; later calls do nothing.
   */
  hold(id: EnvironmentId): () => void {
    this.holds.set(id, (this.holds.get(id) ?? 0) + 1)
    this.touch(id)
    let held = true
    return () => {
      if (!held) return
      held = false
      const left = (this.holds.get(id) as number) - 1
      if (left > 0) { this.holds.set(id, left); return }
      this.holds.delete(id)
      this.touch(id)
    }
  }

  /**
   * Read the current state.
   * @param id - environment id.
   * @returns the state; `running: false` while stopped or starting.
   */
  status(id: EnvironmentId): EnvironmentGuiStatus {
    const entry = this.entries.get(id)
    return entry?.phase === 'running' ? statusOf(entry) : STOPPED
  }

  /**
   * Stop the services and release their lease. Idempotent.
   * @param id - environment id.
   * @param reason - why the services stop, reported in the lifecycle event.
   * @returns resolution once every process has exited and the lease is released.
   */
  stop(id: EnvironmentId, reason: EnvironmentGuiStopReason): Promise<void> {
    const entry = this.entries.get(id)
    if (entry === undefined) return Promise.resolve()
    entry.stopped ??= this.tearDown(id, entry, reason)
    return entry.stopped
  }

  /**
   * Stop every environment's services and refuse further starts.
   * @returns resolution once all services have exited and every timer is cleared.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    await Promise.allSettled([...this.entries.keys()].map(id => this.stop(id, 'shutdown')))
  }

  private async start(
    id: EnvironmentId,
    entry: GuiEntry,
    services: readonly EnvironmentLazyService[],
  ): Promise<EnvironmentGuiStatus> {
    const failing = new AbortController()
    const signal = AbortSignal.any([entry.abort.signal, failing.signal])
    try {
      entry.lease = await this.deps.lease(id, { id: `gui:${id}`, kind: 'system', priority: 'work' }, signal)
      const launcher = this.launcherFor(entry.lease)
      if (launcher === undefined) {
        throw new EnvironmentError(
          `No process launcher serves the connection of environment '${id}'.`,
          'ENVIRONMENT_GUI_UNAVAILABLE',
          { environmentId: id },
        )
      }
      const started = new Map<string, Promise<void>>()
      for (const [index, service] of services.entries()) {
        const needs = NEEDS[service.name] ?? services.slice(0, index).map(earlier => earlier.name)
        const before = needs.map(name => started.get(name)).filter(each => each !== undefined)
        started.set(service.name, Promise.all(before).then(async () => {
          if (signal.aborted) throw abortErrorOf(signal)
          await this.launch(id, entry, launcher, service, signal)
        }))
      }
      // One failure ends the start; the others must have left before their processes are released.
      const failures: unknown[] = []
      await Promise.all([...started.values()].map(service => service.catch((error: unknown) => {
        failures.push(error)
        failing.abort()
      })))
      if (failures.length > 0) throw failures[0]
      const order = services.map(service => service.name)
      entry.launched.sort((left, right) => order.indexOf(left.name) - order.indexOf(right.name))
      // A stop that aborted after the last settle must not be overwritten by `running`.
      if (entry.abort.signal.aborted) throw abortErrorOf(entry.abort.signal)
    } catch (error: unknown) {
      await this.release(entry)
      throw error
    }
    entry.phase = 'running'
    entry.startedAt = this.deps.clock.now().getTime()
    for (const { name, handle } of entry.launched) this.watchExit(id, entry, name, handle)
    this.armIdle(id, entry)
    this.deps.emit(id, { kind: 'gui-started', services: entry.launched.map(service => service.name) })
    return statusOf(entry)
  }

  /** Starts one service; an early exit is retried, since an earlier service may not yet accept connections. */
  private async launch(
    id: EnvironmentId,
    entry: GuiEntry,
    launcher: NonNullable<ReturnType<EnvironmentProcessLauncherResolver>>,
    service: EnvironmentLazyService,
    signal: AbortSignal,
  ): Promise<void> {
    const attempts = this.deps.startAttempts ?? 1
    const argv = withClearServerNames(withGuiProxyEnv(service.argv))
    for (let attempt = 1; ; attempt += 1) {
      const handle = launcher.spawn({ name: service.name, argv })
      const launched = { name: service.name, handle }
      entry.launched.push(launched)
      try {
        await this.settle(id, service, handle, signal)
        return
      } catch (error: unknown) {
        if (signal.aborted) throw error
        // A process that ran and left may start on the next try; a launcher that refused it will refuse again.
        if (attempt < attempts && await handle.done.then(() => true, (_refused: unknown) => false)) {
          entry.launched.splice(entry.launched.indexOf(launched), 1)
          continue
        }
        if (!SPARE_SERVICES.has(service.name)) throw error
        entry.launched.splice(entry.launched.indexOf(launched), 1)
        this.deps.warn(`The screen of environment '${id}' starts without '${service.name}'.`, error)
        return
      }
    }
  }

  private launcherFor(lease: EnvironmentLease): ReturnType<EnvironmentProcessLauncherResolver> {
    for (const resolver of this.deps.launchers()) {
      const launcher = resolver(lease.connection)
      if (launcher !== undefined) return launcher
    }
    return undefined
  }

  /** Waits `settleMs` for the process to stay alive; an earlier exit or abort fails the start. */
  private settle(
    id: EnvironmentId,
    service: EnvironmentLazyService,
    handle: EnvironmentProcessHandle,
    signal: AbortSignal,
  ): Promise<void> {
    const settled = Promise.withResolvers<void>()
    const timer = this.deps.clock.setTimeout(() => { settled.resolve() }, service.settleMs)
    const onAbort = (): void => { settled.reject(abortErrorOf(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    const failed = (exit: EnvironmentProcessExit | undefined): void => {
      settled.reject(new EnvironmentError(
        `On-demand service '${service.name}' of environment '${id}' exited before it settled`
          + (exit === undefined ? '.' : ` (exit code ${String(exit.exitCode)}, signal ${String(exit.signal)}).`),
        'ENVIRONMENT_GUI_FAILED',
        { environmentId: id },
      ))
    }
    handle.done.then(failed, () => { failed(undefined) })
    return settled.promise.finally(() => {
      this.deps.clock.clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    })
  }

  private watchExit(id: EnvironmentId, entry: GuiEntry, name: string, handle: EnvironmentProcessHandle): void {
    const onExit = (): void => {
      if (entry.phase !== 'running') return
      if (SPARE_SERVICES.has(name)) {
        entry.launched = entry.launched.filter(service => service.handle !== handle)
        this.deps.warn(`On-demand service '${name}' of environment '${id}' exited; the screen stays up.`, undefined)
        return
      }
      this.deps.warn(`On-demand service '${name}' of environment '${id}' exited; stopping the others.`, undefined)
      this.deps.track(this.stop(id, 'service-exited'))
    }
    handle.done.then(onExit, onExit)
  }

  private armIdle(id: EnvironmentId, entry: GuiEntry): void {
    if (entry.idleTimer !== undefined) this.deps.clock.clearTimeout(entry.idleTimer)
    if (this.holds.has(id)) {
      entry.idleTimer = undefined
      entry.idleStopAt = undefined
      return
    }
    const delayMs = entry.idleMinutes * 60_000
    entry.idleStopAt = this.deps.clock.now().getTime() + delayMs
    entry.idleTimer = this.deps.clock.setTimeout(() => {
      entry.idleTimer = undefined
      this.deps.track(this.stop(id, 'idle'))
    }, delayMs)
  }

  private async tearDown(id: EnvironmentId, entry: GuiEntry, reason: EnvironmentGuiStopReason): Promise<void> {
    const wasRunning = entry.phase === 'running'
    entry.phase = 'stopping'
    entry.abort.abort()
    if (entry.idleTimer !== undefined) {
      this.deps.clock.clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    // A start in flight cleans up after itself when the abort reaches it.
    await entry.ready.catch(() => undefined)
    await this.release(entry)
    this.entries.delete(id)
    if (wasRunning) this.deps.emit(id, { kind: 'gui-stopped', reason })
  }

  /** Ends every launched process in reverse start order, then releases the lease. */
  private async release(entry: GuiEntry): Promise<void> {
    const launched = entry.launched.splice(0).reverse()
    for (const { name, handle } of launched) {
      handle.terminate()
      try {
        await handle.waitForExit()
      } catch (error: unknown) {
        this.deps.warn(`Could not confirm that on-demand service '${name}' exited.`, error)
      }
    }
    const lease = entry.lease
    entry.lease = undefined
    await lease?.release()
  }

  private assertOpen(): void {
    if (this.disposed) throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
  }
}

function statusOf(entry: GuiEntry): EnvironmentGuiStatus {
  return {
    running: true,
    services: entry.launched.map(service => service.name),
    startedAt: entry.startedAt,
    idleStopAt: entry.idleStopAt,
  }
}
