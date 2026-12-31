/**
 * The Windows base of agent computers: Orsus keeps its own WSL2 distribution with a container engine and relays the
 * Engine API to a named pipe, so no Docker Desktop is needed. Every step checks before it acts, so a failed or
 * interrupted setup continues where it stopped.
 * @module @moonweaveai/orsus-experimental-environment-docker/wsl-engine
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import type { ComputerEngine, SetupMarker } from './computer-engine.ts'
import { finished, type FinishedProgram } from './process-output.ts'
import type { ContainerRuntimeSetup, ContainerRuntimeSetupProblem, ContainerRuntimeSetupStage } from './types.ts'
import { reachFromWsl, WslProxyError } from './wsl-proxy.ts'

/** Start of the named pipe on which the relayed Engine API answers; the Host user's own suffix follows. */
export const WSL_ENGINE_PIPE = '\\\\.\\pipe\\orsus-engine'

/** Deployment choices of the WSL2 base. */
export interface WslEngineSpec {
  /** Name of the distribution Orsus creates and owns. */
  readonly distribution: string
  /** Distribution that Windows downloads under that name (`wsl --list --online`). */
  readonly source: string
  /**
   * Longest time one step of the setup may stay without a sign of progress. A step that downloads has no limit of
   * its own while the program it runs keeps printing.
   */
  readonly setupTimeoutMs: number
  /** Time the installed container engine gets to answer after its start. */
  readonly startTimeoutMs: number
  /** Pipe or socket path the relay listens on. */
  readonly pipePath: string
}

/** A piped child process: the part of `ChildProcess` the relay and keep-alive use. */
export type WslChild = ChildProcessByStdio<Writable, Readable, Readable | null>

/** Process seam; tests substitute the two functions. */
export interface WslProcesses {
  /** Run a program to completion; `variables` also reach programs inside the distribution. */
  run(
    file: string, args: readonly string[], signal: AbortSignal, variables?: Readonly<Record<string, string>>,
    heard?: (text: string) => void,
  ): Promise<FinishedProgram>
  /** Start a program with piped input and output. */
  start(file: string, args: readonly string[]): WslChild
}

/** Windows' exit code for a consent prompt the person answered with no. */
const CANCELLED = 1223
/** Exit code of the start script when the container engine runs but never answers. */
const NEVER_ANSWERED = 3
/** Windows Installer's exit code for work that finishes after a restart. */
const RESTART_CODE = 3010
const RESTART_OUTPUT =
  /ERROR_SUCCESS_REBOOT_REQUIRED|reboot|restart(?: your| the)? (?:computer|machine|system)|changes will not be effective|重新启动|重启/iu
const VIRTUALIZATION_OUTPUT = /0x80370102|HCS_E_HYPERV_NOT_INSTALLED|virtuali[sz]ation|Virtual Machine Platform|虚拟化|虚拟机平台/iu

/**
 * Faults of `wsl.exe` that mean the distribution's disk is gone, so nothing in it can be lost. A file fault counts
 * only where the disk is mounted: the virtual machine reports the same codes for files `.wslconfig` names.
 */
const LOST_DISTRIBUTION =
  /WSL_E_DISTRO_NOT_FOUND|CreateInstance\/Mount(?:Disk|Vhd)\/(?:HCS\/)?ERROR_(?:FILE_NOT_FOUND|PATH_NOT_FOUND|FILE_CORRUPT)/u
/** Text `wsl.exe` itself printed, as opposed to a program inside the distribution. */
const WSL_FAULT = /Wsl\/|HCS_E_|0x8037/u
/** `wsl.exe` notices, such as the localhost proxy warning, start every command in some setups. */
const NOTICE = /^\s*wsl:/u
/** Most lines of a failed program's output that an error carries. */
const DETAIL_LINES = 4
/** A share of a download or installation as `wsl.exe` prints it. */
const PERCENT = /(\d{1,3})(?:[.,]\d+)?\s*%/gu

/** The lines of a failed program that say why: its errors and warnings, else its last lines. */
function detailOf(output: string): string {
  const lines = output.replaceAll('\0', '').split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '' && !NOTICE.test(line))
  const errors = lines.filter(line => /^[EW]: /u.test(line))
  return (errors.length > 0 ? errors : lines).slice(-DETAIL_LINES).join(' ')
}

/** A failed setup step that the settings page can explain in the person's language. */
class SetupError extends EnvironmentError {
  readonly detail: string

