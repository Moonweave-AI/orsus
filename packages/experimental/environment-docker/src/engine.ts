/**
 * Docker Engine API client over a Unix socket, shared by Docker, rootless Podman, OrbStack, Colima,
 * and Docker Desktop sockets. It never shells out to a CLI.
 * @module @moonweaveai/orsus-experimental-environment-docker/engine
 */

import { createReadStream } from 'node:fs'
import { Agent, request as httpRequest } from 'node:http'
import type { Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { abortErrorOf } from '@moonweaveai/orsus-experimental-environment'
import type { ExecSession } from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'
import { EngineError } from './errors.ts'
import type { ContainerState, DockerSpec, ExecOptions, ExecResult, OwnedObjects } from './types.ts'

const versionSchema = z.object({
  Version: z.string(),
  ApiVersion: z.string(),
  Arch: z.string().optional(),
  Os: z.string().optional(),
  Components: z.array(z.object({ Name: z.string() })).default([]),
  Platform: z.object({ Name: z.string() }).optional(),
})

const infoSchema = z.object({
  Name: z.string().optional(),
  OperatingSystem: z.string().optional(),
  OSType: z.string().optional(),
  Architecture: z.string().optional(),
  KernelVersion: z.string().optional(),
  NCPU: z.number().optional(),
  MemTotal: z.number().optional(),
  Driver: z.string().optional(),
  DriverStatus: z.array(z.array(z.string())).nullable().optional(),
  SecurityOptions: z.array(z.string()).optional(),
  Runtimes: z.record(z.string(), z.unknown()).optional(),
  Host: z.object({ Security: z.object({ Rootless: z.boolean().optional() }).optional() }).optional(),
})

const idSchema = z.object({ Id: z.string().min(1) })

const inspectSchema = z.object({
  Id: z.string().min(1),
  State: z.object({ Running: z.boolean(), StartedAt: z.string().optional() }),
  Config: z.object({ Labels: z.record(z.string(), z.string()).nullable().optional() }),
})

const statsSchema = z.object({
  memory_stats: z.object({
    usage: z.number().optional(),
    limit: z.number().optional(),
    stats: z.object({ inactive_file: z.number().optional(), cache: z.number().optional() }).optional(),
  }),
  cpu_stats: z.object({
    cpu_usage: z.object({
      total_usage: z.number(),
      percpu_usage: z.array(z.number()).optional(),
    }),
    system_cpu_usage: z.number().optional(),
    online_cpus: z.number().optional(),
  }),
  precpu_stats: z.object({
    cpu_usage: z.object({ total_usage: z.number().optional() }).optional(),
    system_cpu_usage: z.number().optional(),
  }).optional(),
  pids_stats: z.object({ current: z.number().optional() }).optional(),
  storage_stats: z.object({ size_rw: z.number().optional() }).optional(),
})

const waitSchema = z.object({
  StatusCode: z.number().int(),
  Error: z.object({ Message: z.string().optional() }).nullable().optional(),
})

const execInspectSchema = z.object({ Running: z.boolean(), ExitCode: z.number().nullable() })
const volumeListSchema = z.object({ Volumes: z.array(z.object({ Name: z.string() })).nullable() })
const networkListSchema = z.array(z.object({ Name: z.string() }))
const networkSubnetsSchema = z.array(z.object({
  IPAM: z.object({ Config: z.array(z.object({ Subnet: z.string().optional() })).nullable().optional() }).nullable().optional(),
}))
const containerListSchema = z.array(z.object({ Names: z.array(z.string()) }))
const pullLineSchema = z.object({ error: z.string().optional() })

/** Exec session of an Engine exec, which keeps the exec's Engine id to ask whether its process stopped. */
export interface EngineExecSession extends ExecSession {
  /** Engine id of the exec, as `/exec/<id>/json` names it. */
  readonly execId: string
}

/** Parsed `/version` document. */
export type EngineVersion = z.infer<typeof versionSchema>
/** Parsed `/info` document. */
export type EngineInfo = z.infer<typeof infoSchema>

/** Largest multiplexed-stream frame accepted from the Engine, in bytes. */
export const MAX_STREAM_FRAME_BYTES = 64 * 1024 * 1024

/** First and longest pause between two questions whether an exec has ended, in milliseconds. */
const EXEC_POLL_MS = { first: 25, longest: 400 } as const

/** Characters of an exec's standard error kept for failure reports. */
const MAX_DIAGNOSTIC_CHARS = 2048

/** Wire stream a multiplexed frame belongs to. */
export type FrameStream = 'stdout' | 'stderr'

/** Incremental decoder of the Engine's multiplexed attach stream (8-byte header, then payload). */
export class FrameParser {
  private buffer: Buffer = Buffer.alloc(0)

  /**
   * Feed received bytes and emit every complete frame.
   * @param chunk - bytes read from the stream, split at any position.
   * @param onFrame - receives each complete frame's stream and payload.
   * @returns an EngineError `protocol` when a frame announces more than {@link MAX_STREAM_FRAME_BYTES}; the stream is unusable afterwards.
   */
  push(chunk: Buffer, onFrame: (stream: FrameStream, payload: Buffer) => void): EngineError | undefined {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 8) {
      const size = this.buffer.readUInt32BE(4)
      if (size > MAX_STREAM_FRAME_BYTES) return new EngineError('read exec stream', 'protocol')
      if (this.buffer.length < 8 + size) return undefined
      const stream: FrameStream = this.buffer[0] === 1 ? 'stdout' : 'stderr'
      const payload = this.buffer.subarray(8, 8 + size)
      this.buffer = this.buffer.subarray(8 + size)
      onFrame(stream, payload)
    }
    return undefined
  }
}

