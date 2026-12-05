/** The display stack of one environment and the pool that starts it on first use and stops it when idle. @module */

import type { SubprocessHandle } from '@moonweaveai/dsh-subprocess'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { BrowserWorld, WorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env'
import { sleep } from '@moonweaveai/dsh-experimental-browser-use-env/src/chromium.ts'
import { runChecked, runCommand, type CommandLimits, type CommandOutput } from './commands.ts'
import type { ResolvedConfig } from './config.ts'
import { ComputerEnvironmentError } from './errors.ts'

/**
 * The display the environment itself serves on demand (the `display` and `vnc` services of its image). When the
 * environment has one, it is the only X server on the display name; the desktop attaches to it instead of starting another.
 */
export interface OwnedDisplay {
  /**
   * Start the environment's on-demand services, or report them when running.
   * @param environmentId - environment to start them in.
   * @param signal - cancels waiting.
   * @returns the names of the running services, or `undefined` when the image declares none.
   */
  ensure(environmentId: EnvironmentId, signal: AbortSignal): Promise<readonly string[] | undefined>
  /**
   * Whether the environment's services are running now.
   * @param environmentId - environment to read.
   * @returns `true` while every service runs.
   */
  running(environmentId: EnvironmentId): boolean
  /**
   * Restart the environment's idle timer for its services.
   * @param environmentId - environment to keep alive.
   */
  touch(environmentId: EnvironmentId): void
}

/** What the environment's display already provides to the desktop. */
export interface SharedDisplay {
  /** Environment owning the display. */
  readonly environmentId: EnvironmentId
  /** The environment's service registry, read to know whether the display is still running. */
  readonly owner: OwnedDisplay
  /** Whether the environment also serves VNC on the display, so the desktop must not start another server. */
  readonly vnc: boolean
}

/** A long-running process of the display stack. */
export interface StackProcess {
  /** Program and arguments. */
  readonly argv: readonly string[]
}

/** Display stack of one configuration: processes in start order and the probe that shows the display accepts commands. */
export interface StackPlan {
  /** Started first, together. */
  readonly first: readonly StackProcess[]
  /** Exits 0 once the display accepts clients. */
  readonly probe: readonly string[]
  /** Started after the probe succeeds, together. */
  readonly second: readonly StackProcess[]
}

/**
 * Environment variables every desktop process and command receives.
 * @param config - resolved settings.
 * @returns the variables naming the display, the session bus, a writable home, and accessibility switches.
 */
export function desktopEnv(config: ResolvedConfig): Record<string, string> {
  // The session and its applications write their settings, cache, and ICE authority under HOME; a read-only root file
  // system leaves the runtime directory as the writable place, so every home location points there.
  const home = `${config.runtimeDir}/home`
  const common = {
    HOME: home,
    XDG_CONFIG_HOME: `${home}/.config`,
    XDG_CACHE_HOME: `${home}/.cache`,
    XDG_DATA_HOME: `${home}/.local/share`,
    XDG_RUNTIME_DIR: config.runtimeDir,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${config.runtimeDir}/bus`,
    GNOME_ACCESSIBILITY: '1', NO_AT_BRIDGE: '0', QT_ACCESSIBILITY: '1',
  }
  return config.display === 'x11'
    ? { ...common, DISPLAY: config.displayName }
    : { ...common, WAYLAND_DISPLAY: config.displayName, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1' }
}

/**
 * Choose the processes and probe of the configured display stack.
 * @param config - resolved settings.
 * @param shared - the display the environment already serves; absent when the desktop owns its display.
 * @returns the plan; `x11` runs Xvfb with the desktop session and x11vnc, `wayland` a headless compositor with wayvnc.
 *   With a shared display, the plan omits Xvfb, and omits x11vnc when the environment serves VNC.
 */
export function planStack(config: ResolvedConfig, shared?: Pick<SharedDisplay, 'vnc'>): StackPlan {
  const bus: StackProcess = { argv: [config.dbusCommand, '--session', `--address=unix:path=${config.runtimeDir}/bus`, '--nofork'] }
  if (config.display === 'x11') {
    const vnc: StackProcess = { argv: [config.vncCommand, '-display', config.displayName, '-forever', '-shared', '-nopw', '-localhost', '-rfbport', String(config.vncPort)] }
    return {
      first: shared === undefined
        ? [bus, { argv: [config.xvfbCommand, config.displayName, '-screen', '0', `${config.width}x${config.height}x24`, '-nolisten', 'tcp'] }]
        : [bus],
      probe: [config.xdotoolCommand, 'getdisplaygeometry'],
      second: shared?.vnc === true ? [{ argv: [config.sessionCommand] }] : [{ argv: [config.sessionCommand] }, vnc],
    }
  }
  return {
    first: [bus, { argv: [config.compositorCommand] }, { argv: [config.ydotooldCommand] }],
    probe: [config.grimCommand, '-'],
    second: [{ argv: [config.waylandVncCommand, '127.0.0.1', String(config.vncPort)] }],
  }
}

function commandLimits(config: ResolvedConfig): CommandLimits {
  return { timeoutMs: config.commandTimeoutMs, maxOutputBytes: config.maxOutputBytes, graceMs: config.stopGraceMs }
}

/** The running display stack of one environment. */
export class EnvironmentDesktop {
  private stopping: Promise<void> | undefined
  private exited = false

  private constructor(
    private readonly world: BrowserWorld,
    private readonly config: ResolvedConfig,
    private readonly clock: Clock,
    private readonly handles: readonly SubprocessHandle[],
    /** Increases with every start of the display stack in this pool; handles of an earlier generation are stale. */
    readonly generation: number,
    private readonly shared: SharedDisplay | undefined,
  ) {
    const mark = (): void => { this.exited = true }
    for (const handle of handles) void handle.done.then(mark, mark)
  }

  /** Whether every process of the display stack is still running, and the environment's display too when the stack uses it. */
  get alive(): boolean {
    return !this.exited && (this.shared === undefined || this.shared.owner.running(this.shared.environmentId))
  }

  /** Restarts the idle timer of the environment's display when this stack uses it, so it outlives the operations on it. */
  touchDisplay(): void {
    this.shared?.owner.touch(this.shared.environmentId)
  }

  /**
   * Start the display stack and wait until the display accepts commands.
   * @param world - execution world of the environment; closed again when startup fails.
   * @param config - resolved settings.
   * @param clock - clock owning the readiness timers.
   * @param generation - generation number of this start.
   * @param signal - cancels startup.
   * @param shared - the display the environment already serves; absent when this stack starts its own.
   * @returns the ready display stack; the caller stops it exactly once.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_START` when a process exits early or the display never answers.
   */
  static async start(
    world: BrowserWorld, config: ResolvedConfig, clock: Clock, generation: number, signal: AbortSignal,
    shared?: SharedDisplay,
  ): Promise<EnvironmentDesktop> {
    const plan = planStack(config, shared)
    const env = desktopEnv(config)
    const handles: SubprocessHandle[] = []
    const running: { handle: SubprocessHandle; name: string; detail: string; exited: boolean }[] = []
    const launchAll = (processes: readonly StackProcess[]): void => {
      for (const process of processes) {
        const handle = world.subprocess.spawn({
          argv: [...process.argv], cwd: world.workspace, env, graceMs: config.stopGraceMs,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        })
        handles.push(handle)
        const record = { handle, name: process.argv[0] as string, detail: '', exited: false }
        running.push(record)
        handle.stderr?.on('data', (chunk: Buffer) => { record.detail = (record.detail + chunk.toString('utf8')).slice(-200) })
        handle.stdout?.resume()
        const mark = (): void => { record.exited = true }
        void handle.done.then(mark, mark)
      }
    }
    const early = (): string | undefined => {
      const dead = running.find(record => record.exited)
      if (dead === undefined) return undefined
      const detail = dead.detail.trim()
      return `${dead.name} exited early${detail === '' ? '' : `: ${detail}`}`
    }
    try {
      await runChecked(world.subprocess, world.workspace, ['mkdir', '-p', `${config.runtimeDir}/home`], {}, commandLimits(config), clock, signal)
      launchAll(plan.first)
      await EnvironmentDesktop.awaitProbe(world, plan.probe, env, config, clock, signal, early)
      launchAll(plan.second)
      return new EnvironmentDesktop(world, config, clock, handles, generation, shared)
    } catch (error) {
      for (const handle of handles) handle.terminate()
      // Cleanup failures must not hide why the start failed.
      await Promise.allSettled(handles.map(handle => handle.waitForExit()))
      await Promise.allSettled([world.close()])
      throw error
    }
  }

  private static async awaitProbe(
    world: BrowserWorld, probe: readonly string[], env: Readonly<Record<string, string>>, config: ResolvedConfig,
    clock: Clock, signal: AbortSignal, early: () => string | undefined,
  ): Promise<void> {
    const fail = (detail: string, cause?: unknown): ComputerEnvironmentError => new ComputerEnvironmentError(
      `The desktop did not become ready inside the environment: ${detail}`, 'COMPUTER_ENV_START', cause === undefined ? undefined : { cause },
    )
    const deadline = clock.now().getTime() + config.startTimeoutMs
    for (;;) {
      signal.throwIfAborted()
      const exitedEarly = early()
      if (exitedEarly !== undefined) throw fail(exitedEarly)
      let cause: unknown
      try {
        const output = await runCommand(world.subprocess, world.workspace, probe, env, commandLimits(config), clock, signal)
        if (output.exitCode === 0) return
        cause = output.stderr
      } catch (error) {
        signal.throwIfAborted()
        cause = error
      }
      if (clock.now().getTime() >= deadline) throw fail(`no answer within ${config.startTimeoutMs} ms`, cause)
      await sleep(clock, config.pollIntervalMs, signal)
    }
  }

  /**
   * Run a command against the display.
   * @param argv - program and arguments.
   * @param signal - cancels the command.
   * @returns the exit code and output.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` when the command cannot run to an exit.
   */
  exec(argv: readonly string[], signal: AbortSignal): Promise<CommandOutput> {
    const { world, config, clock } = this
    return runCommand(world.subprocess, world.workspace, argv, desktopEnv(config), commandLimits(config), clock, signal)
  }

  /**
   * Run a command against the display that must exit 0.
   * @param argv - program and arguments.
   * @param signal - cancels the command.
   * @returns the output of a command that exited with code 0.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` on a nonzero exit code or when the command cannot run to an exit.
   */
  execChecked(argv: readonly string[], signal: AbortSignal): Promise<CommandOutput> {
    const { world, config, clock } = this
    return runChecked(world.subprocess, world.workspace, argv, desktopEnv(config), commandLimits(config), clock, signal)
  }

  /**
   * Stop every process of the display stack and release the world. Idempotent.
   * @returns resolution once no process of this display stack remains.
   */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      for (const handle of [...this.handles].reverse()) handle.terminate()
      const grace = new AbortController()
      const timer = this.clock.setTimeout(() => { grace.abort() }, this.config.stopGraceMs)
      try {
        await Promise.all(this.handles.map(handle => handle.waitForExit(grace.signal)))
      } finally {
        this.clock.clearTimeout(timer)
        await this.world.close()
      }
    })()
  }
}

