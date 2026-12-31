/** In-memory Engine API server on a Unix socket owned by the test; `close()` removes the socket and every connection. */
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { join } from 'node:path'

export interface FakeRequest {
  readonly method: string
  readonly path: string
  /** API version prefix of the request, such as `/v1.44`; empty when the request had none. */
  readonly prefix: string
  readonly query: URLSearchParams
  body: unknown
}

export interface FakeContainer {
  readonly id: string
  readonly name: string
  readonly body: Record<string, unknown>
  readonly labels: Record<string, string>
  running: boolean
  /** ISO time of the latest start; the Engine's zero time before the first start. */
  startedAt: string
}

export interface FakeExec {
  readonly container: string
  readonly cmd: readonly string[]
  readonly body: Record<string, unknown>
}

export interface ExecOutcome {
  readonly stdout?: string
  readonly stderr?: string
  /** Replaces the framed output with these exact bytes. */
  readonly raw?: Buffer
  readonly exitCode: number
}

/** Makes matching requests fail with `status`, or never answer when `hang` is set. */
export interface FailureRule {
  readonly match: (request: FakeRequest) => boolean
  readonly status: number
  readonly message?: string
  /** Raw (non-JSON) response body. */
  readonly body?: string
  readonly hang?: boolean
  /** Closes the connection without answering. */
  readonly destroy?: boolean
  readonly once?: boolean
}

export const HELPER_HASH = 'a'.repeat(64)

export function frame(stream: 'stdout' | 'stderr', text: string | Buffer): Buffer {
  const payload = typeof text === 'string' ? Buffer.from(text) : text
  const header = Buffer.alloc(8)
  header[0] = stream === 'stdout' ? 1 : 2
  header.writeUInt32BE(payload.length, 4)
  return Buffer.concat([header, payload])
}

export interface FakeCommit {
  readonly container: string
  readonly repo: string
  readonly tag: string
  readonly comment: string | undefined
  readonly imageId: string
}

export class FakeEngine {
  readonly containers = new Map<string, FakeContainer>()
  readonly networks = new Map<string, { labels: Record<string, string>; body: Record<string, unknown> }>()
  readonly volumes = new Map<string, { labels: Record<string, string> }>()
  readonly images = new Set<string>()
  readonly commits: FakeCommit[] = []
  readonly pulls: string[] = []
  readonly requests: FakeRequest[] = []
  readonly execs = new Map<string, FakeExec>()
  readonly rules: FailureRule[] = []
  /** Optional callback invoked when a container starts (used to simulate volume tar archive/restore helpers). */
  onContainerStart: ((container: FakeContainer) => void) | undefined
  /** Exit code returned by `POST /containers/:name/wait`; defaults to `0`. */
  waitExitCode: (container: FakeContainer) => number = () => 0
  version: Record<string, unknown> = {
    Version: '27.1.0',
    ApiVersion: '1.46',
    Components: [{ Name: 'Engine' }],
    Platform: { Name: 'Docker Engine - Community' },
  }
  info: Record<string, unknown> = { Name: 'host', OperatingSystem: 'Debian', SecurityOptions: ['name=seccomp,profile=builtin'], Runtimes: { runc: {} } }
  /** Lines appended to the pull stream. */
  pullLines: string[] = []
  loadedImage: string | undefined
  /** Plain execs do not record an exit status, so inspect reports a finished exec with `ExitCode: null`. */
  forgetExitCodes = false
  /** Inspect answers `Running: true` this many times before reporting the exec finished. */
  execRunningPolls = 0
  /** Ids of execs that inspect always reports running, as a process that ignores stdin EOF is. */
  readonly stuckExecs = new Set<string>()
  /** Time the Engine reports for a container start. */
  startClock: () => Date = () => new Date()
  /** Memory and CPU reported by the stats endpoint. */
  stats: Record<string, unknown> = {
    memory_stats: { usage: 300 * 1024 * 1024, stats: { inactive_file: 100 * 1024 * 1024 } },
    cpu_stats: { cpu_usage: { total_usage: 2_500_000_000 } },
  }
  /** Replaces the default exec behavior (the helper integrity file) for plain execs. */
  execOutcome: (exec: FakeExec) => ExecOutcome = exec => (
    exec.cmd[0] === 'cat' ? { stdout: `${HELPER_HASH}\n`, exitCode: 0 } : { stdout: '', exitCode: 0 }
  )
  /** Handles the upgraded stream of an interactive exec; default echoes stdin back as stdout frames. */
  session: (socket: Socket, exec: FakeExec, head: Buffer) => void = (socket) => {
    socket.on('data', (chunk: Buffer) => socket.write(frame('stdout', chunk)))
    socket.on('end', () => socket.end())
  }
  /** Rejects an upgrade request with this status instead of answering 101. */
  upgradeStatus: number | undefined
  /** Bytes sent in the same write as the 101 headers. */
  upgradeBanner: Buffer | undefined
  private nextId = 1
  private readonly exitCodes = new Map<string, number>()
  private readonly inspections = new Map<string, number>()
  private readonly connections = new Set<Socket>()
  /** Connections opened so far. */
  accepted = 0
  /** Time a plain exec takes before it answers. */
  execDelayMs = 0

