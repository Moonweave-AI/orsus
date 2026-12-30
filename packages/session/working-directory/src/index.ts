/**
 * Session working directories, execution locations, durable changes, and model context.
 * @module @moonweaveai/orsus-working-directory
 */

import { isAbsolute, posix, win32 } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-fs'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-system-prompt'
import { sameLocation, workingDirectoryNotice } from '@moonweaveai/orsus-util-workspace-path'

/**
 * Target execution location owning a Session working directory: the local Host
 * computer, a saved remote SSH profile, or an isolated Agent Computer environment.
 */
export type WorkspaceLocation =
  | { readonly kind: 'host' }
  | { readonly kind: 'ssh'; readonly profileId: string; readonly hostLabel?: string | undefined }
  | { readonly kind: 'environment'; readonly environmentId: string; readonly label?: string | undefined }

/** Paired execution location and directory path of a Session. */
export type WorkspaceLocationValue = {
  /** Execution location owning {@link path}. */
  readonly location: WorkspaceLocation
  /** Directory path in {@link location}'s path semantics. */
  readonly path: string
}

/** Fold state of a Session's working directory and last explicitly recorded location. */
export interface WorkingDirectoryState {
  /** Last committed directory, or the Session header `cwd`, or null when neither exists. */
  readonly cwd: string | null
  /** Last committed location from `working-directory/change`, or null before any event records one. */
  readonly location: WorkspaceLocation | null
}

/** Remote execution world delegating validation and directory changes for a non-Host Session. */
export interface WorkingDirectoryRealm {
  /**
   * Await readiness of the remote world and validate or return the Session's directory there.
   * @param signal - cancels waiting or remote inspection.
   * @returns the active directory path in the remote world.
   */
  ensure(signal: AbortSignal): Promise<string>

  /**
   * Validate and commit a directory change inside the remote world.
   * @param path - absolute or relative target path in the remote world.
   * @param signal - cancels remote inspection.
   * @returns the new absolute directory path in the remote world.
   */
  set?(path: string, signal: AbortSignal): Promise<string>
}

const LOCALES = {
  en: { notOnHost: (path: string) => `The folder ${path} is not on this computer. Choose a folder to continue.` },
  zh: { notOnHost: (path: string) => `文件夹 ${path} 不在本机上，请选择一个文件夹后继续。` },
} as const

/** Raised when a Session's working folder does not exist on this computer and nothing names the device that has it. */
export class WorkingDirectoryNotOnHostError extends Error {
  /** Stable machine-routable error code. */
  readonly code = 'WORKING_DIRECTORY_NOT_ON_HOST' as const

  /**
   * @param cwd - missing directory path.
   * @param message - sentence shown to the person, in their language.
   */
  constructor(readonly cwd: string, message: string = LOCALES.en.notOnHost(cwd)) {
    super(message)
    this.name = 'WorkingDirectoryNotOnHostError'
  }
}

/**
 * Report a folder that this computer does not have, in the language of the interface.
 * @param ctx - Host context; profiles without the locale plugin have no interface language and use English.
 * @param path - folder that was looked for.
 * @returns the error to throw.
 */
function folderNotOnHost(ctx: Context, path: string): WorkingDirectoryNotOnHostError {
  const language = ctx.get('interfaceLanguage' as string) as { current(): 'en' | 'zh' } | undefined
  return new WorkingDirectoryNotOnHostError(path, LOCALES[language?.current() ?? 'en'].notOnHost(path))
}

declare module '@moonweaveai/cordis' {
  interface Context {
    workingDirectory: WorkingDirectoryService
  }
}

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * Committed working-directory transition notices.
     * @persistenceAttribution
     */
    'working-directory': { kind: 'working-directory' }
  }
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /** Effective working directory and execution location; the immutable Session header retains the original project. */
    'working-directory/change': {
      /** Absolute directory used by subsequent directory-based operations. */
      cwd: string
      /** Execution location owning `cwd`; absent means `{ kind: 'host' }`. */
      location?: WorkspaceLocation
    }
  }
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Recorded current directory for Session observations, or null when none is recorded. */
    workingDirectory: string | null
    /** Recorded `{ location, path }` pair of the Session's working folder, or null when none is recorded. */
    workspaceLocation: WorkspaceLocationValue | null
  }

  interface SessionProjectionStateMap {
    /** Last committed working directory and explicit location, or null fields before values exist. */
    workingDirectory: WorkingDirectoryState
    /** Last committed `{ location, path }` pair, or null before a directory exists. */
    workspaceLocation: WorkspaceLocationValue | null
  }
}

