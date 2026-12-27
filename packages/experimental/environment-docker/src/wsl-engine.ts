/**
 * The Windows base of agent computers: Orsus keeps its own WSL2 distribution with a container engine and relays the
 * Engine API to a named pipe, so no Docker Desktop is needed. Every step checks before it acts, so a failed or
 * interrupted setup continues where it stopped.
 * @module @moonweaveai/orsus-experimental-environment-docker/wsl-engine
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import type { ComputerEngine, SetupMarker } from './computer-engine.ts'
import { finished } from './process-output.ts'
import type { ContainerRuntimeSetup, ContainerRuntimeSetupStage } from './types.ts'
import { reachFromWsl } from './wsl-proxy.ts'

/** Start of the named pipe on which the relayed Engine API answers; the Host user's own suffix follows. */
export const WSL_ENGINE_PIPE = '\\\\.\\pipe\\orsus-engine'

/** Deployment choices of the WSL2 base. */
export interface WslEngineSpec {
  /** Name of the distribution Orsus creates and owns. */
  readonly distribution: string
  /** Distribution that Windows downloads under that name (`wsl --list --online`). */
  readonly source: string
  /** Time allowed for one whole setup, downloads included. */
  readonly setupTimeoutMs: number
  /** Pipe or socket path the relay listens on. */
  readonly pipePath: string
}

/** A piped child process: the part of `ChildProcess` the relay and keep-alive use. */
export type WslChild = ChildProcessByStdio<Writable, Readable, null>

/** Process seam; tests substitute the two functions. */
export interface WslProcesses {
  /** Run a program to completion; `variables` also reach programs inside the distribution. */
  run(
    file: string, args: readonly string[], signal: AbortSignal, variables?: Readonly<Record<string, string>>,
  ): Promise<{ readonly code: number; readonly output: string }>
  /** Start a program with piped input and output. */
  start(file: string, args: readonly string[]): WslChild
}

/** Windows' exit code for a consent prompt the person answered with no. */
const CANCELLED = 1223
/** Windows Installer's exit code for work that finishes after a restart. */
const RESTART_CODE = 3010
const RESTART_OUTPUT =
  /ERROR_SUCCESS_REBOOT_REQUIRED|reboot|restart(?: your| the)? (?:computer|machine|system)|changes will not be effective|重新启动|重启/iu
const VIRTUALIZATION_OUTPUT = /0x80370102|HCS_E_HYPERV_NOT_INSTALLED|virtuali[sz]ation|Virtual Machine Platform|虚拟化|虚拟机平台/iu