  private constructor(
    readonly socketPath: string,
    private readonly directory: string | undefined,
    private readonly server: Server,
  ) {}

  static async start(customSocketPath?: string): Promise<FakeEngine> {
    // Unix socket paths are limited to about 100 bytes, so avoid the long macOS temp root.
    const directory = customSocketPath === undefined ? await mkdtemp('/tmp/orsus-docker-') : undefined
    const socketPath = customSocketPath ?? join(directory as string, 'engine.sock')
    const server = createServer()
    const engine = new FakeEngine(socketPath, directory, server)
    server.on('connection', (socket) => {
      engine.accepted++
      engine.connections.add(socket)
      socket.once('close', () => { engine.connections.delete(socket) })
    })
    server.on('request', (request, response) => { void engine.handle(request, response) })
    server.on('upgrade', (request, socket, head) => { void engine.upgrade(request, socket as Socket, head) })
    await new Promise<void>((resolve) => { server.listen(socketPath, resolve) })
    return engine
  }

  async close(): Promise<void> {
    this.server.closeAllConnections()
    for (const socket of this.connections) socket.destroy()
    await new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
    if (this.directory !== undefined) {
      await rm(this.directory, { recursive: true, force: true })
    } else {
      await rm(this.socketPath, { force: true })
    }
  }

  requestsMatching(method: string, pattern: RegExp): FakeRequest[] {
    return this.requests.filter(request => request.method === method && pattern.test(request.path))
  }

