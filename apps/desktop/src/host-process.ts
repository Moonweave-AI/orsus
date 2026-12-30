/** Electron Node-mode child lifecycle for the shared Web application. */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { PlatformSession } from '@moonweaveai/orsus-account'
import {
  DESKTOP_FEED_IPC_ARGUMENT, parseDesktopFeedRequest,
  type DesktopFeedDetailItem, type DesktopFeedNativeScope, type DesktopFeedReply, type DesktopFeedRequest,
} from '@moonweaveai/orsus-feed-collector/desktop-provider'
import type { DesktopFeedReadResult, DesktopFeedSource } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { FeedFlow, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import {
  parseHostToDesktopAgentTabMessage,
  parseHostToDesktopScreenMessage,
  type DesktopToHostAgentTabMessage,
  type DesktopToHostScreenMessage,
  type HostToDesktopAgentTabMessage,
  type HostToDesktopScreenMessage,
} from './host-protocol.ts'
import { parseStartupProblem, type StartupProblem } from '@moonweaveai/orsus-app-boot'

interface ReadyEvent {
  readonly type: 'ready'
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
  readonly feedChannel?: true
}

interface FatalEvent {
  readonly type: 'fatal'
  readonly message: string
  /** The Host's complete inspected error: stack, enumerable properties, cause chain. */
  readonly diagnostic?: string
  /** What the person can act on, when the Host could name it. */
  readonly problem?: unknown
}

interface PlatformSessionEvent {
  readonly type: 'platform-session'
  readonly session: PlatformSession | null
}

type DesktopHostEvent = ReadyEvent | FatalEvent | PlatformSessionEvent | { readonly type: 'shutdown-complete' } | {
  readonly type: 'update-tasks'
  readonly requestId: number
  readonly active: boolean
  readonly error?: string
} | {
  readonly type: 'boot-injections'
  readonly requestId: number
  readonly injections: readonly unknown[]
  readonly error?: string
} | {
  readonly type: 'quit-inspection'
  readonly requestId: number
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
  readonly runningAgents?: number
  readonly error?: string
}

/** Correlated answer to one shell control request. */
type DesktopHostControlResponse = Extract<DesktopHostEvent, { readonly requestId: number }>

/** What quitting now would affect, as reported by the Host. */
export interface DesktopQuitInspection {
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
  /** Count omitted by Shell-compatible Host versions that report only presence. */
  readonly runningAgents?: number
}

/** Feed reads and native authorization reserved for the spawned Desktop Host. */
export interface DesktopHostFeedHandlers {
  /** Observe the native fixed OAuth callback in a dedicated shell login window.
   * @param url - Publisher authorization URL validated by the private request parser.
   * @param signal - Host request cancellation or process shutdown.
   * @returns Observed callback URL, or null after manual close or refusal. Cancellation rejects; omission refuses authorization.
   */
  authorizeDouban?(url: string, signal: AbortSignal): Promise<string | null>

  /** @returns The shell's fixed source and flow declarations. */
  catalog(): readonly DesktopFeedSource[]
  /**
   * @param source - Catalog source.
   * @param flow - Flow requiring the current source account.
   * @param signal - Cancellation by the requesting Host or its supervisor.
   * @param scope - Native command to check. Omission selects the flow reader.
   * @param resource - Selected instance origin for an instance flow.
   * @returns Opaque account scope, or null when identity cannot be established.
   */
  accountKey(source: FeedSourceId, flow: FeedFlow, signal: AbortSignal, scope?: DesktopFeedNativeScope,
    resource?: string): Promise<string | null>
  /**
   * @param source - Catalog source.
   * @param flow - Advertised operation to run.
   * @param input - Resource for a selected feed, or undefined for a fixed feed.
   * @param signal - Cancellation by the requesting Host or its supervisor.
   * @param expectedAccountKey - Account scope already selected by the Host, when the flow is private.
   * @returns A bounded feed result.
   */
  read(source: FeedSourceId, flow: FeedFlow, input: string | undefined, signal: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult>
  /**
   * @param source - Source that declares native search.
   * @param query - Bounded text for its search command.
   * @param signal - Cancellation by the requesting Host or its supervisor.
   * @param expectedAccountKey - Account scope selected by the Host for private search.
   * @returns A bounded search result for Host retention.
   */
  search(source: FeedSourceId, query: string, signal: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult>
  /**
   * @param source - Source of the Host-retained item.
   * @param flow - Flow that supplied the item.
   * @param item - Selector fields from the retained result.
   * @param signal - Cancellation by the requesting Host or its supervisor.
   * @param expectedAccountKey - Account scope of the retained item for private detail.
   * @returns A bounded result from the source's fixed detail command.
   */
  detail(source: FeedSourceId, flow: FeedFlow, item: DesktopFeedDetailItem, signal: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult>
}

/** Quit inspection deadline; a slower Host counts as unknown work and the shell asks before quitting. */
export const QUIT_INSPECTION_DEADLINE_MS = 2_000

const MAX_HOST_DIAGNOSTIC_CHARS = 64 * 1024

/**
 * Derive the default working directory for the spawned Desktop Host.
 * When `projectDir` lives under `$ORSUS_HOME/profiles/<name>`, create and use
 * `$ORSUS_HOME/workspaces/default` so the Host's working directory stays outside
 * the denied `profiles/` subtree while the profile path still boots the app.
 * @param projectDir - Desktop profile directory passed to the Host.
 * @returns Absolute working directory for the child process.
 */
function defaultDesktopWorkspaceDir(projectDir: string): string {
  if (basename(dirname(projectDir)) !== 'profiles') return projectDir
  const workspaceDir = join(dirname(dirname(projectDir)), 'workspaces', 'default')
  mkdirSync(workspaceDir, { recursive: true })
  return workspaceDir
}

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'shutdown-complete':
      return true
    case 'ready':
      return typeof candidate.url === 'string' && (candidate.feedChannel === undefined || candidate.feedChannel === true)
    case 'platform-session': {
      const session = candidate.session
      if (session === null) return true
      if (typeof session !== 'object' || !('origin' in session) || !('token' in session)
        || typeof session.origin !== 'string' || typeof session.token !== 'string' || session.token.length === 0) return false
      if (!('userId' in session) || (session.userId !== null
        && (typeof session.userId !== 'string' || session.userId.length === 0))) return false
      if ('embeddedPageDist' in session && typeof session.embeddedPageDist !== 'string') return false
      if ('requestHeaders' in session && (typeof session.requestHeaders !== 'object' || session.requestHeaders === null
        || Array.isArray(session.requestHeaders)
        || Object.entries(session.requestHeaders).some(([name, value]) => typeof value !== 'string'
          || name !== name.toLowerCase() || /[\r\n]/.test(value)
          || ['authorization', 'x-orsus-auth-token', 'host', 'content-length', 'transfer-encoding', 'connection', 'content-type'].includes(name)))) return false
      try {
        const url = new URL(session.origin)
        return url.origin === session.origin && !url.username && !url.password
          && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      } catch { return false }
    }
    case 'fatal':
      return typeof candidate.message === 'string' && (candidate.diagnostic === undefined || typeof candidate.diagnostic === 'string')
    case 'update-tasks':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.active === 'boolean'
        && (candidate.error === undefined || typeof candidate.error === 'string')
    case 'boot-injections':
      return Number.isSafeInteger(candidate.requestId) && Array.isArray(candidate.injections)
        && (candidate.error === undefined || typeof candidate.error === 'string')
    case 'quit-inspection':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.activeTasks === 'boolean'
        && (candidate.runningAgents === undefined || (typeof candidate.runningAgents === 'number'
          && Number.isSafeInteger(candidate.runningAgents) && candidate.runningAgents >= 0))
        && typeof candidate.scheduledTasks === 'boolean' && (candidate.error === undefined || typeof candidate.error === 'string')
    default:
      return false
  }
}

async function exitsWithin(exit: Promise<void>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { resolve(false) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([exit.then(() => true), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Browser authentication URL reported by the running Web application. */
export interface DesktopHostReady {
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
}

/** The child has exited, but task teardown did not finish successfully. */
export class DesktopHostUncleanExitError extends Error {}

/**
 * A Host failure reported over IPC before the process exited. `message` is what
 * the Host chose to show; `diagnostic` is its complete inspected error, kept
 * separately so a crash report can print it verbatim instead of a string escaped
 * inside another error's properties.
 */
export class DesktopHostFatalError extends Error {
  readonly #diagnostic: string | undefined

  /**
   * @param message - The Host's failure message.
   * @param diagnostic - The Host's inspected error, when the Host supplied one.
   * @param startupProblem - What the person can act on, when the Host named it.
   */
  constructor(message: string, diagnostic: string | undefined, readonly startupProblem?: StartupProblem) {
    super(message)
    this.#diagnostic = diagnostic
  }

  /** The Host's inspected error; a getter so `util.inspect` of this error does not repeat it as an escaped property. */
  get diagnostic(): string | undefined { return this.#diagnostic }
}

/** One Web backend running under the bundled Node executable. */
export class DesktopHostProcess {
  private child: ChildProcess | undefined
  private readyResolve!: (ready: DesktopHostReady) => void
  private readyReject!: (error: Error) => void
  private readonly readyPromise = new Promise<DesktopHostReady>((resolve, reject) => {
    this.readyResolve = resolve
    this.readyReject = reject
  })
  private exitPromise: Promise<void> | undefined
  private stderr = ''
  private failureReported = false
  private stopping = false
  private shutdownCompleted = false
  private nextControlId = 1
  private readonly feedRequests = new Map<number, AbortController>()
  private readonly controlRequests = new Map<number, {
    resolve: (response: DesktopHostControlResponse) => void
    reject: (error: Error) => void
  }>()

  /**
   * @param node - Absolute standalone Node executable.
   * @param runtimeDir - Immutable packages carried by the current application.
   * @param projectDir - Desktop plugin profile and child working directory.
   * @param inspectPort - Optional loopback inspector port for workspace development.
   * @param environment - Environment inherited by the Host and its plugin subprocesses.
   * @param onFailure - Receives the first unexpected child failure, including after readiness.
   * @param primaryRuntime - Optional bundled dependency payload; when supplied, missing sibling
   *   `office-skills` resources fail Host startup.
   * @param packageManager - Bundled pnpm entry and Node launcher directory, scoped to package operations.
   * @param onPlatformSession - Private credential updates for embedded Platform views.
   * @param feedHandlers - Shell operations on this child's IPC channel. Omission disables Host browser collection.
   * @param onScreenMessage - Receives validated Host-to-Main screen-session messages.
   * @param onAgentTabMessage - Receives validated Host-to-Main agent browser tab messages.
   */
  constructor(
    private readonly node: string,
    private readonly runtimeDir: string,
    private readonly projectDir: string,
    private readonly inspectPort?: number,
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly onFailure?: (error: Error) => void,
    private readonly primaryRuntime?: string,
    private readonly packageManager?: { readonly pnpm: string; readonly nodeBin: string },

    private readonly onPlatformSession?: (session: PlatformSession | null) => void,
    private readonly feedHandlers?: DesktopHostFeedHandlers,
    private readonly onScreenMessage?: (message: HostToDesktopScreenMessage) => void,
    private readonly onAgentTabMessage?: (message: HostToDesktopAgentTabMessage) => void,
  ) {}

  /**
   * Start this child once and await its Web application URL.
   * @returns Ready facts supplied by the child after application startup.
   */
  async start(): Promise<DesktopHostReady> {
    if (this.child !== undefined) return this.readyPromise
    const entry = join(this.runtimeDir, 'node_modules', '@moonweaveai', 'orsus-desktop-host', 'lib', 'index.js')
    const cwd = defaultDesktopWorkspaceDir(this.projectDir)
    const env = { ...this.environment }
    delete env.ELECTRON_RUN_AS_NODE
    const resolvedPrimaryRuntime = this.primaryRuntime ?? join(this.runtimeDir, '..', 'runtime', 'primary-runtime')
    if (process.platform === 'win32') {
      const bundledWechatPython = join(resolvedPrimaryRuntime, 'dependencies', 'python', 'python.exe')
      const bundledWechatPackages = join(resolvedPrimaryRuntime, '..', 'wechatauto', 'packages')
      if (!env.ORSUS_WECHATAUTO_PYTHON) env.ORSUS_WECHATAUTO_PYTHON = bundledWechatPython
      if (!env.ORSUS_WECHATAUTO_PACKAGES) env.ORSUS_WECHATAUTO_PACKAGES = bundledWechatPackages
    }
    if (this.onScreenMessage !== undefined) {
      env.ORSUS_CUA_DISABLE_OVERLAY = '1'
      env.ORSUS_EXCLUDED_PIDS = [process.pid, env.ORSUS_EXCLUDED_PIDS].filter(Boolean).join(',')
    }
    const child = spawn(this.node, [
      '--expose-internals',
      ...(this.inspectPort === undefined ? [] : [`--inspect=127.0.0.1:${String(this.inspectPort)}`]),
      entry,
      this.runtimeDir,
      this.projectDir,
      resolvedPrimaryRuntime,
      ...this.packageManager === undefined ? [] : [this.packageManager.pnpm, this.packageManager.nodeBin],
      ...this.feedHandlers === undefined ? [] : [DESKTOP_FEED_IPC_ARGUMENT],
    ], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-MAX_HOST_DIAGNOSTIC_CHARS) })
    child.stdout?.pipe(process.stdout)
    child.on('message', (message: unknown) => {
      const feed = parseDesktopFeedRequest(message)
      if (feed !== undefined && this.feedHandlers !== undefined) {
        if (feed.type === 'desktop-feed-cancel') this.feedRequests.get(feed.requestId)?.abort()
        else void this.answerFeed(child, this.feedHandlers, feed)
        return
      }
      const screenMessage = parseHostToDesktopScreenMessage(message)
      if (screenMessage !== undefined) {
        try {
          this.onScreenMessage?.(screenMessage)
        } catch (listenerError) {
          console.error('desktop host screen listener failed', listenerError)
        }
        return
      }
      const agentTabMessage = parseHostToDesktopAgentTabMessage(message)
      if (agentTabMessage !== undefined) {
        try {
          this.onAgentTabMessage?.(agentTabMessage)
        } catch (listenerError) {
          console.error('desktop host agent-tab listener failed', listenerError)
        }
        return
      }
      if (!isDesktopHostEvent(message)) {
        this.fail(new Error('orsus desktop host sent an invalid IPC event'))
        child.kill('SIGTERM')
        return
      }
      if (message.type === 'ready') {
        if (this.feedHandlers !== undefined && message.feedChannel !== true) {
          this.fail(new Error('orsus desktop host did not initialize the feed channel'))
          child.kill('SIGTERM')
          return
        }
        this.readyResolve({ url: message.url, injections: message.injections })
      }
      else if (message.type === 'platform-session') this.onPlatformSession?.(message.session)
      else if (message.type === 'shutdown-complete') {
        if (this.stopping) this.shutdownCompleted = true
        else this.fail(new Error('orsus desktop host acknowledged an unrequested shutdown'))
      }
      else if (message.type === 'fatal') {
        this.fail(new DesktopHostFatalError(message.message, message.diagnostic, parseStartupProblem(message.problem)))
      }
      else {
        const request = this.controlRequests.get(message.requestId)
        if (message.error === undefined) request?.resolve(message)
        else request?.reject(new Error(message.error))
      }
    })
    child.once('disconnect', () => { this.cancelFeedRequests() })
    child.once('error', (error) => { this.fail(error) })
    this.exitPromise = new Promise<void>((resolve) => {
      child.once('close', (code) => {
        const suffix = this.stderr.trim() === '' ? '' : `: ${this.stderr.trim()}`
        if (code !== 0 && code !== null) this.fail(new Error(`orsus desktop host exited with ${String(code)}${suffix}`))
        else this.fail(new Error(`orsus desktop host stopped${suffix}`))
        resolve()
      })
    })
    return this.readyPromise
  }

  private async answerFeed(
    child: ChildProcess, handlers: DesktopHostFeedHandlers, request: Extract<DesktopFeedRequest, { type: 'desktop-feed-request' }>,
  ): Promise<void> {
    if (this.stopping || this.failureReported || !child.connected || this.feedRequests.has(request.requestId)) return
    const controller = new AbortController()
    this.feedRequests.set(request.requestId, controller)
    const { signal } = controller
    const canReply = (): boolean => !signal.aborted && child.connected
    let result: DesktopFeedReply['result']
    try {
      switch (request.operation) {
        case 'catalog': result = handlers.catalog(); break
        case 'douban-authorize': result = handlers.authorizeDouban ? await handlers.authorizeDouban(request.url, signal) : null; break
        case 'account-key': result = await handlers.accountKey(request.source, request.flow, signal, request.scope, request.resource); break
        case 'read': result = await handlers.read(request.source, request.flow, request.input, signal, request.expectedAccountKey); break
        case 'search': result = await handlers.search(request.source, request.query, signal, request.expectedAccountKey); break
        case 'detail': result = await handlers.detail(request.source, request.flow, request.item, signal, request.expectedAccountKey); break
      }
    } catch (_error) {
      // Site diagnostics may contain account data and cannot cross into the feed service.
      result = ['catalog', 'account-key', 'douban-authorize'].includes(request.operation) ? null : { status: 'failed' }
    } finally {
      this.feedRequests.delete(request.requestId)
    }
    if (canReply()) {
      const response: DesktopFeedReply = { type: 'desktop-feed-reply', requestId: request.requestId, result }
      child.send(response, (error) => { if (error !== null && child.connected) this.fail(error) })
    }
  }

  private cancelFeedRequests(): void {
    for (const request of this.feedRequests.values()) request.abort()
    this.feedRequests.clear()
  }

  /**
   * Forward one typed screen-session control message to the running Host over Node IPC.
   * @param message - Validated Main-to-Host screen message.
   * @returns `true` if queued for delivery, `false` when the Host child is not connected.
   */
  sendScreenMessage(message: DesktopToHostScreenMessage): boolean {
    const child = this.child
    if (child === undefined || !child.connected || this.failureReported || this.stopping) return false
    child.send(message, (error) => { if (error !== null && child.connected) console.warn('desktop host: failed sending screen message', error) })
    return true
  }

  /**
   * Forward one typed agent browser tab message to the running Host over Node IPC.
   * @param message - Validated Main-to-Host agent-tab message.
   * @returns `true` if queued for delivery, `false` when the Host child is not connected.
   */
  sendAgentTabMessage(message: DesktopToHostAgentTabMessage): boolean {
    const child = this.child
    if (child === undefined || !child.connected || this.failureReported || this.stopping) return false
    child.send(message, (error) => { if (error !== null && child.connected) console.warn('desktop host: failed sending agent-tab message', error) })
    return true
  }

  /**
   * Inspect active work or lock request admission for update handoff.
   * @param action - Read-only inspection, admission lock, or recovery unlock.
   * @returns Whether live tasks would be affected. Locking drains admitted API requests before inspecting tasks;
   * an unanswered drain fails at the control-request deadline without authorizing installation.
   */
  async updateTasks(action: 'inspect' | 'lock' | 'unlock'): Promise<boolean> {
    const response = await this.control({ type: 'update-tasks', action }, 10_000, 'desktop update: task inspection timed out')
    if (response.type !== 'update-tasks') throw new Error('desktop update: Host answered with a different control response')
    return response.active
  }

  /**
   * Ask the Host what quitting now would interrupt.
   * @returns Active tasks and armed scheduled reminders; rejects when the Host is unavailable or misses
   * {@link QUIT_INSPECTION_DEADLINE_MS}, and the shell then asks before quitting.
   */
  async inspectQuit(): Promise<DesktopQuitInspection> {
    const response = await this.control({ type: 'quit-inspection' }, QUIT_INSPECTION_DEADLINE_MS, 'desktop quit: inspection timed out')
    if (response.type !== 'quit-inspection') throw new Error('desktop quit: Host answered with a different control response')
    return { activeTasks: response.activeTasks, scheduledTasks: response.scheduledTasks,
      ...(response.runningAgents === undefined ? {} : { runningAgents: response.runningAgents }) }
  }

  /**
   * Read the current plugin revisions at each navigation, including reloads after a rebuild.
   * @returns Injections belonging to the running Host.
   */
  async bootInjections(): Promise<readonly unknown[]> {
    const response = await this.control({ type: 'boot-injections' }, 10_000, 'desktop web: loading plugin list timed out')
    if (response.type !== 'boot-injections') throw new Error('desktop web: Host answered with a different control response')
    return response.injections
  }

  private async control(
    request: { readonly type: 'update-tasks'; readonly action: 'inspect' | 'lock' | 'unlock' } | { readonly type: 'quit-inspection' | 'boot-injections' },
    deadlineMs: number, deadlineMessage: string,
  ): Promise<DesktopHostControlResponse> {
    const child = this.child
    if (child === undefined || !child.connected || this.failureReported || this.stopping) {
      throw new Error(`${request.type === 'update-tasks' ? 'desktop update' : request.type === 'boot-injections' ? 'desktop web' : 'desktop quit'}: Host is unavailable`)
    }
    const requestId = this.nextControlId++
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<DesktopHostControlResponse>((resolve, reject) => {
        this.controlRequests.set(requestId, { resolve, reject })
        timer = setTimeout(() => { reject(new Error(deadlineMessage)) }, deadlineMs)
        child.send({ ...request, requestId }, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timer)
      this.controlRequests.delete(requestId)
    }
  }

  /**
   * Request teardown and await child exit, escalating termination when needed.
   * @param requireGraceful - Reject update handoff after forced termination or unsuccessful child exit.
   * @returns Completion of owned process teardown. DesktopHostUncleanExitError confirms exit but refuses installation;
   * other failures do not confirm exit.
   */
  async stop(requireGraceful = false): Promise<void> {
    const child = this.child
    if (child === undefined) return
    this.stopping = true
    this.cancelFeedRequests()
    this.onPlatformSession?.(null)
    if (child.connected) child.send({ type: 'shutdown' }, (error) => { if (error !== null) this.fail(error) })
    const exited = this.exitPromise ?? Promise.resolve()
    const graceful = await exitsWithin(exited, 10_000)
    if (!graceful) child.kill('SIGTERM')
    if (!await exitsWithin(exited, 5_000)) {
      child.kill('SIGKILL')
      if (!await exitsWithin(exited, 5_000)) {
        throw new Error('orsus desktop host did not exit after SIGKILL')
      }
    }
    this.child = undefined
    if (requireGraceful && (!graceful || child.exitCode !== 0 || !this.shutdownCompleted)) {
      // This diagnostic reaches expandable UI; arbitrary plugin stderr can contain credentials.
      throw new DesktopHostUncleanExitError(`desktop update: Host did not complete graceful task teardown (exit ${String(child.exitCode)}, signal ${String(child.signalCode)}, shutdown acknowledged ${String(this.shutdownCompleted)}, graceful deadline exceeded ${String(!graceful)})`)
    }
  }

  private fail(error: Error): void {
    this.cancelFeedRequests()
    this.onPlatformSession?.(null)
    this.readyReject(error)
    for (const request of this.controlRequests.values()) request.reject(error)
    this.controlRequests.clear()
    if (!this.failureReported && !this.stopping) {
      this.failureReported = true
      try { this.onFailure?.(error) } catch (listenerError) {
        console.error('desktop host failure listener failed', listenerError)
      }
    }
  }
}
