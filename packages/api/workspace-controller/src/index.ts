/** Host Workspace Remote owner: explicit commands and reconnect-safe state. */

import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Remote, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type {} from '@moonweaveai/orsus-api-remote-access'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { WorkspaceCommands } from './commands.ts'
import { DirectoryPickerController } from './directory-picker.ts'
import { WorkspaceFeed, workspaceView } from './feed.ts'
import { WorkspaceGitStatus } from './git-status.ts'
import { defaultWorkspaceDirectory, validateDocumentsDirectory } from './default-directory.ts'
import type {
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceBaseline,
  WorkspaceCreateRequest,
  WorkspaceCreateValue,
  WorkspaceDeleteRequest,
  WorkspaceDeleteValue,
  WorkspaceFollowFrame,
  WorkspaceGitStatusRequest,
  WorkspaceGitStatusValue,
  WorkspaceId,
  WorkspaceInsertBeforeRequest,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceRenameRequest,
  WorkspaceDeleteSessionRequest,
  WorkspaceDeleteSessionValue,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
} from './types.ts'

export type * from './types.ts'
export { DirectoryPickerController } from './directory-picker.ts'

/** First-use directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
  /** Maximum duration of one `gitStatus` command. */
  gitStatusTimeoutMs?: number
}

/** Directory policy after schema defaults have been applied. */
type ResolvedConfig = Config & { documentsLookupTimeoutMs: number; gitStatusTimeoutMs: number }

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host Workspace business API and Remote namespace owner. */
    workspaceController: WorkspaceController
  }
}