  private async read(request: IncomingMessage): Promise<FakeRequest> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const url = new URL(request.url ?? '/', 'http://engine')
    const text = Buffer.concat(chunks).toString('utf8')
    const fake: FakeRequest = {
      method: request.method ?? 'GET',
      path: url.pathname.replace(/^\/v\d+\.\d+/u, ''),
      prefix: /^\/v\d+\.\d+/u.exec(url.pathname)?.[0] ?? '',
      query: url.searchParams,
      body: text === '' ? undefined : JSON.parse(text),
    }
    this.requests.push(fake)
    return fake
  }

  private failure(request: FakeRequest): FailureRule | undefined {
    const index = this.rules.findIndex(rule => rule.match(request))
    if (index < 0) return undefined
    const rule = this.rules[index] as FailureRule
    if (rule.once === true) this.rules.splice(index, 1)
    return rule
  }

  /**
   * Read the body of an upgrade request. Later Node versions deliver it with the request; Node 24 leaves it in `head`
   * and on the socket, in front of the upgraded stream.
   */
  private async upgradeBody(incoming: IncomingMessage, request: FakeRequest, socket: Socket, head: Buffer): Promise<Buffer> {
    const length = Number(incoming.headers['content-length'] ?? 0)
    if (request.body !== undefined || length === 0) return head
    let bytes = head
    while (bytes.length < length) {
      const [chunk] = await once(socket, 'data') as [Buffer]
      bytes = Buffer.concat([bytes, chunk])
    }
    request.body = JSON.parse(bytes.subarray(0, length).toString('utf8'))
    return bytes.subarray(length)
  }

  private async upgrade(incoming: IncomingMessage, socket: Socket, received: Buffer): Promise<void> {
    const request = await this.read(incoming)
    const head = await this.upgradeBody(incoming, request, socket, received)
    const match = /^\/exec\/([^/]+)\/start$/u.exec(request.path)
    const exec = this.execs.get(match?.[1] ?? '')
    const rule = this.failure(request)
    if (rule?.hang === true) return
    if (rule?.destroy === true) {
      socket.destroy()
      return
    }
    const status = rule?.status ?? this.upgradeStatus
    if (exec === undefined || status !== undefined) {
      socket.end(`HTTP/1.1 ${status ?? 404} Failure\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
      return
    }
    socket.write(Buffer.concat([
      Buffer.from('HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n'),
      this.upgradeBanner ?? Buffer.alloc(0),
    ]))
    this.session(socket, exec, head)
  }

  private async handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const request = await this.read(incoming)
    const rule = this.failure(request)
    if (rule?.hang === true) return
    if (rule?.destroy === true) {
      incoming.socket.destroy()
      return
    }
    const reply = (status: number, body?: unknown): boolean => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(body === undefined ? undefined : JSON.stringify(body))
      return true
    }
    if (rule?.body !== undefined) {
      response.writeHead(rule.status)
      response.end(rule.body)
      return
    }
    if (rule !== undefined) {
      reply(rule.status, { message: rule.message ?? 'injected failure at /fake/host/path' })
      return
    }
    this.route(request, reply, response)
  }

  private route(request: FakeRequest, reply: (status: number, body?: unknown) => boolean, response: ServerResponse): boolean | undefined {
    const { method, path } = request
    const body = request.body as Record<string, unknown> | undefined
    const labelFilter = (): string[] => {
      const raw = request.query.get('filters')
      return raw === null ? [] : (JSON.parse(raw) as { label?: string[] }).label ?? []
    }
    const matches = (labels: Record<string, string>): boolean => labelFilter().every((entry) => {
      const [key, value] = entry.split('=')
      return labels[key as string] === value
    })
    let m: RegExpExecArray | null
    if (method === 'GET' && path === '/_ping') {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('OK')
      return true
    }
    if (method === 'GET' && path === '/version') return reply(200, this.version)
    if (method === 'GET' && path === '/info') return reply(200, this.info)
    if (method === 'GET' && (m = /^\/images\/(.+)\/json$/u.exec(path)) !== null) {
      return this.images.has(m[1] as string) ? reply(200, { Id: 'sha256:image' }) : reply(404, { message: 'no such image' })
    }
    if (method === 'POST' && path === '/images/load') {
      if (this.loadedImage !== undefined) this.images.add(this.loadedImage)
      return reply(200, { stream: 'Loaded image' })
    }
    if (method === 'POST' && path === '/images/create') {
      const ref = request.query.get('fromImage') as string
      this.pulls.push(ref)
      if (!this.pullLines.some(line => line.includes('"error"'))) this.images.add(ref)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(['{"status":"Pulling"}', ...this.pullLines, ''].join('\n'))
      return
    }
    if (method === 'POST' && path === '/networks/create') {
      const name = body?.Name as string
      if (this.networks.has(name)) return reply(409, { message: 'network exists' })
      const subnetOf = (document: Record<string, unknown> | undefined): string | undefined =>
        (document?.IPAM as { Config?: { Subnet?: string }[] | null } | undefined)?.Config?.[0]?.Subnet
      const subnet = subnetOf(body)
      if (subnet !== undefined && [...this.networks.values()].some(network => subnetOf(network.body) === subnet)) {
        return reply(403, { message: 'Pool overlaps with other one on this address space' })
      }
      this.networks.set(name, { labels: (body?.Labels ?? {}) as Record<string, string>, body: body ?? {} })
      return reply(201, { Id: `net-${this.nextId++}` })
    }
    if (method === 'GET' && path === '/networks') {
      const listed = [...this.networks].filter(([, network]) => matches(network.labels))
      return reply(200, listed.map(([name, network]) => ({ Name: name, IPAM: network.body.IPAM })))
    }
    if (method === 'DELETE' && (m = /^\/networks\/(.+)$/u.exec(path)) !== null) {
      return this.networks.delete(m[1] as string) ? reply(204) : reply(404, { message: 'no such network' })
    }
    if (method === 'POST' && path === '/volumes/create') {
      this.volumes.set(body?.Name as string, { labels: (body?.Labels ?? {}) as Record<string, string> })
      return reply(201, { Name: body?.Name })
    }
    if (method === 'GET' && path === '/volumes') {
      const volumes = [...this.volumes].filter(([, volume]) => matches(volume.labels)).map(([name]) => ({ Name: name }))
      return reply(200, { Volumes: volumes.length === 0 ? null : volumes })
    }
    if (method === 'DELETE' && (m = /^\/volumes\/(.+)$/u.exec(path)) !== null) {
      return this.volumes.delete(m[1] as string) ? reply(204) : reply(404, { message: 'no such volume' })
    }
    if (method === 'POST' && path === '/containers/create') {
      const name = request.query.get('name') as string
      if (this.containers.has(name)) return reply(409, { message: 'name in use' })
      const id = `container-${this.nextId++}`
      this.containers.set(name, { id, name, body: body ?? {}, labels: (body?.Labels ?? {}) as Record<string, string>, running: false, startedAt: '0001-01-01T00:00:00Z' })
      return reply(201, { Id: id })
    }
    if (method === 'GET' && path === '/containers/json') {
      return reply(200, [...this.containers.values()].filter(container => matches(container.labels)).map(container => ({ Names: [`/${container.name}`] })))
    }
    if (method === 'POST' && path === '/commit') {
      const containerName = request.query.get('container') ?? ''
      const container = this.containers.get(containerName)
      if (container === undefined) return reply(404, { message: 'no such container' })
      const repo = request.query.get('repo') ?? 'committed'
      const tag = request.query.get('tag') ?? 'latest'
      const comment = request.query.get('comment') ?? undefined
      const imageId = `sha256:commit-${this.nextId++}`
      this.images.add(`${repo}:${tag}`)
      this.images.add(imageId)
      this.commits.push({ container: containerName, repo, tag, comment, imageId })
      return reply(201, { Id: imageId })
    }
    if ((m = /^\/containers\/([^/]+)\/(json|start|stop|stats|exec|wait|rename)$/u.exec(path)) !== null) {
      const container = this.containers.get(m[1] as string)
      if (container === undefined) return reply(404, { message: 'no such container' })
      switch (`${method} ${m[2]}`) {
        case 'GET json': return reply(200, { Id: container.id, State: { Running: container.running, StartedAt: container.startedAt }, Config: { Labels: Object.keys(container.labels).length === 0 ? null : container.labels } })
        case 'POST start':
          if (container.running) return reply(304)
          container.running = true
          container.startedAt = this.startClock().toISOString()
          this.onContainerStart?.(container)
          return reply(204)
        case 'POST stop':
          if (!container.running) return reply(304)
          container.running = false
          return reply(204)
        case 'POST wait': {
          const code = this.waitExitCode(container)
          container.running = false
          return reply(200, { StatusCode: code })
        }
        case 'POST rename': {
          const newName = request.query.get('name') ?? ''
          if (newName === '' || this.containers.has(newName)) return reply(409, { message: 'name in use' })
          this.containers.delete(container.name)
          this.containers.set(newName, { ...container, name: newName })
          return reply(204)
        }
        case 'GET stats': return reply(200, this.stats)
        case 'POST exec': {
          const id = `exec-${this.nextId++}`
          this.execs.set(id, { container: container.name, cmd: (body?.Cmd ?? []) as string[], body: body ?? {} })
          return reply(201, { Id: id })
        }
      }
    }
    if (method === 'DELETE' && (m = /^\/containers\/([^/]+)$/u.exec(path)) !== null) {
      return this.containers.delete(m[1] as string) ? reply(204) : reply(404, { message: 'no such container' })
    }
    if (method === 'POST' && (m = /^\/exec\/([^/]+)\/start$/u.exec(path)) !== null) {
      const exec = this.execs.get(m[1] as string) as FakeExec
      const outcome = this.execOutcome(exec)
      if (!this.forgetExitCodes) this.exitCodes.set(m[1] as string, outcome.exitCode)
      const answer = (): void => {
        response.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' })
        response.end(outcome.raw ?? Buffer.concat([frame('stdout', outcome.stdout ?? ''), frame('stderr', outcome.stderr ?? '')]))
      }
      if (this.execDelayMs === 0) answer()
      else setTimeout(answer, this.execDelayMs)
      return
    }
    if (method === 'GET' && (m = /^\/exec\/([^/]+)\/json$/u.exec(path)) !== null) {
      const seen = (this.inspections.get(m[1] as string) ?? 0) + 1
      this.inspections.set(m[1] as string, seen)
      if (seen <= this.execRunningPolls || this.stuckExecs.has(m[1] as string)) return reply(200, { Running: true, ExitCode: null })
      return reply(200, { Running: false, ExitCode: this.exitCodes.get(m[1] as string) ?? null })
    }
    return reply(404, { message: `unhandled ${method} ${path}` })
  }
}