  constructor(readonly problem: ContainerRuntimeSetupProblem, message: string, output = '', read = '') {
    const detail = [read, detailOf(output)].filter(Boolean).join(' | ')
    super(detail ? `${message} ${detail}` : message, 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker' })
    this.detail = detail
  }
}

/**
 * Variables reach the distribution only when `WSLENV` names them; a proxy password stays off the command line.
 * Windows names are case-insensitive and Node passes one spelling of each, so the Host's other spellings leave first.
 */
const environment = (variables: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv => {
  const added: Record<string, string> = { ...variables, WSL_UTF8: '1' }
  if (Object.keys(variables).length > 0) added['WSLENV'] = [process.env['WSLENV'], ...Object.keys(variables)].filter(Boolean).join(':')
  const taken = new Set(Object.keys(added).map(name => name.toUpperCase()))
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !taken.has(name.toUpperCase()))), ...added }
}

/** The real processes of a Windows Host. */
export const wslProcesses: WslProcesses = {
  run: (file, args, signal, variables, heard) => finished(
    spawn(file, args, { signal, env: environment(variables), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }), heard),
  start: (file, args) => {
    const child = spawn(file, args, { env: environment(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    // Errors are read by the tunnel; elsewhere they are dropped, and an unread pipe would stop the program.
    child.stderr.resume()
    return child
  },
}

/**
 * The distribution, engine and relay of one Host. {@link ensure} does everything that needs no permission;
 * {@link setup} may also start Windows' own WSL installer, which asks the person through its consent prompt.
 */
export class WslEngine implements ComputerEngine {
  readonly preferPresent = true
  private stage: ContainerRuntimeSetup | undefined
  private running: Promise<string> | undefined
  private server: Server | undefined
  private keepAlive: WslChild | undefined
  /** A start of the distribution and its engine in flight, shared by every connection that waits for it. */
  private waking: Promise<void> | undefined
  /** Starts the wait for a sign of progress again. */
  private progressed: () => void = () => {}
  private readonly clients = new Set<Socket>()

  constructor(
    private readonly spec: WslEngineSpec,
    private readonly processes: WslProcesses = wslProcesses,
    private readonly marker: SetupMarker = { read: () => undefined, write: () => {} },
    private readonly hostProxy: () => Promise<string | undefined> = () => Promise.resolve(undefined),
  ) {}

  /** @returns whether a setup finished before on this PC. */
  ready(): boolean {
    return this.marker.read() === 'ready'
  }

  /** @returns whether a setup waits for Windows to restart. */
  resumes(): boolean {
    return this.marker.read() === 'restart'
  }

  /** @returns the step in progress or the one that failed; absent before the first setup and after success. */
  status(): ContainerRuntimeSetup | undefined {
    return this.stage
  }

  /**
   * Install WSL when it is missing, then {@link ensure}. Call only for the person's explicit request.
   * @param signal - cancels the wait.
   * @returns the pipe path on which the Engine answers.
   * @throws EnvironmentError when a step fails or Windows has to restart first.
   */
  async setup(signal: AbortSignal): Promise<string> {
    if (!await this.hasWsl(signal)) {
      await this.step('install-wsl', async () => {
        // `-Verb RunAs` shows the Windows consent prompt; Orsus itself never runs elevated.
        const result = await this.processes.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          "try { $p = Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait -PassThru -ErrorAction Stop }"
          + ` catch { exit ${CANCELLED} }; exit $p.ExitCode`],
        signal)
        if (result.code === CANCELLED) throw new SetupError('wsl-declined', 'WSL2 was not installed because Windows’ question was answered with no.')
        if (result.code !== 0 && result.code !== RESTART_CODE) throw new SetupError('wsl-install', 'Windows did not install WSL2.', result.output)
        if (result.code === RESTART_CODE) this.restartNeeded()
      })
      if (!await this.hasWsl(signal)) this.restartNeeded()
    }
    return await this.ensure(signal)
  }

  /**
   * Create the distribution and engine when they are missing, start the engine and open the relay.
   * @param signal - cancels the wait.
   * @returns the pipe path on which the Engine answers.
   * @throws EnvironmentError when WSL2 is missing or a step fails.
   */
  async ensure(signal: AbortSignal = new AbortController().signal): Promise<string> {
    this.running ??= this.watched(signal).finally(() => { this.running = undefined })
    return await this.running
  }

  /** Close the relay and let Windows stop the distribution. */
  async stop(): Promise<void> {
    for (const client of this.clients) client.destroy()
    const keepAlive = this.keepAlive
    this.keepAlive = undefined
    if (keepAlive !== undefined) {
      keepAlive.kill()
      if (keepAlive.exitCode === null && keepAlive.signalCode === null) {
        await new Promise<void>((resolve) => {
          const force = setTimeout(() => { keepAlive.kill('SIGKILL'); resolve() }, 2000)
          force.unref()
          const done = (): void => { clearTimeout(force); resolve() }
          keepAlive.once('exit', done).once('error', done)
        })
      }
    }
    const server = this.server
    this.server = undefined
    if (server !== undefined) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }

  /** {@link prepare}, ended when a step makes no progress for the allowed time. */
  private async watched(signal: AbortSignal): Promise<string> {
    const stalled = new AbortController()
    let timer: NodeJS.Timeout | undefined
    this.progressed = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { stalled.abort() }, this.spec.setupTimeoutMs)
    }
    this.progressed()
    try {
      return await this.prepare(AbortSignal.any([signal, stalled.signal]))
    } catch (error) {
      // A step's own report says more than the wait that ended it.
      const failure = stalled.signal.aborted && !(error instanceof SetupError)
        ? new SetupError('setup-stalled', `The setup made no progress for ${Math.ceil(this.spec.setupTimeoutMs / 60_000)} minutes. Check the network or proxy, then set up again.`)
        : error
      if (failure !== error && this.stage !== undefined) this.stage = { stage: this.stage.stage }
      // The first check runs outside `step`; a failure there must not be shown as still running.
      if (this.stage !== undefined) this.failed(this.stage.stage, failure)
      throw failure
    } finally {
      clearTimeout(timer)
      this.progressed = () => {}
    }
  }

  /** Output of a program that downloads or installs: a sign of progress, with a share when it names one. */
  private readonly heard = (text: string): void => {
    this.progressed()
    const percent = [...text.matchAll(PERCENT)].at(-1)?.[1]
    if (percent !== undefined && this.stage !== undefined && this.stage.failed !== true) {
      this.stage = { stage: this.stage.stage, percent: Math.min(100, Number(percent)) }
    }
  }

  private async prepare(signal: AbortSignal): Promise<string> {
    // A setup that finished once only has to start again; any fault goes through every step below.
    if (this.ready() && await this.quickStart(signal)) return this.spec.pipePath
    this.stage = { stage: 'check' }
    if (!await this.hasWsl(signal)) {
      this.stage = { stage: 'install-wsl', failed: true }
      throw new SetupError('wsl-missing', 'Agent computers on Windows need WSL2. Choose “Set up” to install it.')
    }
    const { distribution, source } = this.spec
    const listed = await this.processes.run('wsl.exe', ['--list', '--quiet'], signal)
    // `--list` fails when no distribution exists yet.
    // An older `wsl.exe` ignores `WSL_UTF8` and writes UTF-16.
    const exists = listed.code === 0 && listed.stdout.replaceAll('\0', '').split(/\r?\n/u)
      .some(line => line.trim().toLowerCase() === distribution.toLowerCase())
    if (!exists || !await this.takeOver(signal)) {
      await this.step('create-distribution', async () => {
        const install = ['--install', '--distribution', source, '--name', distribution, '--no-launch']
        let result = await this.processes.run('wsl.exe', install, signal, undefined, this.heard)
        if (result.code !== 0) {
          // `--name` needs a current WSL; update it once.
          await this.processes.run('wsl.exe', ['--update'], signal, undefined, this.heard)
          result = await this.processes.run('wsl.exe', install, signal, undefined, this.heard)
        }
        this.assertStarted(result, 'distribution-create', 'Windows could not create the Orsus distribution.')
      })
    }
    await this.step('install-engine', async () => { await this.installEngine(signal) })
    await this.step('start-engine', async () => {
      try {
        await this.wake(signal)
        await this.listen()
      } catch (error) {
        await this.stop()
        throw error
      }
    })
    this.marker.write('ready')
    this.stage = undefined
    return this.spec.pipePath
  }

  /**
   * Use an existing distribution, also one an earlier setup left half done. A WSL1 distribution is converted, and one
   * whose disk is gone is removed so that it is created again.
   * @returns whether the distribution is usable as it is.
   */
  private async takeOver(signal: AbortSignal): Promise<boolean> {
    const { distribution } = this.spec
    const table = await this.processes.run('wsl.exe', ['--list', '--verbose'], signal)
    const row = table.stdout.replaceAll('\0', '').split(/\r?\n/u)
      .map(line => line.replace('*', ' ').trim().split(/\s+/u))
      .find(cells => cells[0]?.toLowerCase() === distribution.toLowerCase())
    let usable = true
    await this.step('create-distribution', async () => {
      if (row?.at(-1) === '1') {
        const converted = await this.processes.run('wsl.exe', ['--set-version', distribution, '2'], signal)
        this.assertStarted(converted, 'distribution-broken', `Windows could not change “${distribution}” to WSL2.`)
      }
      const probe = await this.inside('true', signal)
      if (probe.code === 0) return
      const output = probe.output.replaceAll('\0', '')
      // A setup that once finished may hold computers of the person, so it is never removed here.
      if (this.marker.read() !== 'ready' && LOST_DISTRIBUTION.test(output)) {
        const removed = await this.processes.run('wsl.exe', ['--unregister', distribution], signal)
        this.assertStarted(removed, 'distribution-broken', `The broken distribution “${distribution}” could not be removed.`)
        usable = false
        return
      }
      this.assertStarted(probe, 'distribution-broken',
        `The distribution “${distribution}” does not start. Run “wsl --shutdown” and try again; if it still fails, remove it with “wsl --unregister ${distribution}” and set up again.`)
    })
    return usable
  }

  private async quickStart(signal: AbortSignal): Promise<boolean> {
    try {
      await this.wake(signal)
      await this.listen()
      return true
    } catch (error) {
      if (signal.aborted) throw error
      await this.stop()
      return false
    }
  }

  /** Start the distribution and its engine, and keep both running while Orsus does. */
  private wake(signal: AbortSignal): Promise<void> {
    this.waking ??= this.wakeOnce(signal).finally(() => { this.waking = undefined })
    return this.waking
  }

  private async wakeOnce(signal: AbortSignal): Promise<void> {
    if (this.keepAlive === undefined) {
      const keepAlive = this.processes.start('wsl.exe', this.command('sleep', 'infinity'))
      this.keepAlive = keepAlive
      const ended = (): void => { if (this.keepAlive === keepAlive) this.keepAlive = undefined }
      keepAlive.on('error', ended).on('exit', ended)
    }
    // One program checks, starts and waits: every `wsl.exe` costs its own start.
    const started = await this.inside(
      `docker info >/dev/null 2>&1 && exit 0; service docker start || exit 1; end=$(($(date +%s)+${Math.ceil(this.spec.startTimeoutMs / 1000)})); `
      + `until docker info >/dev/null; do [ "$(date +%s)" -ge "$end" ] && exit ${NEVER_ANSWERED}; sleep 0.2; done`, signal)
    if (started.code === 0) return
    throw new SetupError('engine-start', started.code === NEVER_ANSWERED
      ? 'The container engine started but never answered.' : 'The container engine did not start.', started.output)
  }

  private async hasWsl(signal: AbortSignal): Promise<boolean> {
    try {
      return (await this.processes.run('wsl.exe', ['--status'], signal)).code === 0
    } catch (error) {
      // A Windows edition without `wsl.exe` cannot spawn it.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
  }

  private command(...argv: string[]): string[] {
    return ['--distribution', this.spec.distribution, '--user', 'root', '--exec', ...argv]
  }

  private inside(script: string, signal: AbortSignal, heard?: (text: string) => void): Promise<FinishedProgram> {
    return this.processes.run('wsl.exe', this.command('sh', '-c', script), signal, undefined, heard)
  }

  /**
   * Install the engine package when it is missing or half installed, through the proxy of this PC when it uses one.
   * When the proxy cannot be brought into WSL, the download is still tried directly (a VPN may carry it).
   */
  private async installEngine(signal: AbortSignal): Promise<void> {
    const present = 'command -v dockerd >/dev/null 2>&1 && ! dpkg --audit 2>/dev/null | grep -q .'
    const install = `${present} || { export DEBIAN_FRONTEND=noninteractive; dpkg --configure -a && apt-get update && apt-get install -y docker.io -o DPkg::Lock::Timeout=300; }`
    const failed = 'The container engine could not be installed. Check the network and try again.'
    const proxy = await this.hostProxy()
    if (proxy === undefined) {
      this.assertStarted(await this.inside(install, signal, this.heard), 'engine-install', failed)
      return
    }
    if ((await this.inside(present, signal)).code === 0) return
    let reached: Awaited<ReturnType<typeof reachFromWsl>>
    try {
      reached = await reachFromWsl(proxy, argv => this.processes.run('wsl.exe', this.command(...argv), signal), {
        start: argv => this.processes.start('wsl.exe', this.command(...argv)), signal,
      })
    } catch (error) {
      if (!(error instanceof WslProxyError)) throw error
      const direct = await this.inside(install, signal, this.heard)
      if (direct.code === 0) return
      throw new SetupError('proxy-unreachable',
        'The proxy of this PC cannot be reached from WSL and the download without it failed. Turn on TUN mode in the proxy program, or set networkingMode=mirrored in %USERPROFILE%\\.wslconfig and run “wsl --shutdown”, then set up again.',
        direct.output, error.detail)
    }
    try {
      const result = await this.processes.run('wsl.exe', this.command('sh', '-c', install), signal, reached.env, this.heard)
      this.assertStarted(result, 'engine-install', failed)
    } finally {
      await reached.close()
    }
  }

  private async step(stage: ContainerRuntimeSetupStage, work: () => Promise<void>): Promise<void> {
    this.stage = { stage }
    this.progressed()
    try {
      await work()
    } catch (error) {
      this.failed(stage, error)
      throw error
    }
  }

  /** Record the failed step; `restartNeeded` and the virtualisation check name their own. */
  private failed(stage: ContainerRuntimeSetupStage, error: unknown): void {
    const current = this.stage
    this.stage = {
      ...current?.failed === true ? current : { stage, failed: true },
      ...error instanceof SetupError ? { problem: error.problem, detail: error.detail } : {},
    }
  }

  private restartNeeded(): never {
    this.marker.write('restart')
    this.stage = { stage: 'restart-required', failed: true }
    throw new EnvironmentError('Restart Windows to finish installing WSL2. Orsus continues by itself afterwards.',
      'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker' })
  }

  private assertStarted(result: FinishedProgram, problem: ContainerRuntimeSetupProblem, message: string): void {
    if (result.code === 0) return
    const output = result.output.replaceAll('\0', '')
    // Output of programs inside the distribution may name restarts and virtualisation of its own.
    if (problem === 'distribution-create' || WSL_FAULT.test(output)) {
      if (VIRTUALIZATION_OUTPUT.test(output)) {
        this.stage = { stage: 'enable-virtualization', failed: true }
        throw new SetupError('virtualization', 'Virtualisation is off. Turn on virtualisation in this PC’s BIOS/UEFI settings, then choose Set up again.', output)
      }
      if (RESTART_OUTPUT.test(output)) this.restartNeeded()
    }
    throw new SetupError(problem, message, output)
  }

  /**
   * One `docker system dial-stdio` per connection carries the Engine API to the pipe. Windows ends the distribution
   * after `wsl --shutdown`, an update of WSL, or a fault; the next connection then starts it again first.
   */
  private async listen(): Promise<void> {
    if (this.server !== undefined) return
    const server = createServer((client) => {
      this.clients.add(client)
      let engine: WslChild | undefined
      const close = (): void => { this.clients.delete(client); client.destroy(); engine?.kill() }
      client.on('error', close).on('close', close)
      const relay = (): void => {
        if (client.destroyed) return
        const child = this.processes.start('wsl.exe', this.command('docker', 'system', 'dial-stdio'))
        engine = child
        child.on('error', close).on('close', (code) => { if (code !== 0) close() })
        child.stdin.on('error', close)
        client.pipe(child.stdin)
        child.stdout.pipe(client)
      }
      if (this.keepAlive !== undefined && this.waking === undefined) relay()
      // The client sees a closed connection, as from an engine that does not answer; `ensure` names the reason.
      else void this.wake(new AbortController().signal).then(relay, close)
    })
    const listening = await new Promise<boolean>((resolve, reject) => {
      const refused = (error: NodeJS.ErrnoException): void => {
        // Another Orsus process of this person already relays on the pipe.
        if (error.code === 'EADDRINUSE') resolve(false)
        else reject(error)
      }
      server.once('error', refused)
      server.listen(this.spec.pipePath, () => { server.off('error', refused); resolve(true) })
    })
    if (listening) this.server = server
  }
}