interface Entry {
  desktop: EnvironmentDesktop | undefined
  tail: Promise<void>
  pending: number
  idle: TimerHandle | undefined
}

/** One display stack per environment, started by the first operation and stopped after the configured idle time. */
export class DesktopPool {
  private readonly entries = new Map<EnvironmentId, Entry>()
  private readonly stopping = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()
  private generation = 0

  /**
   * @param worlds - opens environment execution worlds.
   * @param config - resolved settings.
   * @param clock - clock owning readiness, idle, and stop timers.
   * @param warn - reports a background stop that failed; the pool has no caller left to throw to.
   * @param display - the environment's own on-demand display; with it the pool never starts a second X server on that display.
   */
  constructor(
    private readonly worlds: WorldOpener,
    private readonly config: ResolvedConfig,
    private readonly clock: Clock,
    private readonly warn: (message: string, error: unknown) => void,
    private readonly display?: OwnedDisplay,
  ) {}

  /**
   * Run an operation on the environment's display stack after earlier operations on it settle, starting the stack when it is not running.
   * @param environmentId - environment to run in.
   * @param workspace - working directory inside it.
   * @param signal - cancels this operation.
   * @param operation - work that uses the display; it must finish before the call settles.
   * @returns the operation's result.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_CLOSED` after disposal, or the start failures of {@link EnvironmentDesktop.start}.
   */
  use<R>(
    environmentId: EnvironmentId, workspace: string, signal: AbortSignal,
    operation: (desktop: EnvironmentDesktop, signal: AbortSignal) => Promise<R>,
  ): Promise<R> {
    if (this.lifetime.signal.aborted) return Promise.reject(new ComputerEnvironmentError('The desktop runtime is closed.', 'COMPUTER_ENV_CLOSED'))
    signal.throwIfAborted()
    let entry = this.entries.get(environmentId)
    if (entry === undefined) {
      entry = { desktop: undefined, tail: Promise.resolve(), pending: 0, idle: undefined }
      this.entries.set(environmentId, entry)
    }
    const held = entry
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    held.pending += 1
    this.disarm(held)
    const task = held.tail.then(async () => {
      combined.throwIfAborted()
      const desktop = await this.ensure(held, environmentId, workspace, combined)
      desktop.touchDisplay()
      return await operation(desktop, combined)
    }).finally(() => {
      held.desktop?.touchDisplay()
      held.pending -= 1
      if (held.pending === 0) this.arm(held)
    })
    held.tail = task.then(() => {}, () => {})
    return task
  }

