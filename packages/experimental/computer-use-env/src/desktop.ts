/** The display stack of one environment and the pool that starts it on first use and stops it when idle. @module */

import type { SubprocessHandle } from '@moonweaveai/orsus-subprocess'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import type {
  EnvironmentId,
  EnvironmentOwner,
  EnvironmentSupervisedBrowser,
} from '@moonweaveai/orsus-experimental-environment'
import type { BrowserWorld, WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import { sleep } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { runChecked, runCommand, type CommandLimits, type CommandOutput } from './commands.ts'
import type { ResolvedConfig } from './config.ts'
import { ContainerDaemonClient, type ContainerDaemonMetrics } from './container-daemon.ts'
import { ComputerEnvironmentError } from './errors.ts'

/** Looks up or ensures the environment's supervised Chromium instance so desktop operations reuse it. */
export interface SupervisedBrowserAccess {
  /**
   * Read the live supervised Chromium instance currently running in the environment for `owner`.
   * @param environmentId - target environment id.
   * @param owner - optional owner/resident scope.
   * @returns the live supervised browser handle, or `undefined` when none is registered.
   */
  get(environmentId: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined
  /**
   * Start or attach to the supervised Chromium instance instead of launching a competing desktop browser.
   * @param signal - cancels startup.
   * @returns the ready supervised browser handle, or `undefined` when unavailable.
   */
  ensure?(signal: AbortSignal): Promise<EnvironmentSupervisedBrowser | undefined>
}

/** The running on-demand services of an environment, as {@link OwnedDisplay.ensure} reports them. */
export interface OwnedDisplayState {
  /** Names of the running services in start order. */
  readonly services: readonly string[]
  /** Epoch milliseconds when the services started; one value identifies one run of the environment's display. */
  readonly startedAt: number | undefined
}

/**
 * The display the environment itself serves on demand (the `display`, `desktop`, and `vnc` services of its image). When the
 * environment has one, it is the only X server on the display name; the desktop attaches to it instead of starting another.
 */
export interface OwnedDisplay {
  /**
   * Start the environment's on-demand services, or report them when running.
   * @param environmentId - environment to start them in.
   * @param signal - cancels waiting.
   * @returns the running services, or `undefined` when the image declares none.
   */
  ensure(environmentId: EnvironmentId, signal: AbortSignal): Promise<OwnedDisplayState | undefined>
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
  /**
   * Whether the environment also runs the desktop session on the display. A second session on the same display would run a
   * second window manager and panel beside the first and replace both whenever this stack stops, so the stack then starts none.
   */
  readonly desktop: boolean
  /** Identifies the run of the environment's display; application handles stay valid while it is unchanged. */
  readonly startedAt: number | undefined
}

/** A long-running process of the display stack. */
export interface StackProcess {
  /** Program and arguments. */
  readonly argv: readonly string[]
}

/** Processes and readiness probes in start order. */
export interface StackPlan {
  /** Started first, together. */
  readonly first: readonly StackProcess[]
  /** Exits 0 once the display accepts clients. */
  readonly probe: readonly string[]
  /** Started after the display probe succeeds, together. */
  readonly second: readonly StackProcess[]
  /** Probe for the X window manager, absent when the compositor is itself the window manager. */
  readonly windowManagerProbe?: readonly string[]
  /** Probe for the VNC server this stack starts, absent when the environment owns VNC. */
  readonly vncProbe?: readonly string[]
}

const VNC_GREETING = String.raw`
import re, socket, sys
with socket.create_connection(('127.0.0.1', int(sys.argv[1]))) as conn:
    with conn.makefile('rb') as reader:
        if not re.fullmatch(rb'RFB [0-9]{3}\.[0-9]{3}\n', reader.read(12)):
            raise SystemExit('invalid RFB greeting')
`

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
 *   With a shared display, the plan omits Xvfb, omits the desktop session when the environment runs one, and omits x11vnc
 *   when the environment serves VNC.
 */
export function planStack(config: ResolvedConfig, shared?: Pick<SharedDisplay, 'vnc' | 'desktop'>): StackPlan {
  const bus: StackProcess = { argv: [config.dbusCommand, '--session', `--address=unix:path=${config.runtimeDir}/bus`, '--nofork'] }
  const vncProbe = [config.pythonCommand, '-c', VNC_GREETING, String(config.vncPort)]
  if (config.display === 'x11') {
    const vnc: StackProcess = { argv: [config.vncCommand, '-display', config.displayName, '-forever', '-shared', '-nopw', '-localhost', '-rfbport', String(config.vncPort)] }
    return {
      first: shared === undefined
        ? [bus, { argv: [config.xvfbCommand, config.displayName, '-screen', '0', `${config.width}x${config.height}x24`, '-nolisten', 'tcp'] }]
        : [bus],
      probe: [config.xdotoolCommand, 'getdisplaygeometry'],
      second: [
        ...shared?.desktop === true ? [] : [{ argv: [config.sessionCommand] }],
        ...shared?.vnc === true ? [] : [vnc],
      ],
      windowManagerProbe: [config.xdotoolCommand, 'get_desktop'],
      ...shared?.vnc === true ? {} : { vncProbe },
    }
  }
  return {
    first: [bus, { argv: [config.compositorCommand] }, { argv: [config.ydotooldCommand] }],
    probe: [config.grimCommand, '-'],
    second: [{ argv: [config.waylandVncCommand, '127.0.0.1', String(config.vncPort)] }],
    vncProbe,
  }
}

function commandLimits(config: ResolvedConfig): CommandLimits {
  return { timeoutMs: config.commandTimeoutMs, maxOutputBytes: config.maxOutputBytes, graceMs: config.stopGraceMs }
}

/** The running display stack of one environment. */
export class EnvironmentDesktop {
  private stopping: Promise<void> | undefined
  private exited = false
  private daemon: ContainerDaemonClient | undefined
  private daemonUnsupported = false

  private constructor(
    private readonly world: BrowserWorld,
    private readonly config: ResolvedConfig,
    private readonly clock: Clock,
    private readonly handles: readonly SubprocessHandle[],
    /** Increases with every start of the display stack in this pool; handles of an earlier generation are stale. */
    readonly generation: number,
    private readonly shared: SharedDisplay | undefined,
    private readonly environmentId: EnvironmentId | undefined,
    private readonly browsers: SupervisedBrowserAccess | undefined,
  ) {
    const mark = (): void => { this.exited = true }
    for (const handle of handles) void handle.done.then(mark, mark)
  }

  /** Whether every process of the display stack is still running, and the environment's display too when the stack uses it. */
  get alive(): boolean {
    if (this.stopping !== undefined || this.exited) return false
    return this.shared === undefined || this.shared.owner.running(this.shared.environmentId)
  }

  /** Restarts the environment display's idle timer when this stack uses it. */
  touchDisplay(): void {
    this.shared?.owner.touch(this.shared.environmentId)
  }

  /**
   * Read the live supervised Chromium instance shared with this desktop's environment, if registered.
   * @param owner - optional owner/resident scope.
   * @returns the live supervised browser handle, or `undefined` when absent.
   */
  supervisedBrowser(owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined {
    if (this.environmentId === undefined || this.browsers === undefined) return undefined
    return this.browsers.get(this.environmentId, owner)
  }

  /**
   * Wait for the display, X window manager if configured, and provider-owned VNC before admitting operations.
   * @param world - execution world of the environment; closed again when startup fails.
   * @param config - resolved settings.
   * @param clock - clock owning the readiness timers.
   * @param generation - generation number of this start.
   * @param signal - cancels startup.
   * @param shared - the display the environment already serves; absent when this stack starts its own.
   * @param environmentId - owning environment id for supervised browser lookup.
   * @param browsers - optional supervised browser registry access.
   * @returns the ready display stack; the caller stops it exactly once.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_START` when a process exits early or a probe times out.
   */
  static async start(
    world: BrowserWorld, config: ResolvedConfig, clock: Clock, generation: number, signal: AbortSignal,
    shared?: SharedDisplay, environmentId?: EnvironmentId, browsers?: SupervisedBrowserAccess,
  ): Promise<EnvironmentDesktop> {
    const plan = planStack(config, shared)
    const env = desktopEnv(config)
    const handles: SubprocessHandle[] = []
    const running: { name: string; detail: string; exited: boolean }[] = []
    const launchAll = (processes: readonly StackProcess[]): void => {
      for (const process of processes) {
        const handle = world.subprocess.spawn({
          argv: [...process.argv], cwd: world.workspace, env, graceMs: config.stopGraceMs,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        })
        handles.push(handle)
        const record = { name: process.argv[0] as string, detail: '', exited: false }
        running.push(record)
        handle.stderr?.on('data', (chunk: Buffer) => { record.detail = (record.detail + chunk.toString('utf8')).slice(-200) })
        handle.stdout?.resume()
        const mark = (): void => { record.exited = true }
        void handle.done.then(mark, mark)
      }
    }
    const checkRunning = (): void => {
      signal.throwIfAborted()
      const dead = running.find(record => record.exited)
      if (dead !== undefined) {
        throw new ComputerEnvironmentError('A desktop process exited before the desktop was ready.', 'COMPUTER_ENV_START', {
          cause: { command: dead.name, stderr: dead.detail.trim() },
        })
      }
      if (shared !== undefined && !shared.owner.running(shared.environmentId)) {
        throw new ComputerEnvironmentError('The environment display stopped before the desktop was ready.', 'COMPUTER_ENV_START')
      }
    }
    const deadline = clock.now().getTime() + config.startTimeoutMs
    try {
      await runChecked(world.subprocess, world.workspace, ['mkdir', '-p', `${config.runtimeDir}/home`], {}, commandLimits(config), clock, signal)
      launchAll(plan.first)
      await EnvironmentDesktop.awaitProbe(world, plan.probe, 'display', env, config, clock, signal, deadline, checkRunning)
      launchAll(plan.second)
      if (plan.windowManagerProbe !== undefined) {
        await EnvironmentDesktop.awaitProbe(world, plan.windowManagerProbe, 'window manager', env, config, clock, signal, deadline, checkRunning)
      }
      if (plan.vncProbe !== undefined) {
        await EnvironmentDesktop.awaitProbe(world, plan.vncProbe, 'VNC server', env, config, clock, signal, deadline, checkRunning)
      }
      checkRunning()
      return new EnvironmentDesktop(world, config, clock, handles, generation, shared, environmentId, browsers)
    } catch (error) {
      for (const handle of handles) handle.terminate()
      // Cleanup failures must not hide why the start failed.
      await Promise.allSettled(handles.map(handle => handle.waitForExit()))
      await Promise.allSettled([world.close()])
      signal.throwIfAborted()
      if (error instanceof ComputerEnvironmentError && error.code === 'COMPUTER_ENV_START') throw error
      throw new ComputerEnvironmentError('The desktop stack could not start inside the environment.', 'COMPUTER_ENV_START', { cause: error })
    }
  }

  private static async awaitProbe(
    world: BrowserWorld, probe: readonly string[], service: string, env: Readonly<Record<string, string>>, config: ResolvedConfig,
    clock: Clock, signal: AbortSignal, deadline: number, checkRunning: () => void,
  ): Promise<void> {
    const limits = commandLimits(config)
    let cause: unknown
    for (;;) {
      checkRunning()
      const remaining = deadline - clock.now().getTime()
      if (remaining <= 0) {
        throw new ComputerEnvironmentError(
          `The desktop ${service} gave no answer within ${config.startTimeoutMs} ms.`, 'COMPUTER_ENV_START', { cause },
        )
      }
      let ready = false
      try {
        const probeLimits = { ...limits, timeoutMs: Math.min(remaining, limits.timeoutMs) }
        const output = await runCommand(world.subprocess, world.workspace, probe, env, probeLimits, clock, signal)
        ready = output.exitCode === 0
        cause = output.stderr
      } catch (error) {
        signal.throwIfAborted()
        cause = error
      }
      checkRunning()
      if (ready) return
      await sleep(clock, Math.min(config.pollIntervalMs, Math.max(0, deadline - clock.now().getTime())), signal)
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
   * Call the persistent in-container AT-SPI2 + window-metadata JSON-RPC daemon when enabled and supported.
   * Falls back to `undefined` if the environment does not keep the long-lived daemon process alive.
   * @param method - daemon JSON-RPC method name.
   * @param params - JSON request parameters.
   * @param signal - cancels this call.
   * @returns JSON result from the persistent daemon, or `undefined` to fall back to one-shot commands.
   */
  async callDaemon(
    method: string,
    params: Record<string, JsonValue>,
    signal: AbortSignal,
  ): Promise<JsonValue | undefined> {
    if (!this.config.persistentDaemon || this.daemonUnsupported) return undefined
    const client = this.daemon ??= new ContainerDaemonClient({
      subprocess: this.world.subprocess,
      cwd: this.world.workspace,
      env: desktopEnv(this.config),
      pythonCommand: this.config.pythonCommand,
      display: this.config.display,
      clock: this.clock,
      requestTimeoutMs: this.config.commandTimeoutMs,
      maxResponseBytes: this.config.maxOutputBytes,
      stopGraceMs: this.config.stopGraceMs,
    })
    const firstAttempt = client.metrics().requests === 0 && !client.alive
    try {
      return await client.call(method, params, signal)
    } catch (error) {
      if (signal.aborted) throw error
      if (firstAttempt) {
        this.daemonUnsupported = true
        await client.dispose().catch(() => {})
        this.daemon = undefined
        return undefined
      }
      throw error
    }
  }

  /**
   * Read runtime metrics of the persistent container daemon, if started.
   * @returns daemon round-trip and restart metrics, or `undefined` when not started.
   */
  daemonMetrics(): ContainerDaemonMetrics | undefined {
    return this.daemon?.metrics()
  }

  /**
   * Stop every process of the display stack and release the world. Idempotent.
   * @returns resolution after the processes exit and the world is released.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_STOP` when process exit or world release could not be confirmed.
   */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      await this.daemon?.dispose().catch(() => {})
      this.daemon = undefined
      for (const handle of [...this.handles].reverse()) handle.terminate()
      const grace = new AbortController()
      const timer = this.clock.setTimeout(() => { grace.abort() }, this.config.stopGraceMs)
      const exits = await Promise.allSettled(this.handles.map(handle => handle.waitForExit(grace.signal)))
      this.clock.clearTimeout(timer)
      const [release] = await Promise.allSettled([this.world.close()])
      if (exits.some(exit => exit.status === 'rejected' || !exit.value) || release.status === 'rejected') {
        throw new ComputerEnvironmentError(
          'Desktop teardown could not be confirmed. Ask the operator to reset the environment and desktop provider.',
          'COMPUTER_ENV_STOP', { cause: { exits, release } },
        )
      }
    })()
  }
}

interface Entry {
  desktop: EnvironmentDesktop | undefined
  tail: Promise<void>
  pending: number
  holds: number
  idle: TimerHandle | undefined
  /** The environment-run session the last stack attached to, and the generation its handles carry. */
  attached: { readonly startedAt: number; readonly generation: number } | undefined
}

/** One display stack per environment, started by the first operation and stopped after the configured idle time. */
export class DesktopPool {
  private readonly entries = new Map<EnvironmentId, Entry>()
  private readonly lifetime = new AbortController()
  private generation = 0

  /**
   * @param worlds - opens environment execution worlds.
   * @param config - resolved settings.
   * @param clock - clock owning readiness, idle, and stop timers.
   * @param warn - reports a background stop that failed; the pool has no caller left to throw to.
   * @param display - the environment's own on-demand display; with it the pool never starts a second X server on that display.
   * @param browsers - optional supervised browser lookup shared with the environment.
   */
  constructor(
    private readonly worlds: WorldOpener,
    private readonly config: ResolvedConfig,
    private readonly clock: Clock,
    private readonly warn: (message: string, error: unknown) => void,
    private readonly display?: OwnedDisplay,
    private readonly browsers?: SupervisedBrowserAccess,
  ) {}

  /**
   * Run an operation on the environment's display stack after earlier operations on it settle, starting the stack when it is not running.
   * @param environmentId - environment to run in.
   * @param workspace - working directory inside it.
   * @param signal - cancels this operation.
   * @param operation - work that uses the display; it must finish before the call settles.
   * @returns the operation's result.
   * @throws ComputerEnvironmentError when the pool is closed or the previous stack could not stop before startup.
   * @throws ComputerEnvironmentError `COMPUTER_ENV_START` when a new desktop cannot become ready.
   */
  use<R>(
    environmentId: EnvironmentId, workspace: string, signal: AbortSignal,
    operation: (desktop: EnvironmentDesktop, signal: AbortSignal) => Promise<R>,
  ): Promise<R> {
    if (this.lifetime.signal.aborted) return Promise.reject(new ComputerEnvironmentError('The desktop runtime is closed.', 'COMPUTER_ENV_CLOSED'))
    signal.throwIfAborted()
    let entry = this.entries.get(environmentId)
    if (entry === undefined) {
      entry = { desktop: undefined, tail: Promise.resolve(), pending: 0, holds: 0, idle: undefined, attached: undefined }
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
      if (held.pending === 0 && held.holds === 0) this.arm(held)
    })
    held.tail = task.then(() => {}, () => {})
    return task
  }

  /**
   * Defer idle teardown for `environmentId` while an external wait (such as a pending human approval or active takeover)
   * keeps the desktop's handles and snapshots alive. Pool disposal still stops every stack unconditionally.
   * @param environmentId - environment whose display stack must stay running.
   * @param _reason - diagnostic label describing the active hold.
   * @returns idempotent releaser decrementing the hold count and re-arming idle teardown when idle.
   */
  hold(environmentId: EnvironmentId, _reason: string): () => void {
    let entry = this.entries.get(environmentId)
    if (entry === undefined) {
      entry = { desktop: undefined, tail: Promise.resolve(), pending: 0, holds: 0, idle: undefined, attached: undefined }
      this.entries.set(environmentId, entry)
    }
    const held = entry
    held.holds += 1
    this.disarm(held)
    let released = false
    return () => {
      if (released) return
      released = true
      held.holds = Math.max(0, held.holds - 1)
      if (held.pending === 0 && held.holds === 0) this.arm(held)
    }
  }

  /**
   * Read the number of active idle-stop holds protecting `environmentId`.
   * @param environmentId - environment identifier to inspect.
   * @returns active hold count (`0` when no hold is present).
   */
  holdCount(environmentId: EnvironmentId): number {
    return this.entries.get(environmentId)?.holds ?? 0
  }

  private async ensure(entry: Entry, environmentId: EnvironmentId, workspace: string, signal: AbortSignal): Promise<EnvironmentDesktop> {
    if (entry.desktop?.alive === true) return entry.desktop
    const dead = entry.desktop
    // The replacement binds the same display name, runtime directory, and VNC port, so it starts only after the dead stack released them.
    if (dead !== undefined) {
      await dead.stop()
      entry.desktop = undefined
    }
    const shared = await this.shareDisplay(environmentId, signal)
    const world = await this.worlds({ environmentId, workspace, signal })
    // Reattaching to the same environment-run session keeps every window and process, so its handles stay valid.
    const sameSession = shared?.desktop === true && shared.startedAt !== undefined && entry.attached?.startedAt === shared.startedAt
    const generation = sameSession && entry.attached !== undefined ? entry.attached.generation : ++this.generation
    entry.desktop = await EnvironmentDesktop.start(
      world, this.config, this.clock, generation, signal, shared, environmentId, this.browsers,
    )
    entry.attached = shared?.desktop === true && shared.startedAt !== undefined ? { startedAt: shared.startedAt, generation } : undefined
    return entry.desktop
  }

  /** Starts the environment's own display when it has one, so exactly one X server serves the display name. */
  private async shareDisplay(environmentId: EnvironmentId, signal: AbortSignal): Promise<SharedDisplay | undefined> {
    if (this.display === undefined || this.config.display !== 'x11') return undefined
    const state = await this.display.ensure(environmentId, signal)
    if (state === undefined) return undefined
    return {
      environmentId,
      owner: this.display,
      vnc: state.services.includes('vnc'),
      desktop: state.services.includes('desktop'),
      startedAt: state.startedAt,
    }
  }

  private arm(entry: Entry): void {
    if (entry.desktop === undefined || entry.pending > 0 || entry.holds > 0 || this.lifetime.signal.aborted) return
    const desktop = entry.desktop
    entry.idle = this.clock.setTimeout(() => {
      entry.idle = undefined
      entry.tail = desktop.stop().then(
        () => { entry.desktop = undefined },
        (error: unknown) => { this.warn('An environment desktop did not stop cleanly.', error) },
      )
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
    const desktops = [...this.entries.values()].flatMap(entry => entry.desktop === undefined ? [] : [entry.desktop])
    this.entries.clear()
    const stopped = await Promise.allSettled(desktops.map(desktop => desktop.stop()))
    for (const result of stopped) {
      if (result.status === 'rejected') this.warn('An environment desktop did not stop cleanly.', result.reason)
    }
  }
}