interface RequestOptions {
  readonly query?: Readonly<Record<string, string>> | undefined
  readonly body?: unknown
  readonly archive?: string
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  /** Send the request without an API version prefix; only `/version`, which every Engine answers, may. */
  readonly unversioned?: boolean | undefined
  /** Statuses that are not failures; defaults to 200, 201, and 204. */
  readonly ok?: readonly number[] | undefined
}

interface RawResponse {
  readonly status: number
  readonly body: Buffer
}

const DEFAULT_OK: readonly number[] = [200, 201, 204]

/** Point-in-time container resource metrics parsed from `GET /containers/<id>/stats?stream=false`. */
export interface ContainerUsageMetrics {
  /** Working-set memory usage in bytes (total usage minus inactive file cache). */
  readonly memoryBytes: number
  /** Cumulative CPU time in nanoseconds. */
  readonly cpuNanoseconds: number
  /** Configured memory limit in bytes, when reported by the Engine. */
  readonly memoryLimitBytes?: number | undefined
  /** Instantaneous CPU percentage across available cores, when `precpu_stats` is reported. */
  readonly cpuPercent?: number | undefined
  /** Active process count inside the container, when reported by `pids_stats`. */
  readonly pids?: number | undefined
  /** Container writable layer disk usage in bytes, when reported by `storage_stats`. */
  readonly diskBytes?: number | undefined
}

/** HTTP client of one Engine socket. Each request opens its own connection, so the client holds no sockets between calls. */
export class EngineClient {
  private negotiated: Promise<string> | undefined
  private activeSocketPath: string
  /** Requests share connections: on Windows each new one starts a `wsl.exe`. */
  private agent: Agent

  /**
   * @param spec - socket path, API version, request deadline, and how long an unused connection stays open (until
   *   {@link close} when absent). An empty `apiVersion` speaks the Engine's own newest version, read from its
   *   unversioned `/version` document at the first versioned request.
   */
  constructor(private readonly spec: Pick<DockerSpec, 'socketPath' | 'apiVersion' | 'requestTimeoutMs'>
    & Partial<Pick<DockerSpec, 'connectionIdleMs'>>) {
    this.activeSocketPath = spec.socketPath
    this.agent = this.newAgent()
  }

  private newAgent(): Agent {
    const { connectionIdleMs } = this.spec
    return new Agent({ keepAlive: true, ...(connectionIdleMs === undefined ? {} : { timeout: connectionIdleMs }) })
  }

  /** Close the connections kept for later requests; a later request opens a new one. */
  close(): void {
    this.agent.destroy()
    this.agent = this.newAgent()
  }

  /** Active Engine Unix socket or Windows named pipe path (empty until discovered). */
  get socketPath(): string {
    return this.activeSocketPath
  }