const HOST_LOCATION: WorkspaceLocation = Object.freeze({ kind: 'host' })

function isAnyAbsolutePath(value: string): boolean {
  return isAbsolute(value) || posix.isAbsolute(value) || win32.isAbsolute(value)
}

function normalizeRemotePosixPath(value: string): string {
  const normalized = posix.normalize(value)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

const workspaceLocationSchema: zod.ZodType<WorkspaceLocation> = zod.discriminatedUnion('kind', [
  zod.object({ kind: zod.literal('host') }),
  zod.object({
    kind: zod.literal('ssh'),
    profileId: zod.string().min(1),
    hostLabel: zod.string().optional(),
  }),
  zod.object({
    kind: zod.literal('environment'),
    environmentId: zod.string().min(1),
    label: zod.string().optional(),
  }),
])

/** Deployment default for Sessions without an original project directory. */
export interface Config {
  /** Absolute execution-world fallback directory; omitted values use the launch directory. */
  defaultDirectory?: string
}

/** One owner for each Session's effective directory, execution location, and model-visible changes. */
export class WorkingDirectoryService extends Service {
  static inject = ['fs', 'sessionProjections', 'systemPrompt']

  static Config: z<Config> = z.object({
    defaultDirectory: z.string(),
  })

  /** Absolute deployment fallback for Sessions with no recorded original directory. */
  readonly defaultDirectory: string
  private readonly pending = new WeakMap<Session, Promise<void>>()
  private readonly providers = new Set<(agent: Agent) => string | undefined>()
  private readonly locationSources: Array<(session: Session) => WorkspaceLocation | undefined> = []
  private readonly realms = new Set<(agent: Agent, location: WorkspaceLocation) => WorkingDirectoryRealm | undefined>()
  private readonly operations = new Set<Promise<unknown>>()
  private readonly lifecycle = new AbortController()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'workingDirectory')
    const directory = config.defaultDirectory ?? process.cwd()
    if (!isAbsolute(directory)) throw new Error('working-directory: defaultDirectory must be absolute')
    this.defaultDirectory = directory

    const pathSchema = zod.string().min(1).refine(isAnyAbsolutePath)
    const stateSchema: zod.ZodType<WorkingDirectoryState> = zod.object({
      cwd: pathSchema.nullable(),
      location: workspaceLocationSchema.nullable(),
    })
    const workspaceLocationValueSchema: zod.ZodType<WorkspaceLocationValue> = zod.object({
      location: workspaceLocationSchema,
      path: pathSchema,
    })

    ctx.sessionProjections.register({
      key: 'workingDirectory',
      stateVersion: 2,
      stateSchema,
      init: (header): WorkingDirectoryState => ({ cwd: header.cwd ?? null, location: null }),
      apply: (state, event): WorkingDirectoryState =>
        event.type === 'working-directory/change'
          ? { cwd: event.data.cwd, location: event.data.location ?? HOST_LOCATION }
          : state,
      wire: { viewSchema: pathSchema.nullable(), view: state => state.cwd },
    })

    ctx.sessionProjections.register({
      key: 'workspaceLocation',
      stateVersion: 1,
      stateSchema: workspaceLocationValueSchema.nullable(),
      init: (header): WorkspaceLocationValue | null =>
        header.cwd === undefined ? null : { location: HOST_LOCATION, path: header.cwd },
      apply: (state, event): WorkspaceLocationValue | null =>
        event.type === 'working-directory/change'
          ? { location: event.data.location ?? HOST_LOCATION, path: event.data.cwd }
          : state,
      wire: { viewSchema: workspaceLocationValueSchema.nullable(), view: state => state },
    })

    ctx.systemPrompt.context({
      name: 'working-directory:current',
      order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
      required: true,
      interpolate: false,
      text: context => context.agent === undefined ? '' : this.contextText(context.agent),
    })
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      if (context.agent === undefined) return next()
      await this.ensure(context.agent, context.signal)
      const assembly = await next()
      this.lifecycle.signal.throwIfAborted()
      const text = this.contextText(context.agent)
      const contribution = assembly.contexts.find(entry => entry.name === 'working-directory:current')
      if (contribution === undefined) assembly.contexts.unshift({ name: 'working-directory:current', text, interpolate: false })
      else {
        contribution.text = text
        contribution.interpolate = false
      }
      return assembly
    }, { prepend: true })
    ctx.effect(() => async () => {
      this.lifecycle.abort(new Error('working-directory service disposed'))
      await Promise.allSettled(this.operations)
    })
  }

  /**
   * Read the committed directory without filesystem I/O.
   * @param session - Session whose directory is requested.
   * @returns its effective absolute directory.
   */
  get(session: Session): string {
    return this.ctx.sessionProjections.stateOf(session, 'workingDirectory')?.cwd
      ?? session.header.cwd
      ?? this.defaultDirectory
  }

  /**
   * Read the Session's execution location without filesystem I/O.
   * Resolves the committed `working-directory/change` location first, then live parent
   * inheritance or registered legacy location sources when no event has recorded a location yet,
   * defaulting to `{ kind: 'host' }`.
   * @param session - Session whose execution location is requested.
   * @returns its effective {@link WorkspaceLocation}.
   */
  location(session: Session): WorkspaceLocation {
    return this.readLocation(session, new Set())
  }

  /**
   * Commit a `{ location, path }` relocation synchronously in one durable event without Host filesystem I/O.
   * @param agent - live or unpublished Agent owning the Session.
   * @param target - target execution location and absolute path in that location's semantics.
   * @returns the normalized committed `{ location, path }` pair.
   * @throws when the service or Agent is disposed, or when `target.path` is not absolute for `target.location`.
   */
  relocate(agent: Agent, target: WorkspaceLocationValue): WorkspaceLocationValue {
    this.lifecycle.signal.throwIfAborted()
    agent.ctx.fiber.assertActive()
    if (target.path.length === 0) throw new Error('working-directory: path must not be empty')
    if (target.location.kind === 'host') {
      if (!isAbsolute(target.path)) {
        throw new Error(`working-directory: host path must be absolute: ${JSON.stringify(target.path)}`)
      }
    } else if (!posix.isAbsolute(target.path)) {
      throw new Error(`working-directory: remote path must be POSIX absolute: ${JSON.stringify(target.path)}`)
    }
    const normalizedPath = target.location.kind === 'host'
      ? target.path
      : normalizeRemotePosixPath(target.path)
    const state = this.ctx.sessionProjections.stateOf(agent.session, 'workingDirectory')
    const previous = this.get(agent.session)
    if (state?.location !== null && state?.location !== undefined
      && sameLocation(state.location, target.location)
      && previous === normalizedPath) {
      return { location: target.location, path: normalizedPath }
    }
    agent.session.append('working-directory/change', { cwd: normalizedPath, location: target.location })
    if (previous !== normalizedPath) {
      this.queueNotice(agent, previous, normalizedPath, false)
    }
    return { location: target.location, path: normalizedPath }
  }

  /**
   * Validate the current directory, delegating non-Host Sessions to their registered execution realm
   * without touching the Host filesystem, and restoring the original project on Host when a Host subdirectory disappeared.
   * For unlocated legacy Sessions, repairs the location once from registered sources before checking the Host disk.
   * @param agent - live or unpublished Agent owning the Session.
   * @param signal - cancellation for filesystem or remote-realm inspection.
   * @returns the existing directory; recovery or legacy repair is committed before fulfillment.
   * A notice failure is warned without reverting the committed state.
   * @throws WorkingDirectoryNotOnHostError when neither the directory nor the original project exists on this computer,
   *   or the remote realm's typed connection error when a non-Host target cannot be reached.
   */
  ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    return this.serialize(agent, signal, async (control) => {
      const state = this.ctx.sessionProjections.stateOf(agent.session, 'workingDirectory')
      let current = this.get(agent.session)
      let effectiveLocation = state?.location ?? null

      if (effectiveLocation === null) {
        const inferred = this.inferNonHostLocation(agent.session, new Set([agent.session]))
        if (inferred !== undefined && inferred.kind !== 'host') {
          current = normalizeRemotePosixPath(current)
          agent.session.append('working-directory/change', { cwd: current, location: inferred })
          effectiveLocation = inferred
        }
      }

      if (effectiveLocation !== null && effectiveLocation.kind !== 'host') {
        const realm = this.resolveRealm(agent, effectiveLocation)
        if (realm === undefined) return current
        const remoteDir = await realm.ensure(control)
        control.throwIfAborted()
        agent.ctx.fiber.assertActive()
        return remoteDir
      }

      const exists = await this.isHostDirectory(current, control)
      control.throwIfAborted()
      agent.ctx.fiber.assertActive()
      if (exists) {
        if (this.ctx.sessionProjections.stateOf(agent.session, 'workingDirectory')?.cwd === null) {
          agent.session.append('working-directory/change', { cwd: current })
        }
        return current
      }

      const original = agent.session.header.cwd ?? this.defaultDirectory
      if (original === current || !await this.isHostDirectory(original, control)) {
        throw folderNotOnHost(this.ctx, current)
      }
      const restored = await this.directory(original, original, control)
      this.commit(agent, restored, true, control)
      return restored
    })
  }

  /**
   * Change one Session's directory without changing existing processes or permissions.
   * For non-Host Sessions, delegates to the registered remote realm (or resolves in POSIX syntax before realm activation)
   * without touching the Host filesystem.
   * @param agent - live or unpublished Agent owning the Session.
   * @param path - absolute path or a path relative to its current directory.
   * @param signal - cancellation before the durable change.
   * @returns the canonical absolute directory, committed before fulfillment.
   * A notice failure is warned; the next request still receives the committed directory.
   * @throws when the requested path is not an existing directory.
   */
  set(agent: Agent, path: string, signal?: AbortSignal): Promise<string> {
    return this.serialize(agent, signal, async (control) => {
      if (path.length === 0) throw new Error('working-directory: cd must not be empty')
      const effectiveLocation = this.location(agent.session)
      if (effectiveLocation.kind !== 'host') {
        const realm = this.resolveRealm(agent, effectiveLocation)
        if (realm?.set !== undefined) {
          const updated = await realm.set(path, control)
          control.throwIfAborted()
          agent.ctx.fiber.assertActive()
          return updated
        }
        const previous = this.get(agent.session)
        const target = normalizeRemotePosixPath(posix.resolve(previous, path))
        const state = this.ctx.sessionProjections.stateOf(agent.session, 'workingDirectory')
        if (state?.location === null || state?.location === undefined
          || !sameLocation(state.location, effectiveLocation)
          || previous !== target) {
          agent.session.append('working-directory/change', { cwd: target, location: effectiveLocation })
          if (previous !== target) this.queueNotice(agent, previous, target, false)
        }
        return target
      }
      const directory = await this.directory(path, this.get(agent.session), control)
      this.commit(agent, directory, false, control)
      return directory
    })
  }

  /**
   * Resolve an existing folder of this computer without changing any Session.
   * @param path - absolute folder path.
   * @param signal - cancellation of the filesystem reads.
   * @returns the canonical path of the folder.
   * @throws WorkingDirectoryNotOnHostError when this computer has no such folder.
   */
  hostFolder(path: string, signal: AbortSignal): Promise<string> {
    return this.directory(path, path, signal)
  }

  /**
   * Name another directory in the model context for Agents whose tools run outside the Host, for example in an
   * isolated environment.
   * @param provider - returns the directory to name for an Agent, or undefined to name the Session directory.
   *   The first provider that returns a directory wins.
   * @returns the disposer that removes the provider.
   */
  registerAgentDirectory(provider: (agent: Agent) => string | undefined): () => void {
    this.providers.add(provider)
    return () => { this.providers.delete(provider) }
  }

  /**
   * Register a legacy location lookup source consulted once on resume or read for Sessions whose log
   * predates explicit `location` fields on `working-directory/change`.
   * @param source - returns the non-Host {@link WorkspaceLocation} owning `session`, or `undefined` when unknown.
   * @param options - pass `{ prepend: true }` to consult this source ahead of previously registered sources.
   * @returns the disposer that removes the source.
   */
  registerLocationSource(
    source: (session: Session) => WorkspaceLocation | undefined,
    options?: { readonly prepend?: boolean },
  ): () => void {
    if (options?.prepend === true) this.locationSources.unshift(source)
    else this.locationSources.push(source)
    return () => {
      const index = this.locationSources.indexOf(source)
      if (index !== -1) this.locationSources.splice(index, 1)
    }
  }

  /**
   * Register an execution realm handling `ensure` and `set` for non-Host Sessions.
   * @param provider - returns a {@link WorkingDirectoryRealm} when it owns `(agent, location)`, or `undefined`.
   * @returns the disposer that removes the realm provider.
   */
  registerRealm(provider: (agent: Agent, location: WorkspaceLocation) => WorkingDirectoryRealm | undefined): () => void {
    this.realms.add(provider)
    return () => { this.realms.delete(provider) }
  }

  private readLocation(session: Session, seen: Set<Session>): WorkspaceLocation {
    const state = this.ctx.sessionProjections.stateOf(session, 'workingDirectory')
    if (state?.location !== null && state?.location !== undefined) return state.location
    const inferred = this.inferNonHostLocation(session, seen)
    return inferred ?? HOST_LOCATION
  }

  private inferNonHostLocation(session: Session, seen: Set<Session>): WorkspaceLocation | undefined {
    seen.add(session)
    const parentId = session.header.parentSession
    if (parentId !== undefined) {
      const parent = this.ctx.get('sessions')?.get(parentId)
      if (parent !== undefined && !seen.has(parent)) {
        const parentLocation = this.readLocation(parent, seen)
        if (parentLocation.kind !== 'host') return parentLocation
      }
    }
    for (const source of this.locationSources) {
      const resolved = source(session)
      if (resolved !== undefined && resolved.kind !== 'host') return resolved
    }
    return undefined
  }

  private resolveRealm(agent: Agent, location: WorkspaceLocation): WorkingDirectoryRealm | undefined {
    for (const provider of this.realms) {
      const realm = provider(agent, location)
      if (realm !== undefined) return realm
    }
    return undefined
  }

  private contextText(agent: Agent): string {
    const named = [...this.providers].map(provider => provider(agent)).find(directory => directory !== undefined)
    return `Current working directory: ${JSON.stringify(named ?? this.get(agent.session))}.`
  }

  /** A folder that cannot be read is an error of its own, never a missing folder. */
  private async isHostDirectory(path: string, signal: AbortSignal): Promise<boolean> {
    const info = await this.ctx.fs.stat(await this.ctx.fs.resolve(path, { signal }), signal)
    return info?.type === 'directory'
  }

  private async directory(path: string, cwd: string, signal: AbortSignal): Promise<string> {
    const target = await this.ctx.fs.resolve(path, { cwd, signal })
    const info = await this.ctx.fs.stat(target, signal)
    signal.throwIfAborted()
    if (info?.type !== 'directory') {
      throw folderNotOnHost(this.ctx, path)
    }
    return this.ctx.fs.processPath(target)
  }

  private commit(agent: Agent, directory: string, recovered: boolean, signal: AbortSignal): void {
    signal.throwIfAborted()
    agent.ctx.fiber.assertActive()
    const state = this.ctx.sessionProjections.stateOf(agent.session, 'workingDirectory')
    const wasNonHost = state?.location !== null && state?.location !== undefined && state.location.kind !== 'host'
    const previous = this.get(agent.session)
    if (previous === directory && !wasNonHost) return
    agent.session.append(
      'working-directory/change',
      wasNonHost ? { cwd: directory, location: HOST_LOCATION } : { cwd: directory },
    )
    if (previous !== directory) {
      this.queueNotice(agent, previous, directory, recovered)
    }
  }

  private queueNotice(agent: Agent, previous: string, directory: string, recovered: boolean): void {
    const notice = createUserMessage({
      content: [{
        type: 'text',
        text: workingDirectoryNotice(previous, directory, recovered),
      }],
      source: { kind: 'working-directory' },
    })
    try {
      agent.inject(notice)
    } catch (error) {
      this.ctx.logger.warn(`working-directory: committed ${JSON.stringify(directory)}, but could not queue its notice: ${String(error)}`)
    }
  }

  private serialize<T>(agent: Agent, signal: AbortSignal | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const session = agent.session
    const control = signal === undefined
      ? this.lifecycle.signal
      : AbortSignal.any([this.lifecycle.signal, signal])
    const operation = (this.pending.get(session) ?? Promise.resolve()).then(() => {
      control.throwIfAborted()
      agent.ctx.fiber.assertActive()
      return action(control)
    })
    const settled = operation.finally(() => this.operations.delete(settled))
    this.operations.add(settled)
    this.pending.set(session, settled.then(() => {}, () => {}))
    return settled
  }
}

export default WorkingDirectoryService