/** Variables reach the distribution only when `WSLENV` names them; a proxy password stays off the command line. */
const environment = (variables: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv => ({
  ...process.env, ...variables, WSL_UTF8: '1',
  ...Object.keys(variables).length === 0 ? {} : { WSLENV: [process.env['WSLENV'], ...Object.keys(variables)].filter(Boolean).join(':') },
})

/** The real processes of a Windows Host. */
export const wslProcesses: WslProcesses = {
  run: (file, args, signal, variables) => finished(spawn(file, args, { signal, env: environment(variables), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })),
  start: (file, args) => spawn(file, args, { env: environment(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }),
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
  private readonly clients = new Set<Socket>()

  constructor(
    private readonly spec: WslEngineSpec,
    private readonly processes: WslProcesses = wslProcesses,
    private readonly pollMs = 1000,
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
        if (result.code === CANCELLED) throw this.failure('WSL2 was not installed because Windows’ question was answered with no.')
        if (result.code !== 0 && result.code !== RESTART_CODE) throw this.failure('Windows did not install WSL2.', result.output)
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
    this.running ??= this.prepare(AbortSignal.any([signal, AbortSignal.timeout(this.spec.setupTimeoutMs)]))
      .catch((error: unknown) => {
        // The first check runs outside `step`; a failure there must not be shown as still running.
        if (this.stage !== undefined && this.stage.failed !== true) this.stage = { ...this.stage, failed: true }
        throw error
      })
      .finally(() => { this.running = undefined })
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

  private async prepare(signal: AbortSignal): Promise<string> {
    this.stage = { stage: 'check' }
    if (!await this.hasWsl(signal)) {
      this.stage = { stage: 'install-wsl', failed: true }
      throw this.failure('Agent computers on Windows need WSL2. Choose “Set up” to install it.')
    }
    const { distribution, source } = this.spec
    const listed = await this.processes.run('wsl.exe', ['--list', '--quiet'], signal)
    // `--list` fails when no distribution exists yet.
    // An older `wsl.exe` ignores `WSL_UTF8` and writes UTF-16.
    if (listed.code !== 0 || !listed.output.replaceAll('\0', '').split(/\r?\n/u).some(line => line.trim() === distribution)) {
      await this.step('create-distribution', async () => {
        const install = ['--install', '--distribution', source, '--name', distribution, '--no-launch']
        let result = await this.processes.run('wsl.exe', install, signal)
        if (result.code !== 0) {
          // `--name` needs a current WSL; update it once.
          await this.processes.run('wsl.exe', ['--update'], signal)
          result = await this.processes.run('wsl.exe', install, signal)
        }
        this.assertStarted(result, 'Windows could not create the Orsus distribution.')
      })
    }
    await this.step('install-engine', async () => {
      const result = await this.installEngine(signal)
      this.assertStarted(result, 'The container engine could not be installed. Check the network and try again.')
    })
    await this.step('start-engine', async () => {
      try {
        if (this.keepAlive === undefined) {
          const keepAlive = this.processes.start('wsl.exe', this.command('sleep', 'infinity'))
          this.keepAlive = keepAlive
          const ended = (): void => { if (this.keepAlive === keepAlive) this.keepAlive = undefined }
          keepAlive.on('error', ended).on('exit', ended)
        }
        const result = await this.inside('docker info >/dev/null 2>&1 || service docker start', signal)
        while (result.code === 0 && (await this.inside('docker info >/dev/null 2>&1', signal)).code !== 0) {
          await delay(this.pollMs, undefined, { signal })
        }
        if (result.code !== 0) throw this.failure('The container engine did not start.', result.output)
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

  private inside(script: string, signal: AbortSignal): Promise<{ readonly code: number; readonly output: string }> {
    return this.processes.run('wsl.exe', this.command('sh', '-c', script), signal)
  }

  /** Install the engine package when it is missing, through the proxy of this PC when it uses one. */
  private async installEngine(signal: AbortSignal): Promise<{ readonly code: number; readonly output: string }> {
    const present = 'command -v dockerd >/dev/null 2>&1'
    const install = `${present} || (apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io)`
    const proxy = await this.hostProxy()
    if (proxy === undefined) return await this.inside(install, signal)
    const installed = await this.inside(present, signal)
    if (installed.code === 0) return installed
    const reached = await reachFromWsl(proxy, argv => this.processes.run('wsl.exe', this.command(...argv), signal))
    try {
      return await this.processes.run('wsl.exe', this.command('sh', '-c', install), signal, reached.env)
    } finally {
      await reached.close()
    }
  }

  private async step(stage: ContainerRuntimeSetupStage, work: () => Promise<void>): Promise<void> {
    this.stage = { stage }
    try {
      await work()
    } catch (error) {
      // `restartNeeded` and the virtualisation check name their own step.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The work above may have named its own failed step.
      if (this.stage?.failed !== true) this.stage = { stage, failed: true }
      throw error
    }
  }

  private restartNeeded(): never {
    this.marker.write('restart')
    this.stage = { stage: 'restart-required', failed: true }
    throw this.failure('Restart Windows to finish installing WSL2. Orsus continues by itself afterwards.')
  }

  private assertStarted(result: { readonly code: number; readonly output: string }, message: string): void {
    if (result.code === 0) return
    const output = result.output.replaceAll('\0', '')
    if (VIRTUALIZATION_OUTPUT.test(output)) {
      this.stage = { stage: 'enable-virtualization', failed: true }
      throw this.failure('Virtualisation is off. Turn on virtualisation in this PC’s BIOS/UEFI settings, then choose Set up again.', output)
    }
    if (RESTART_OUTPUT.test(output)) this.restartNeeded()
    throw this.failure(message, output)
  }

  private failure(message: string, output = ''): EnvironmentError {
    const detail = output.trim().split(/\r?\n/u).at(-1)
    return new EnvironmentError(detail ? `${message} ${detail}` : message, 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker' })
  }

  /** One `docker system dial-stdio` per connection carries the Engine API to the pipe. */
  private async listen(): Promise<void> {
    if (this.server !== undefined) return
    const server = createServer((client) => {
      const engine = this.processes.start('wsl.exe', this.command('docker', 'system', 'dial-stdio'))
      this.clients.add(client)
      const close = (): void => { this.clients.delete(client); client.destroy(); engine.kill() }
      client.on('error', close).on('close', close)
      engine.on('error', close).on('close', (code) => { if (code !== 0) close() })
      engine.stdin.on('error', close)
      client.pipe(engine.stdin)
      engine.stdout.pipe(client)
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