  /**
   * Switch the active Engine socket path (used after dynamic socket discovery) and clear cached API version negotiation.
   * @param socketPath - discovered absolute Unix socket path or Windows named pipe.
   */
  setSocketPath(socketPath: string): void {
    if (this.activeSocketPath === socketPath) return
    this.activeSocketPath = socketPath
    this.negotiated = undefined
    this.close()
  }

  /**
   * Check whether the Engine socket answers `GET /_ping`.
   * @param signal - cancels the request.
   * @param timeoutMs - optional per-call deadline overriding `requestTimeoutMs`.
   * @returns `true` when the Engine answered `200 OK`.
   */
  async ping(signal?: AbortSignal, timeoutMs?: number): Promise<boolean> {
    const response = await this.call('ping engine', 'GET', '/_ping', { signal, timeoutMs, unversioned: true })
    return response.status === 200
  }

  /**
   * Read the Engine's version document.
   * @param signal - cancels the request.
   * @param timeoutMs - optional per-call deadline overriding `requestTimeoutMs`.
   * @returns the parsed document.
   */
  async version(signal?: AbortSignal, timeoutMs?: number): Promise<EngineVersion> {
    return this.parse('read version', await this.call('read version', 'GET', '/version', { signal, timeoutMs, unversioned: true }), versionSchema)
  }

  /**
   * Read the Engine's system information.
   * @param signal - cancels the request.
   * @param timeoutMs - optional per-call deadline overriding `requestTimeoutMs`.
   * @returns the parsed document.
   */
  async info(signal?: AbortSignal, timeoutMs?: number): Promise<EngineInfo> {
    return this.parse('read info', await this.call('read info', 'GET', '/info', { signal, timeoutMs }), infoSchema)
  }

  /**
   * Test whether an image is present locally.
   * @param ref - image reference.
   * @param signal - cancels the request.
   * @returns `true` when present.
   */
  async hasImage(ref: string, signal?: AbortSignal): Promise<boolean> {
    return (await this.call('inspect image', 'GET', `/images/${ref}/json`, { signal, ok: [200, 404] })).status === 200
  }

  /**
   * Pull an image and wait for the pull to finish.
   * @param ref - digest-pinned image reference.
   * @param platform - platform to pull; empty selects the Engine's own.
   * @param timeoutMs - deadline for the whole pull.
   * @param signal - cancels the pull.
   * @throws EngineError `api` when the registry or Engine reports a pull error in the progress stream.
   */
  async pullImage(ref: string, platform: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const query: Record<string, string> = { fromImage: ref }
    if (platform !== '') query.platform = platform
    const response = await this.call('pull image', 'POST', '/images/create', { query, signal, timeoutMs })
    this.checkImageProgress('pull image', response)
  }

  /**
   * Stream a verified Docker save archive into the selected local engine.
   * @param archive - Archive path supplied by the packaged image resolver.
   * @param timeoutMs - Overall deadline for the import.
   * @param signal - Cancels the request and closes the file.
   */
  async loadImage(archive: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const response = await this.call('load image', 'POST', '/images/load', { archive, query: { quiet: '1' }, signal, timeoutMs })
    this.checkImageProgress('load image', response)
  }

  private checkImageProgress(operation: string, response: RawResponse): void {
    for (const line of response.body.toString('utf8').split('\n')) {
      const parsed = pullLineSchema.safeParse(parseJson(line))
      if (parsed.success && parsed.data.error !== undefined) {
        throw new EngineError(operation, 'api', { status: 500, detail: parsed.data.error })
      }
    }
  }

  /**
   * Create an internal bridge network: containers on it have no route to the Host network or the internet.
   * @param name - network name.
   * @param labels - labels to set.
   * @param subnet - IPv4 subnet of the network in CIDR notation.
   * @param signal - cancels the request.
   */
  async createInternalNetwork(name: string, labels: Readonly<Record<string, string>>, subnet: string, signal?: AbortSignal): Promise<void> {
    await this.call('create network', 'POST', '/networks/create', {
      body: {
        Name: name,
        Driver: 'bridge',
        Internal: true,
        Attachable: false,
        EnableIPv6: false,
        CheckDuplicate: true,
        IPAM: { Config: [{ Subnet: subnet }] },
        Labels: labels,
      },
      signal,
    })
  }