  private async ensure(entry: Entry, environmentId: EnvironmentId, workspace: string, signal: AbortSignal): Promise<EnvironmentDesktop> {
    if (entry.desktop?.alive === true) return entry.desktop
    const dead = entry.desktop
    entry.desktop = undefined
    // The replacement binds the same display name, runtime directory, and VNC port, so it starts only after the dead stack released them.
    if (dead !== undefined) await this.track(dead.stop())
    const shared = await this.shareDisplay(environmentId, signal)
    const world = await this.worlds({ environmentId, workspace, signal })
    entry.desktop = await EnvironmentDesktop.start(world, this.config, this.clock, ++this.generation, signal, shared)
    return entry.desktop
  }

  /** Starts the environment's own display when it has one, so exactly one X server serves the display name. */
  private async shareDisplay(environmentId: EnvironmentId, signal: AbortSignal): Promise<SharedDisplay | undefined> {
    if (this.display === undefined || this.config.display !== 'x11') return undefined
    const services = await this.display.ensure(environmentId, signal)
    return services === undefined ? undefined : { environmentId, owner: this.display, vnc: services.includes('vnc') }
  }

  private arm(entry: Entry): void {
    if (entry.desktop === undefined || this.lifetime.signal.aborted) return
    const desktop = entry.desktop
    entry.idle = this.clock.setTimeout(() => {
      entry.idle = undefined
      entry.desktop = undefined
      void this.track(desktop.stop())
    }, this.config.idleStopMs)
  }

  private disarm(entry: Entry): void {
    if (entry.idle !== undefined) this.clock.clearTimeout(entry.idle)
    entry.idle = undefined
  }

  /**
   * Stop every display stack and refuse further operations.
   * @returns resolution once no process, world, or lease remains.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    const tails = [...this.entries.values()].map((entry) => { this.disarm(entry); return entry.tail })
    await Promise.all(tails)
    for (const entry of this.entries.values()) {
      if (entry.desktop !== undefined) void this.track(entry.desktop.stop())
      entry.desktop = undefined
    }
    this.entries.clear()
    await Promise.all([...this.stopping])
  }

  private track(operation: Promise<void>): Promise<void> {
    const tracked = operation
      .catch((error: unknown) => { this.warn('An environment desktop did not stop cleanly.', error) })
      .finally(() => { this.stopping.delete(tracked) })
    this.stopping.add(tracked)
    return tracked
  }
}
