/**
 * Working directory of an Agent bound to an isolated environment, in the environment's path semantics.
 * @module @moonweaveai/cantilune-experimental-environment/directory-world
 */

import { posix } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { Session } from '@moonweaveai/cantilune-session'

/** Settings of one environment's working directory. */
export interface Config {
  /** Absolute workspace path inside the environment, where every Session starts. */
  workspacePath: string
}

/**
 * The `ctx.workingDirectory` an Agent's tools see while the Agent is bound to an isolated environment. A Session
 * starts in the environment workspace, never in the Host directory of its header. A directory change lasts for the
 * live Session; a resumed Session starts at the workspace again. The Host's own service keeps recording Host
 * directories. It mirrors the public members of `WorkingDirectoryService`, which a test keeps equal.
 */
export default class EnvironmentWorkingDirectory extends Service {
  static inject = ['fs']
  static Config: z<Config> = z.object({ workspacePath: z.string().required() })

  /** The environment workspace. */
  readonly defaultDirectory: string
  private readonly current = new WeakMap<Session, string>()
  /** The context this service was mounted in, whose `fs` is the environment's; `this.ctx` follows the caller. */
  private readonly mounted: Context

  constructor(ctx: Context, config: Config) {
    super(ctx, 'workingDirectory')
    this.mounted = ctx
    this.defaultDirectory = config.workspacePath
  }

  /**
   * Read the Session's directory in the environment.
   * @param session - the Session whose directory is requested.
   * @returns the directory set earlier, otherwise the environment workspace.
   */
  get(session: Session): string {
    return this.current.get(session) ?? this.defaultDirectory
  }

  /**
   * Validate the Session's directory against the environment's filesystem.
   * @param agent - the Agent owning the Session.
   * @param signal - cancels the inspection.
   * @returns the directory; a directory that no longer exists falls back to the workspace.
   */
  async ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    const directory = this.get(agent.session)
    if (directory === this.defaultDirectory) return directory
    const exists = await this.isDirectory(directory, signal)
    if (exists) return directory
    this.current.delete(agent.session)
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
    const target = posix.resolve(this.get(agent.session), path)
    if (!await this.isDirectory(target, signal)) throw new Error(`${target} is not a directory in this environment`)
    this.current.set(agent.session, target)
    return target
  }

  private async isDirectory(path: string, signal: AbortSignal | undefined): Promise<boolean> {
    const target = await this.mounted.fs.resolve(path, signal === undefined ? {} : { signal })
    const info = await this.mounted.fs.stat(target, signal)
    return info?.type === 'directory'
  }
}