  /**
   * List the subnets of every network on the Engine, whoever created it.
   * @param signal - cancels the request.
   * @returns subnets as the Engine writes them, IPv4 and IPv6 alike.
   */
  async listNetworkSubnets(signal?: AbortSignal): Promise<readonly string[]> {
    const response = await this.call('list networks', 'GET', '/networks', { signal })
    return this.parse('list networks', response, networkSubnetsSchema)
      .flatMap(network => network.IPAM?.Config ?? [])
      .flatMap(entry => entry.Subnet ?? [])
  }

  /**
   * Remove a network; an absent network is already removed.
   * @param name - network name.
   * @param signal - cancels the request.
   */
  async removeNetwork(name: string, signal?: AbortSignal): Promise<void> {
    await this.call('remove network', 'DELETE', `/networks/${name}`, { signal, ok: [204, 404] })
  }

  /**
   * Create a named local volume.
   * @param name - volume name.
   * @param labels - labels to set.
   * @param signal - cancels the request.
   */
  async createVolume(name: string, labels: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<void> {
    await this.call('create volume', 'POST', '/volumes/create', { body: { Name: name, Driver: 'local', Labels: labels }, signal })
  }

  /**
   * Remove a volume; an absent volume is already removed.
   * @param name - volume name.
   * @param signal - cancels the request.
   */
  async removeVolume(name: string, signal?: AbortSignal): Promise<void> {
    await this.call('remove volume', 'DELETE', `/volumes/${name}`, { signal, ok: [204, 404] })
  }

  /**
   * Create a container.
   * @param name - container name.
   * @param body - Engine create-container document.
   * @param platform - platform to create for; empty selects the Engine's own.
   * @param signal - cancels the request.
   * @returns the Engine container id.
   */
  async createContainer(name: string, body: unknown, platform: string, signal?: AbortSignal): Promise<string> {
    const query: Record<string, string> = { name }
    if (platform !== '') query.platform = platform
    return this.parse('create container', await this.call('create container', 'POST', '/containers/create', { query, body, signal }), idSchema).Id
  }

  /**
   * Read a container's state and labels.
   * @param name - container name.
   * @param signal - cancels the request.
   * @returns the state, or `undefined` when the container does not exist.
   */
  async inspectContainer(name: string, signal?: AbortSignal): Promise<ContainerState | undefined> {
    const response = await this.call('inspect container', 'GET', `/containers/${name}/json`, { signal, ok: [200, 404] })
    if (response.status === 404) return undefined
    const parsed = this.parse('inspect container', response, inspectSchema)
    const startedAt = Date.parse(parsed.State.StartedAt ?? '')
    // A container that never started reports the zero time `0001-01-01`, which is negative in epoch milliseconds.
    return {
      id: parsed.Id,
      running: parsed.State.Running,
      labels: parsed.Config.Labels ?? {},
      startedAt: startedAt > 0 ? startedAt : undefined,
    }
  }

  /**
   * Start a container; a running container stays running.
   * @param name - container name.
   * @param signal - cancels the request.
   */
  async startContainer(name: string, signal?: AbortSignal): Promise<void> {
    await this.call('start container', 'POST', `/containers/${name}/start`, { signal, ok: [204, 304] })
  }

  /**
   * Stop a container, killing it after the grace period; a stopped or absent container is already stopped.
   * @param name - container name.
   * @param graceSeconds - seconds before the kill.
   * @param signal - cancels the request.
   */
  async stopContainer(name: string, graceSeconds: number, signal?: AbortSignal): Promise<void> {
    await this.call('stop container', 'POST', `/containers/${name}/stop`, {
      query: { t: String(graceSeconds) },
      signal,
      ok: [204, 304, 404],
      timeoutMs: this.spec.requestTimeoutMs + graceSeconds * 1000,
    })
  }

  /**
   * Remove a container and its anonymous volumes; an absent container is already removed.
   * @param name - container name.
   * @param signal - cancels the request.
   */
  async removeContainer(name: string, signal?: AbortSignal): Promise<void> {
    await this.call('remove container', 'DELETE', `/containers/${name}`, { query: { force: 'true', v: 'true' }, signal, ok: [204, 404] })
  }

  /**
   * Rename an existing container.
   * @param name - current container name or id.
   * @param newName - replacement container name.
   * @param signal - cancels the request.
   */
  async renameContainer(name: string, newName: string, signal?: AbortSignal): Promise<void> {
    await this.call('rename container', 'POST', `/containers/${name}/rename`, { query: { name: newName }, signal, ok: [204] })
  }

  /**
   * Commit a container's root/overlay filesystem into a local image (`POST /commit`).
   * @param container - container name or id to snapshot.
   * @param repo - target image repository name.
   * @param tag - target image tag.
   * @param comment - optional human-readable commit label.
   * @param signal - cancels the commit request.
   * @returns the committed image id returned by the Engine.
   */
  async commitContainer(
    container: string,
    repo: string,
    tag: string,
    comment?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const query: Record<string, string> = { container, repo, tag }
    if (comment !== undefined && comment !== '') query.comment = comment
    const response = await this.call('commit container', 'POST', '/commit', { query, body: {}, signal })
    return this.parse('commit container', response, idSchema).Id
  }

  /**
   * Wait until a container exits (`POST /containers/<name>/wait`) and return its exit status code.
   * @param name - container name or id.
   * @param signal - cancels waiting.
   * @returns process exit status code.
   * @throws EngineError when the Engine reports a wait error.
   */
  async waitContainer(name: string, signal?: AbortSignal): Promise<number> {
    const response = await this.call('wait container', 'POST', `/containers/${name}/wait`, { signal })
    const parsed = this.parse('wait container', response, waitSchema)
    if (parsed.Error?.Message !== undefined && parsed.Error.Message !== '') {
      throw new EngineError('wait container', 'api', { status: 500, detail: parsed.Error.Message })
    }
    return parsed.StatusCode
  }

  /**
   * Sample a running container's resource usage (`GET /containers/<name>/stats?stream=false`).
   * @param name - container name.
   * @param signal - cancels the request.
   * @returns working-set memory, cumulative CPU nanoseconds, and optional CPU %, memory limit, PIDs, and disk usage.
   */
  async containerUsage(name: string, signal?: AbortSignal): Promise<ContainerUsageMetrics> {
    const response = await this.call('read container stats', 'GET', `/containers/${name}/stats`, { query: { stream: 'false' }, signal })
    const parsed = this.parse('read container stats', response, statsSchema)
    const cache = parsed.memory_stats.stats?.inactive_file ?? parsed.memory_stats.stats?.cache ?? 0
    const memoryBytes = Math.max(0, (parsed.memory_stats.usage ?? 0) - cache)
    const cpuNanoseconds = parsed.cpu_stats.cpu_usage.total_usage
    const prevTotal = parsed.precpu_stats?.cpu_usage?.total_usage
    const curSys = parsed.cpu_stats.system_cpu_usage
    const prevSys = parsed.precpu_stats?.system_cpu_usage
    let cpuPercent: number | undefined
    if (prevTotal !== undefined && curSys !== undefined && prevSys !== undefined) {
      const cpuDelta = cpuNanoseconds - prevTotal
      const systemDelta = curSys - prevSys
      const onlineCpus = parsed.cpu_stats.online_cpus ?? parsed.cpu_stats.cpu_usage.percpu_usage?.length ?? 1
      cpuPercent = systemDelta > 0 && cpuDelta >= 0
        ? Number(((cpuDelta / systemDelta) * onlineCpus * 100).toFixed(2))
        : 0
    }
    const memoryLimitBytes = parsed.memory_stats.limit
    const pids = parsed.pids_stats?.current
    const diskBytes = parsed.storage_stats?.size_rw
    return {
      memoryBytes,
      cpuNanoseconds,
      ...(memoryLimitBytes === undefined ? {} : { memoryLimitBytes }),
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
      ...(pids === undefined ? {} : { pids }),
      ...(diskBytes === undefined ? {} : { diskBytes }),
    }
  }

  /**
   * List the containers, networks, and volumes labeled with a name prefix.
   * @param prefix - `orsus.prefix` label value.
   * @param signal - cancels the requests.
   * @returns object names sorted within each kind.
   */
  async listOwned(prefix: string, signal?: AbortSignal): Promise<OwnedObjects> {
    const filters = JSON.stringify({ label: [`orsus.prefix=${prefix}`] })
    const [containers, networks, volumes] = await Promise.all([
      this.call('list containers', 'GET', '/containers/json', { query: { all: 'true', filters }, signal }),
      this.call('list networks', 'GET', '/networks', { query: { filters }, signal }),
      this.call('list volumes', 'GET', '/volumes', { query: { filters }, signal }),
    ])
    return {
      containers: this.parse('list containers', containers, containerListSchema).flatMap(entry => entry.Names.map(name => name.replace(/^\//u, ''))).sort(),
      networks: this.parse('list networks', networks, networkListSchema).map(entry => entry.Name).sort(),
      volumes: (this.parse('list volumes', volumes, volumeListSchema).Volumes ?? []).map(entry => entry.Name).sort(),
    }
  }

  /**
   * List the names of volumes carrying a label.
   * @param label - `key=value` label filter.
   * @param signal - cancels the request.
   * @returns volume names.
   */
  async listVolumesByLabel(label: string, signal?: AbortSignal): Promise<readonly string[]> {
    const response = await this.call('list volumes', 'GET', '/volumes', { query: { filters: JSON.stringify({ label: [label] }) }, signal })
    return (this.parse('list volumes', response, volumeListSchema).Volumes ?? []).map(entry => entry.Name)
  }

  /**
   * Run a command to completion inside a running container and capture its output. The command may take as long as it
   * needs; only the requests around it have a deadline.
   * @param container - container name.
   * @param command - program and arguments, run without a shell.
   * @param options - user, working directory, environment, and cancellation.
   * @returns exit status and decoded output.
   * @throws EngineError when the Engine rejects the exec or never reports it finished.
   */
  async exec(container: string, command: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
    const id = await this.createExec(container, command, options, false)
    const response = await this.call('start exec', 'POST', `/exec/${id}/start`, { body: { Detach: false, Tty: false }, signal: options.signal, timeoutMs: 0 })
    const parser = new FrameParser()
    const out: Buffer[] = []
    const err: Buffer[] = []
    const malformed = parser.push(response.body, (stream, payload) => { (stream === 'stdout' ? out : err).push(payload) })
    if (malformed !== undefined) throw malformed
    return { exitCode: await this.awaitExit(id, options.signal), stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }
  }

  /**
   * Start a command inside a running container with stdin and stdout attached and no TTY.
   * @param container - container name.
   * @param command - program and arguments, run without a shell.
   * @param options - user, working directory, and environment.
   * @param signal - cancels opening only; the session never observes it afterwards.
   * @returns a session whose `input` carries the command's stdout, `output` its stdin, and `exited` settles when the stream closes.
   *   `terminate()` ends stdin and closes the connection; the Engine API has no exec kill and does not stop a process that
   *   ignores stdin EOF, so {@link EngineClient.stopExec} ends such a process through the container.
   * @throws EngineError when the Engine does not upgrade the connection to a raw stream.
   */
  async openExecSession(
    container: string,
    command: readonly string[],
    options: ExecOptions,
    signal: AbortSignal,
  ): Promise<EngineExecSession> {
    const id = await this.createExec(container, command, { ...options, signal }, true)
    const version = await this.apiVersion(signal)
    const payload = Buffer.from(JSON.stringify({ Detach: false, Tty: false }))
    const { socket, head } = await new Promise<{ socket: Socket; head: Buffer }>((resolve, reject) => {
      if (this.activeSocketPath === '') {
        reject(new EngineError('start exec', 'unreachable'))
        return
      }
      const deadline = AbortSignal.timeout(this.spec.requestTimeoutMs)
      const request = httpRequest({
        socketPath: this.activeSocketPath,
        path: this.path(version, `/exec/${id}/start`),
        method: 'POST',
        agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, Connection: 'Upgrade', Upgrade: 'tcp' },
      })
      let cancelled: Error | undefined
      const stop = (): void => {
        cancelled = deadline.aborted ? new EngineError('start exec', 'timeout') : abortErrorOf(signal)
        request.destroy(cancelled)
      }
      const cleanup = (): void => {
        signal.removeEventListener('abort', stop)
        deadline.removeEventListener('abort', stop)
      }
      signal.addEventListener('abort', stop, { once: true })
      deadline.addEventListener('abort', stop, { once: true })
      request.once('upgrade', (_response, upgraded, rest) => {
        cleanup()
        resolve({ socket: upgraded, head: rest })
      })
      request.once('response', (response) => {
        cleanup()
        response.resume()
        reject(new EngineError('start exec', 'api', { status: Number(response.statusCode) }))
      })
      request.once('error', (error: Error) => {
        cleanup()
        reject(cancelled ?? new EngineError('start exec', 'unreachable', { cause: error }))
      })
      request.end(payload)
    })
    return { ...sessionOf(socket, head), execId: id }
  }

  /**
   * Make sure the process of an exec has stopped: wait up to `lingerMs` for it to stop by itself, then run `reap` in the
   * container, which must end that process, and wait up to the request deadline.
   * @param container - container name.
   * @param session - session of the exec to stop.
   * @param reap - command run in the container to end the exec's process; `undefined` only waits.
   * @param lingerMs - milliseconds the process gets to stop by itself.
   * @returns `true` when the Engine reports the exec stopped, `false` when it is still running.
   * @throws EngineError when an Engine request fails.
   */
  async stopExec(
    container: string,
    session: EngineExecSession,
    reap: readonly string[] | undefined,
    lingerMs: number,
  ): Promise<boolean> {
    if (await this.awaitExecStopped(session.execId, lingerMs)) return true
    if (reap === undefined) return false
    await this.exec(container, reap)
    return this.awaitExecStopped(session.execId, this.spec.requestTimeoutMs)
  }

  private async awaitExecStopped(id: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (let pause: number = EXEC_POLL_MS.first; ; pause = Math.min(2 * pause, EXEC_POLL_MS.longest)) {
      const state = this.parse('inspect exec', await this.call('inspect exec', 'GET', `/exec/${id}/json`, {}), execInspectSchema)
      if (!state.Running) return true
      const left = deadline - Date.now()
      if (left <= 0) return false
      await sleep(Math.min(pause, left))
    }
  }

  private async createExec(container: string, command: readonly string[], options: ExecOptions, stdin: boolean): Promise<string> {
    const body = {
      AttachStdin: stdin,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Cmd: command,
      ...(options.env === undefined ? {} : { Env: options.env }),
      ...(options.user === undefined ? {} : { User: options.user }),
      ...(options.workingDir === undefined ? {} : { WorkingDir: options.workingDir }),
    }
    return this.parse('create exec', await this.call('create exec', 'POST', `/containers/${container}/exec`, { body, signal: options.signal }), idSchema).Id
  }

  private async awaitExit(id: string, signal: AbortSignal | undefined): Promise<number> {
    const deadline = AbortSignal.timeout(this.spec.requestTimeoutMs)
    const until = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
    for (let pause: number = EXEC_POLL_MS.first; ; pause = Math.min(2 * pause, EXEC_POLL_MS.longest)) {
      const state = this.parse('inspect exec', await this.call('inspect exec', 'GET', `/exec/${id}/json`, { signal: until }), execInspectSchema)
      if (!state.Running) {
        if (state.ExitCode === null) throw new EngineError('inspect exec', 'protocol')
        return state.ExitCode
      }
      await sleep(pause, undefined, { signal: until })
    }
  }

  private path(version: string | undefined, path: string, query?: Readonly<Record<string, string>>): string {
    const search = query === undefined ? '' : `?${new URLSearchParams(query).toString()}`
    return `${version === undefined ? '' : `/v${version}`}${path}${search}`
  }

  /** The configured API version, or the Engine's own newest version negotiated once from `/version`. */
  private apiVersion(signal?: AbortSignal, timeoutMs?: number): Promise<string> {
    if (this.spec.apiVersion !== '') return Promise.resolve(this.spec.apiVersion)
    // A failed negotiation is not cached: the next request reads `/version` again.
    this.negotiated ??= this.version(signal, timeoutMs).then(
      version => version.ApiVersion,
      (error: unknown) => {
        this.negotiated = undefined
        throw error
      },
    )
    return this.negotiated
  }

  private parse<T>(operation: string, response: RawResponse, schema: z.ZodType<T>): T {
    const parsed = schema.safeParse(parseJson(response.body.toString('utf8')))
    if (!parsed.success) throw new EngineError(operation, 'protocol', { cause: parsed.error })
    return parsed.data
  }

  private async call(operation: string, method: string, path: string, options: RequestOptions = {}): Promise<RawResponse> {
    if (this.activeSocketPath === '') {
      throw new EngineError(operation, 'unreachable')
    }
    const limit = options.timeoutMs ?? this.spec.requestTimeoutMs
    const timeout = limit === 0 ? new AbortController().signal : AbortSignal.timeout(limit)
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body))
    const version = options.unversioned === true ? undefined
      : await this.apiVersion(options.signal, limit === 0 ? undefined : options.timeoutMs)
    let response: RawResponse
    try {
      response = await new Promise<RawResponse>((resolve, reject) => {
        const send = (agent: Agent | false): void => {
          let answered = false
          const request = httpRequest({
            socketPath: this.activeSocketPath,
            path: this.path(version, path, options.query),
            method,
            signal,
            agent,
            headers: options.archive !== undefined ? { 'Content-Type': 'application/x-tar' }
              : payload === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': payload.length },
          }, (incoming) => {
            answered = true
            const chunks: Buffer[] = []
            incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
            incoming.once('end', () => { resolve({ status: Number(incoming.statusCode), body: Buffer.concat(chunks) }) })
            incoming.once('error', reject)
          })
          request.once('error', (error) => {
            // The Engine may close a kept connection just as it is used again; it has not read the request then.
            if (request.reusedSocket && !answered && !signal.aborted) send(false)
            else reject(error)
          })
          if (options.archive === undefined) request.end(payload)
          else {
            const file = createReadStream(options.archive, { signal })
            file.once('error', (error) => { request.destroy(error) })
            request.once('close', () => { file.destroy() })
            file.pipe(request)
          }
        }
        // An upload gets a connection of its own: its stream cannot be sent twice.
        send(options.archive === undefined ? this.agent : false)
      })
    } catch (error: unknown) {
      if (options.signal?.aborted === true) throw abortErrorOf(options.signal)
      throw new EngineError(operation, timeout.aborted ? 'timeout' : 'unreachable', { cause: error })
    }
    if (!(options.ok ?? DEFAULT_OK).includes(response.status)) {
      throw new EngineError(operation, 'api', { status: response.status, detail: messageOf(response.body) })
    }
    return response
  }
}

/** Parse JSON; text that is not JSON becomes `undefined`, which no response schema accepts. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_syntaxError: unknown) {
    // JSON.parse throws only SyntaxError; text that is not JSON carries no value.
    return undefined
  }
}

function messageOf(body: Buffer): string {
  const parsed = z.object({ message: z.string() }).safeParse(parseJson(body.toString('utf8')))
  return parsed.success ? parsed.data.message : body.toString('utf8')
}

/** Wrap an upgraded raw-stream socket as a helper exec session. */
function sessionOf(socket: Socket, head: Buffer): ExecSession {
  let diagnostic = ''
  const input = new PassThrough()
  const output = new PassThrough()
  const parser = new FrameParser()
  const closed = Promise.withResolvers<void>()
  const feed = (chunk: Buffer): void => {
    const malformed = parser.push(chunk, (stream, payload) => {
      if (stream === 'stderr') diagnostic = (diagnostic + payload.toString('utf8')).slice(-MAX_DIAGNOSTIC_CHARS)
      if (stream === 'stdout' && !input.write(payload)) {
        socket.pause()
        input.once('drain', () => { socket.resume() })
      }
    })
    if (malformed !== undefined) socket.destroy(malformed)
  }
  if (head.length > 0) feed(head)
  socket.on('data', feed)
  socket.once('end', () => { input.end() })
  // The close event below reports every socket failure; the error event itself carries nothing more.
  socket.on('error', () => undefined)
  socket.once('close', () => {
    input.end()
    output.destroy()
    closed.resolve()
  })
  output.pipe(socket)
  return {
    input,
    output,
    exited: closed.promise,
    diagnostic: () => diagnostic,
    terminate: async () => {
      output.end()
      socket.destroy()
      await closed.promise
    },
  }
}