/** Host service backing the generated `ctx.remote.workspace` namespace. */
export class WorkspaceController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'workspaceRegistry']

  static Config: z<Config, ResolvedConfig> = z.object({
    documentsDirectory: z.string(),
    documentsLookupTimeoutMs: z.natural().min(1).default(10_000),
    gitStatusTimeoutMs: z.natural().min(1).default(5_000),
  })

  private readonly config: ResolvedConfig
  private readonly commands: WorkspaceCommands
  private readonly feed: WorkspaceFeed
  private readonly gitStatuses: WorkspaceGitStatus

  /**
   * @param ctx - Host context containing the Workspace registry.
   * @param config - first-use directory policy.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'workspaceController', { namespace: 'workspace' })
    ctx.typert.resources.register('workspace', { field: 'workspaceId' })
    this.config = WorkspaceController.Config(config)
    if (this.config.documentsDirectory !== undefined) validateDocumentsDirectory(this.config.documentsDirectory)
    this.commands = new WorkspaceCommands(ctx)
    this.feed = new WorkspaceFeed(ctx)
    this.gitStatuses = new WorkspaceGitStatus(ctx, this.config.gitStatusTimeoutMs)
    ctx.on('orsus-account/identity-changed' as never, (() => {
      this.feed.publishRefresh()
    }) as never)
    // This package is the Loader entry for both Remote owners it hosts: the
    // directory-picking seam is abstract and never an entry itself. The child
    // stays pending until a picking backend is composed, so a host without one
    // registers no picking namespace instead of answering an unservable verb.
    ctx.plugin(DirectoryPickerController)
  }

  /**
   * Create or idempotently resolve one Workspace over an existing directory.
   * @param request - directory path to register.
   * @returns the Workspace and whether this call created it.
   */
  @Remote('create')
  async create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue> {
    const result = await this.commands.create(request)
    if (accountScope(this.ctx) !== undefined) this.feed.publishRefresh()
    return result
  }

  /**
   * Initialize or reuse the default Workspace during first-use startup. The
   * directory name is fixed, so the Host never renames or relocates an
   * existing default; its initial title is that same name, which browser
   * consumers label in the reader's language.
   * @param signal - caller lifetime; cancels native directory lookup.
   * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
   */
  @Remote('initializeDefault')
  async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined> {
    const workspace = await this.ctx.workspaceRegistry.initializeDefault(async () => {
      const timeout = AbortSignal.timeout(this.config.documentsLookupTimeoutMs)
      return await defaultWorkspaceDirectory(
        this.config.documentsDirectory, AbortSignal.any([signal, timeout]),
      )
    })
    if (workspace === undefined) return undefined
    const account = accountScope(this.ctx)
    if (account !== undefined) {
      await account.noteWorkspace(String(workspace.id))
      this.feed.publishRefresh()
    }
    return { workspace: workspaceView(workspace) }
  }

  /**
   * Read the git status of one Workspace directory for the Session workspace line.
   * @param request - Workspace to read.
   * @param signal - caller lifetime; requests for one directory share a git command, which ends once all of them abort.
   * @returns branch, upstream distance, and change counts, or `repository: false` outside a git work tree.
   */
  @Remote('gitStatus')
  gitStatus(request: WorkspaceGitStatusRequest, signal: AbortSignal): Promise<WorkspaceGitStatusValue> {
    return this.gitStatuses.read(request, signal)
  }

  /**
   * Rename one Workspace to a unique non-blank title.
   * @param request - Workspace identity and proposed title.
   * @returns the updated Workspace projection.
   */
  @Remote('rename')
  rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue> {
    return this.commands.rename(request)
  }

  /**
   * Remove one Workspace registration while retaining files and Sessions.
   * @param request - Workspace identity to remove.
   * @returns deletion confirmation.
   */
  @Remote('delete')
  delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue> {
    return this.commands.delete(request)
  }

  /**
   * Move one Workspace within the registry display order.
   * @param request - moved Workspace and optional anchor.
   * @returns the complete resulting Workspace order.
   */
  @Remote('insertBefore')
  insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue> {
    return this.commands.insertBefore(request)
  }

  /**
   * Move one accounted Session within a Workspace.
   * @param request - Workspace, Session, and optional anchor identities.
   * @returns the updated Workspace projection.
   */
  @Remote('insertSessionBefore')
  insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    return this.commands.insertSessionBefore(request)
  }

  /**
   * Hide one known Session from Workspace grouping surfaces.
   * @param request - Session identity to archive.
   * @returns the complete resulting archive set.
   */
  @Remote('archiveSession')
  archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.archiveSession(request)
  }

  /**
   * Restore one archived Session to Workspace grouping surfaces.
   * @param request - Session identity to unarchive.
   * @returns the complete resulting archive set.
   */
  @Remote('unarchiveSession')
  unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.unarchiveSession(request)
  }

  /**
   * Remove one Session from active Workspace surfaces, unpinning it and stopping
   * running activity when requested.
   * @param request - Session identity to delete.
   * @returns the deleted Session id and resulting archive set.
   */
  @Remote('deleteSession')
  deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue> {
    return this.commands.deleteSession(request)
  }

  /**
   * Surface one known unarchived Session ahead of unpinned Sessions.
   * @param request - Session identity to pin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('pinSession')
  pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.pinSession(request)
  }

  /**
   * Remove one Session's pin without changing its saved Session order.
   * @param request - Session identity to unpin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('unpinSession')
  unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.unpinSession(request)
  }

  /**
   * Stream a complete Workspace baseline followed by ordered increments. A
   * non-owner receives only the Workspaces and Sessions `allows()` admits.
   * When a delivered Workspace is no longer admitted at its next change or
   * the next order change, the stream sends a `replace` frame with the
   * complete filtered state instead of a `remove`, because a Client never
   * resurrects a removed Workspace; a `remove` frame reports a deletion and
   * reaches only a Client that received that Workspace.
   * @param signal - generation cancellation.
   * @returns baseline followed by ordered Workspace increments.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    const access = this.ctx.remoteAccess
    const visibleWorkspaces = async (workspaceIds: readonly WorkspaceId[]): Promise<ReadonlySet<string>> => {
      const allowed = workspaceIds.filter(workspaceId => access.allows({ kind: 'workspace', id: workspaceId }))
      const account = accountScope(this.ctx)
      if (account === undefined) return new Set(allowed.map(String))
      return account.workspaceVisibleIds(allowed.map(String))
    }
    const visibleSessions = async (sessionIds: readonly SessionId[]): Promise<SessionId[]> => {
      const allowed = sessionIds.filter(sessionId => access.allows({ kind: 'session', id: sessionId }))
      const account = accountScope(this.ctx)
      if (account === undefined || allowed.length === 0) return allowed
      const visible = await account.sessionVisibleIds(allowed.map(String))
      return allowed.filter(sessionId => visible.has(String(sessionId)))
    }
    /** Workspaces this generation has delivered and not yet removed. */
    const delivered = new Set<WorkspaceId>()
    /** The admitted part of `value`; it becomes the delivered set. */
    const filtered = async (value: WorkspaceBaseline): Promise<WorkspaceBaseline> => {
      const visible = await visibleWorkspaces(value.items.map(item => item.workspaceId))
      const items = value.items.filter(item => visible.has(String(item.workspaceId)))
      delivered.clear()
      for (const item of items) delivered.add(item.workspaceId)
      const [filteredItems, archivedSessionIds, pinnedSessionIds] = await Promise.all([
        Promise.all(items.map(async item => ({ ...item, sessionIds: await visibleSessions(item.sessionIds) }))),
        visibleSessions(value.archivedSessionIds),
        visibleSessions(value.pinnedSessionIds),
      ])
      return { items: filteredItems, archivedSessionIds, pinnedSessionIds,
        ...await visibleDeleted(value.deletedSessionIds) }
    }
    /** The optional deleted field, holding only the Sessions this caller may see. */
    async function visibleDeleted(ids: WorkspaceBaseline['deletedSessionIds']): Promise<Pick<WorkspaceBaseline, 'deletedSessionIds'>> {
      const visible = ids === undefined ? [] : await visibleSessions(ids)
      return visible.length === 0 ? {} : { deletedSessionIds: visible }
    }
    for await (const frame of this.feed.follow(signal)) {
      switch (frame.type) {
        case 'baseline':
          yield { type: 'baseline', value: await filtered(frame.value) }
          break
        case 'replace':
          yield { type: 'replace', value: await filtered(frame.value) }
          break
        case 'upsert': {
          const workspaceId = frame.workspace.workspaceId
          const visible = await visibleWorkspaces([workspaceId])
          if (visible.has(String(workspaceId))) {
            delivered.add(workspaceId)
            yield { type: 'upsert', workspace: { ...frame.workspace, sessionIds: await visibleSessions(frame.workspace.sessionIds) } }
          } else if (delivered.has(workspaceId)) {
            yield { type: 'replace', value: await filtered(this.feed.baseline()) }
          }
          break
        }
        case 'remove':
          if (delivered.delete(frame.workspaceId)) yield frame
          break
        case 'order': {
          const visible = await visibleWorkspaces(frame.workspaceIds)
          if (frame.workspaceIds.some(workspaceId => delivered.has(workspaceId) && !visible.has(String(workspaceId)))) {
            yield { type: 'replace', value: await filtered(this.feed.baseline()) }
          } else {
            yield { type: 'order', workspaceIds: frame.workspaceIds.filter(workspaceId => visible.has(String(workspaceId))) }
          }
          break
        }
        case 'archived':
          yield { type: 'archived', archivedSessionIds: await visibleSessions(frame.archivedSessionIds),
            ...await visibleDeleted(frame.deletedSessionIds) }
          break
        case 'pinned':
          yield { type: 'pinned', pinnedSessionIds: await visibleSessions(frame.pinnedSessionIds) }
          break
        /* v8 ignore next -- closed follow-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

interface AccountWorkspaceScope {
  workspaceVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>
  noteWorkspace(id: string): Promise<void>
  sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>
}

/** Account service when mounted; absent in a workspace-only host. */
function accountScope(ctx: Context): AccountWorkspaceScope | undefined {
  const account = ctx.get('orsusAccount' as string) as Partial<AccountWorkspaceScope> | undefined
  if (typeof account?.workspaceVisibleIds !== 'function'
    || typeof account.noteWorkspace !== 'function'
    || typeof account.sessionVisibleIds !== 'function') {
    return undefined
  }
  return account as AccountWorkspaceScope
}

/* v8 ignore next 3 -- closed-union backstop. */
function assertNever(value: never): never {
  throw new Error(`unreachable Workspace follow frame: ${JSON.stringify(value)}`)
}

export default WorkspaceController
