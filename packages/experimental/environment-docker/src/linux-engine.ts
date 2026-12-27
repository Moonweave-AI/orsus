/**
 * The Linux starter: a rootless Podman service of the signed-in person. Only installing Podman needs administrator
 * rights, asked through the desktop's own prompt after the person's click; the engine itself never runs as root.
 * @module @moonweaveai/orsus-experimental-environment-docker/linux-engine
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { get } from 'node:http'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import type { ComputerEngine, SetupMarker } from './computer-engine.ts'
import { finished } from './process-output.ts'
import type { ContainerRuntimeSetup } from './types.ts'

/** Process seam; tests substitute it. */
export interface LinuxProcesses {
  /** Absolute path of a program on `PATH`. */
  find(program: string): string | undefined
  /** Run to completion. */
  run(file: string, args: readonly string[], signal: AbortSignal): Promise<{ readonly code: number; readonly output: string }>
  /** Start a long-running program. */
  start(file: string, args: readonly string[]): ChildProcess
  /** Whether an Engine API answers on the socket. */
  reachable(socketPath: string, signal: AbortSignal): Promise<boolean>
}

/** The real processes of a Linux Host. */
export const linuxProcesses: LinuxProcesses = {
  find: (program) => {
    for (const directory of (process.env.PATH ?? '').split(delimiter)) {
      if (directory === '') continue
      const candidate = join(directory, program)
      try {
        accessSync(candidate, constants.X_OK)
        return candidate
      } catch (_notHere) {
        // Try the next directory.
      }
    }
    return undefined
  },
  run: (file, args, signal) => finished(spawn(file, args, { signal, stdio: ['ignore', 'pipe', 'pipe'] })),
  start: (file, args) => spawn(file, args, { stdio: 'ignore' }),
  reachable: (socketPath, signal) => new Promise((resolve) => {
    const request = get({ socketPath, path: '/_ping', signal, agent: false }, (response) => {
      response.resume()
      resolve(response.statusCode === 200)
    })
    request.setTimeout(1500, () => request.destroy())
    request.on('error', () => { resolve(false) })
  }),
}

/** Package managers that install Podman, in the order they are looked for. */
const INSTALLERS: readonly (readonly [program: string, script: string])[] = [
  ['apt-get', 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y podman uidmap'],
  ['dnf', 'dnf install -y podman'],
  ['zypper', 'zypper --non-interactive install podman'],
  ['pacman', 'pacman -S --needed --noconfirm podman'],
]

/** Orsus's own rootless Podman service. */
export class LinuxEngine implements ComputerEngine {
  readonly preferPresent = true
  private stage: ContainerRuntimeSetup | undefined
  private service: ChildProcess | undefined
  private running: Promise<string> | undefined

  constructor(
    private readonly socketPath: string,
    private readonly timeoutMs: number,
    private readonly marker: SetupMarker,
    private readonly processes: LinuxProcesses = linuxProcesses,
    private readonly pollMs = 200,
  ) {}

  status(): ContainerRuntimeSetup | undefined {
    return this.stage
  }

  ready(): boolean {
    return this.processes.find('podman') !== undefined
  }

  resumes(): boolean {
    return false
  }

  async setup(signal: AbortSignal): Promise<string> {
    if (!this.ready()) {
      this.stage = { stage: 'install-linux-engine' }
      const manager = INSTALLERS.find(([program]) => this.processes.find(program) !== undefined)
      const elevate = this.processes.find('pkexec')
      if (manager === undefined || elevate === undefined) {
        this.stage = { stage: 'install-linux-engine', failed: true }
        throw this.failure('Install Podman with your package manager, then choose Set up again.')
      }
      // `pkexec` shows the desktop's password prompt; Orsus itself never runs as root.
      const result = await this.processes.run(elevate, ['/bin/sh', '-c', manager[1]], signal)
      if (result.code !== 0 || !this.ready()) {
        this.stage = { stage: 'install-linux-engine', failed: true }
        throw this.failure(result.code === 126 || result.code === 127
          ? 'Podman was not installed because the permission was not given.'
          : 'Podman could not be installed.', result.output)
      }
    }
    return await this.ensure(signal)
  }

  async ensure(signal: AbortSignal = new AbortController().signal): Promise<string> {
    this.running ??= this.serve(AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]))
      .catch((error: unknown) => {
        // A time limit or cancellation ends the step too; the view must not show it as still running.
        this.stage = { stage: this.stage?.stage ?? 'start-engine', failed: true }
        throw error
      })
      .finally(() => { this.running = undefined })
    return await this.running
  }

  async stop(): Promise<void> {
    const service = this.service
    this.service = undefined
    if (service === undefined) return
    service.kill()
    if (service.exitCode === null && service.signalCode === null) {
      await new Promise<void>((resolve) => {
        const force = setTimeout(() => { service.kill('SIGKILL'); resolve() }, 2000)
        force.unref()
        const done = (): void => { clearTimeout(force); resolve() }
        service.once('exit', done).once('error', done)
      })
    }
    await rm(this.socketPath, { force: true })
  }

  private async serve(signal: AbortSignal): Promise<string> {
    const podman = this.processes.find('podman')
    if (podman === undefined) {
      this.stage = { stage: 'install-linux-engine', failed: true }
      throw this.failure('Agent computers need Podman or Docker. Choose “Set up” to install Podman.')
    }
    this.stage = { stage: 'start-engine' }
    if (!await this.processes.reachable(this.socketPath, signal)) {
      await mkdir(dirname(this.socketPath), { recursive: true, mode: 0o700 })
      await this.stop()
      await rm(this.socketPath, { force: true })
      const service = this.processes.start(podman, ['system', 'service', '--time=0', `unix://${this.socketPath}`])
      this.service = service
      let ended = false
      const end = (): void => { ended = true; if (this.service === service) this.service = undefined }
      service.on('error', end).on('exit', end)
      try {
        while (!await this.processes.reachable(this.socketPath, signal)) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- The process events above change it between two checks.
          if (ended) {
            this.stage = { stage: 'start-engine', failed: true }
            throw this.failure('Podman did not start. Run `podman info` in a terminal to see why.')
          }
          await delay(this.pollMs, undefined, { signal })
        }
      } catch (error) {
        await this.stop()
        throw error
      }
    }
    this.marker.write('ready')
    this.stage = undefined
    return this.socketPath
  }

  private failure(message: string, output = ''): EnvironmentError {
    const detail = output.trim().split(/\r?\n/u).at(-1)
    return new EnvironmentError(detail ? `${message} ${detail}` : message, 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker' })
  }
}
