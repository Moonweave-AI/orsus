/**
 * Working directory of an Agent bound to an isolated environment, in the environment's path semantics.
 * @module @moonweaveai/orsus-experimental-environment/directory-world
 */

import { posix } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-projection'
import { sameLocationDevice, workingDirectoryNotice } from '@moonweaveai/orsus-util-workspace-path'
import type {
  WorkingDirectoryRealm,
  WorkspaceLocation,
  WorkspaceLocationValue,
} from '@moonweaveai/orsus-working-directory'
import { activeEnvironmentLocale, ENVIRONMENT_LOCALES } from './locales.ts'

/** Settings of one environment's working directory. */
export interface Config {
  /** Absolute workspace path inside the environment, where every Session starts. */
  workspacePath: string
  /** Optional execution location recorded on `working-directory/change` events for durable directory changes. */
  location?: WorkspaceLocation | undefined
}

function normalizePosixDirectory(value: string): string {
  const normalized = posix.normalize(value)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function isWorkspaceLocation(value: unknown): value is WorkspaceLocation {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { readonly kind?: unknown; readonly profileId?: unknown; readonly environmentId?: unknown }
  if (candidate.kind === 'host') return true
  if (candidate.kind === 'ssh') return typeof candidate.profileId === 'string' && candidate.profileId.length > 0
  if (candidate.kind === 'environment') return typeof candidate.environmentId === 'string' && candidate.environmentId.length > 0
  return false
}

/**
 * The `ctx.workingDirectory` an Agent's tools see while the Agent is bound to an isolated environment. A Session
 * starts in the environment workspace, never in the Host directory of its header. When `config.location` is supplied,
 * `get` reads the logged `workingDirectory` projection whenever its recorded location matches `config.location`, and
 * `set` appends durable `working-directory/change` `{ cwd, location }` events so `cd` transitions survive Agent resume
 * and update projections. It mirrors the public members of `WorkingDirectoryService`, which a test keeps equal.
 */
export default class EnvironmentWorkingDirectory extends Service {
  static inject = ['fs']
  static Config: z<Config> = z.object({
    workspacePath: z.string().required(),
    location: z.any(),
  })

  /** The environment workspace. */
  readonly defaultDirectory: string
  private readonly configLocation: WorkspaceLocation | undefined
  private readonly current = new WeakMap<Session, string>()
  private startingFolderExists = false
  /** The context this service was mounted in, whose `fs` is the environment's; `this.ctx` follows the caller. */
  private readonly mounted: Context

  constructor(ctx: Context, config: Config) {
    super(ctx, 'workingDirectory')
    if (config.location !== undefined && !isWorkspaceLocation(config.location)) {
      throw new Error('directory-world: location must be a valid WorkspaceLocation')
    }
    this.mounted = ctx
    this.defaultDirectory = config.workspacePath
    this.configLocation = config.location
  }

  /**
   * Read the Session's directory in the environment.
   * @param session - the Session whose directory is requested.
   * @returns the logged or live directory in this environment, otherwise the environment workspace.
   */
  get(session: Session): string {
    if (this.configLocation !== undefined) {
      const projections = this.mounted.get('sessionProjections')
      const state = projections?.stateOf(session, 'workingDirectory')
      if (state !== undefined && state.cwd !== null && state.location !== null
        && sameLocationDevice(state.location, this.configLocation)) {
        return state.cwd
      }
    }
    return this.current.get(session) ?? this.defaultDirectory
  }

  /**
   * Read the execution location owning this environment working-directory world.
   * @param _session - Session whose execution location is queried.
   * @returns configured {@link WorkspaceLocation}, or `{ kind: 'host' }` when unconfigured.
   */
  location(_session: Session): WorkspaceLocation {
    return this.configLocation ?? { kind: 'host' }
  }

  /**
   * Commit a `{ location, path }` relocation synchronously in one durable event.
   * @param agent - Agent owning the Session.
   * @param target - target execution location and absolute path.
   * @returns normalized committed `{ location, path }`.
   */
  relocate(agent: Agent, target: WorkspaceLocationValue): WorkspaceLocationValue {
    const previous = this.get(agent.session)
    const normalizedPath = target.location.kind === 'host'
      ? target.path
      : normalizePosixDirectory(target.path)
    if (this.configLocation !== undefined && sameLocationDevice(target.location, this.configLocation)) {
      this.current.set(agent.session, normalizedPath)
    } else {
      this.current.delete(agent.session)
    }
    agent.session.append('working-directory/change', { cwd: normalizedPath, location: target.location })
    if (previous !== normalizedPath) {
      this.queueNotice(agent, previous, normalizedPath, false)
    }
    return { location: target.location, path: normalizedPath }
  }

  /**
   * Validate the Session's directory against the environment's filesystem. A chosen starting folder is looked up once.
   * @param agent - the Agent owning the Session.
   * @param signal - cancels the inspection.
   * @returns the directory; a directory that no longer exists falls back to the workspace.
   */
  async ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    const directory = this.get(agent.session)
    if (directory === this.defaultDirectory) return await this.startingFolder(signal)
    const exists = await this.isDirectory(directory, signal)
    if (exists) return directory
    this.current.delete(agent.session)
    if (this.configLocation !== undefined) {
      agent.session.append('working-directory/change', { cwd: this.defaultDirectory, location: this.configLocation })
      this.queueNotice(agent, directory, this.defaultDirectory, true)
    }
    return await this.startingFolder(signal)
  }

  private async startingFolder(signal: AbortSignal | undefined): Promise<string> {
    if (this.configLocation === undefined || this.startingFolderExists) return this.defaultDirectory
    if (!await this.isDirectory(this.defaultDirectory, signal)) {
      const device = this.configLocation.kind === 'ssh' ? this.configLocation.hostLabel ?? this.configLocation.profileId
        : this.configLocation.kind === 'environment' ? this.configLocation.label ?? this.configLocation.environmentId : ''
      throw new Error(ENVIRONMENT_LOCALES[activeEnvironmentLocale(this.mounted)].folderMissing(device, this.defaultDirectory))
    }
    this.startingFolderExists = true
    return this.defaultDirectory
  }

  /**
   * Change the Session's directory inside the environment.
   * @param agent - the Agent owning the Session.
   * @param path - absolute path, or a path relative to the current directory.
   * @param signal - cancels the inspection.
   * @returns the new directory.
   * @throws Error when the path is not an existing directory of the environment.
   */
  async set(agent: Agent, path: string, signal?: AbortSignal): Promise<string> {
    const previous = this.get(agent.session)
    const target = normalizePosixDirectory(posix.resolve(previous, path))
    if (!await this.isDirectory(target, signal)) throw new Error(`${target} is not a directory in this environment`)
    this.current.set(agent.session, target)
    if (this.configLocation !== undefined && previous !== target) {
      agent.session.append('working-directory/change', { cwd: target, location: this.configLocation })
      this.queueNotice(agent, previous, target, false)
    }
    return target
  }

  /**
   * Mirror `WorkingDirectoryService.hostFolder` on the isolated facet, which has no folders of this computer.
   * @param path - requested folder.
   * @param _signal - unused.
   * @returns never settles with a folder.
   */
  hostFolder(path: string, _signal: AbortSignal): Promise<string> {
    return Promise.reject(new Error(`environment: ${JSON.stringify(path)} cannot be read as a folder of this computer from another device`))
  }

  /**
   * Mirror `WorkingDirectoryService.registerAgentDirectory` on the isolated facet.
   * @param _provider - unused in an already-isolated directory world.
   * @returns no-op disposer.
   */
  registerAgentDirectory(_provider: (agent: Agent) => string | undefined): () => void {
    return () => {}
  }

  /**
   * Mirror `WorkingDirectoryService.registerLocationSource` on the isolated facet.
   * @param _source - unused in an already-isolated directory world.
   * @param _options - optional ordering flags unused in an already-isolated directory world.
   * @returns no-op disposer.
   */
  registerLocationSource(
    _source: (session: Session) => WorkspaceLocation | undefined,
    _options?: { readonly prepend?: boolean },
  ): () => void {
    return () => {}
  }

  /**
   * Mirror `WorkingDirectoryService.registerRealm` on the isolated facet.
   * @param _provider - unused in an already-isolated directory world.
   * @returns no-op disposer.
   */
  registerRealm(_provider: (agent: Agent, location: WorkspaceLocation) => WorkingDirectoryRealm | undefined): () => void {
    return () => {}
  }

  private async isDirectory(path: string, signal: AbortSignal | undefined): Promise<boolean> {
    const target = await this.mounted.fs.resolve(path, signal === undefined ? {} : { signal })
    const info = await this.mounted.fs.stat(target, signal)
    return info?.type === 'directory'
  }

  private queueNotice(agent: Agent, previous: string, directory: string, recovered: boolean): void {
    if (typeof (agent as { inject?: unknown }).inject !== 'function') return
    const notice = createUserMessage({
      content: [{
        type: 'text',
        text: workingDirectoryNotice(previous, directory, recovered),
      }],
      source: { kind: 'working-directory' },
    })
    try {
      agent.inject(notice)
    } catch (_injectUnavailable: unknown) {
      // Committed directory state remains authoritative when notice injection is unavailable.
    }
  }
}
