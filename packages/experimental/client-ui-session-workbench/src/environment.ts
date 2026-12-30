/**
 * Host routes that let the workbench Files and Terminal tabs read the environment a Session's Agent is bound to.
 * A Session bound to an isolated environment lists, reads and writes files through that environment's
 * helper connection; a Session in the Host world keeps the Host routes. A bound Session whose lease is
 * gone fails closed instead of showing Host files.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/environment
 */

import { posix } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment/binding'
import {
  entriesSchema,
  infoSchema,
  RemoteOperationError,
  targetSchema,
  writeResultSchema,
  type RemoteHelperConnection as HelperConnection,
} from '@moonweaveai/orsus-remote-helper'
import type {} from '@moonweaveai/orsus-subprocess'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  WorkbenchEnvironment,
  WorkbenchEnvironmentEntry,
  WorkbenchEnvironmentListResponse,
  WorkbenchEnvironmentReadResponse,
  WorkbenchEnvironmentResponse,
  WorkbenchFileOp,
  WorkbenchFileResponse,
} from './types.ts'

/** Largest UTF-8 file the environment routes read or write, matching the Host file route. */
export const MAX_ENVIRONMENT_FILE_BYTES = 4 * 1024 * 1024

/** Error whose message is safe to show the user and whose status maps to the HTTP response. */
export class EnvironmentAccessError extends Error {
  /** HTTP status of the refusal. */
  readonly status: number

  /**
   * @param message - localizable-free English diagnostic with no Host path or helper detail.
   * @param status - HTTP status for the response.
   */
  constructor(message: string, status: number) {
    super(message)
    this.name = 'EnvironmentAccessError'
    this.status = status
  }
}

/** File operations of one environment workspace, confined to its absolute workspace path. */
export class EnvironmentWorkspace {
  /**
   * @param connection - helper connection of the leased environment.
   * @param workspacePath - absolute POSIX workspace path inside the environment.
   */
  constructor(private readonly connection: HelperConnection, private readonly workspacePath: string) {}

  /**
   * List the direct children of a directory.
   * @param path - workspace-relative directory, or `.` for the workspace root.
   * @param signal - request cancellation.
   * @returns children without targets, directories first is left to the caller.
   */
  async list(path: string, signal: AbortSignal): Promise<readonly WorkbenchEnvironmentEntry[]> {
    const target = await this.resolve(path, signal)
    const entries = await this.call('fs.list', { target }, entriesSchema, signal)
    return entries.map(entry => ({ name: entry.name, type: entry.type }))
  }

  /**
   * Read one UTF-8 text file.
   * @param path - workspace-relative file path.
   * @param signal - request cancellation.
   * @returns the file text.
   */
  async read(path: string, signal: AbortSignal): Promise<string> {
    const target = await this.resolve(path, signal)
    const info = await this.call('fs.stat', { target }, infoSchema.nullable(), signal)
    if (info === null) throw new EnvironmentAccessError('path not found', 404)
    if (info.type !== 'file') throw new EnvironmentAccessError('path is not a regular file', 400)
    if (info.size !== undefined && info.size > MAX_ENVIRONMENT_FILE_BYTES) {
      throw new EnvironmentAccessError(`file exceeds ${MAX_ENVIRONMENT_FILE_BYTES} byte limit`, 413)
    }
    return await this.call('fs.readText', { target }, stringSchema, signal)
  }

  /**
   * Write one UTF-8 text file inside the workspace.
   * @param path - workspace-relative file path.
   * @param content - complete new file text.
   * @param create - when true the file must not exist yet.
   * @param signal - request cancellation.
   * @returns the workspace-relative path written.
   */
  async write(path: string, content: string, create: boolean, signal: AbortSignal): Promise<string> {
    if (Buffer.byteLength(content, 'utf8') > MAX_ENVIRONMENT_FILE_BYTES) {
      throw new EnvironmentAccessError(`content exceeds ${MAX_ENVIRONMENT_FILE_BYTES} byte limit`, 400)
    }
    const relative = this.confine(path)
    if (relative === '.') throw new EnvironmentAccessError('cannot mutate the workspace root directory itself', 400)
    const target = await this.resolve(path, signal)
    await this.call('fs.write', {
      target,
      content,
      ...(create ? { expected: { kind: 'createIfAbsent' } } : {}),
      policy: { mode: 'workspace-write', workspaceRoot: this.workspacePath },
    }, writeResultSchema, signal)
    return relative
  }

  private confine(path: string): string {
    if (path.length === 0 || path.includes('\0')) throw new EnvironmentAccessError('path must be a non-empty string without NUL bytes', 400)
    const absolute = posix.isAbsolute(path) ? posix.normalize(path) : posix.join(this.workspacePath, path)
    const relative = posix.relative(this.workspacePath, absolute)
    if (relative === '..' || relative.startsWith('../') || posix.isAbsolute(relative)) {
      throw new EnvironmentAccessError(`path "${path}" resolves outside the workspace`, 403)
    }
    return relative === '' ? '.' : relative
  }

  private async resolve(path: string, signal: AbortSignal): Promise<{ targetKey: string; displayPath: string }> {
    const relative = this.confine(path)
    const absolute = relative === '.' ? this.workspacePath : posix.join(this.workspacePath, relative)
    return await this.call('fs.resolve', { path: absolute, cwd: this.workspacePath }, targetSchema, signal)
  }

  private async call<T>(method: string, params: unknown, result: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    try {
      return await this.connection.request(method, params, result, signal)
    } catch (error: unknown) {
      throw refusalOf(error, signal)
    }
  }
}

const stringSchema = z.string()

const REFUSALS: Readonly<Record<string, readonly [string, number]>> = {
  FS_NOT_FOUND: ['path not found', 404],
  FS_NOT_DIRECTORY: ['path is not a directory', 400],
  FS_NOT_TEXT: ['file is not UTF-8 text', 400],
  FS_NOT_REGULAR_FILE: ['path is not a regular file', 400],
  FS_TOO_LARGE: [`file exceeds ${MAX_ENVIRONMENT_FILE_BYTES} byte limit`, 413],
  FS_PERMISSION_DENIED: ['permission denied inside the environment', 403],
  FS_SANDBOX_DENIED: ['the environment sandbox refused this path', 403],
  FS_NOT_OBSERVED: ['path already exists', 409],
}

function refusalOf(error: unknown, signal: AbortSignal): EnvironmentAccessError {
  if (error instanceof EnvironmentAccessError) return error
  if (error instanceof RemoteOperationError && error.code !== undefined) {
    const known = REFUSALS[error.code]
    if (known !== undefined) return new EnvironmentAccessError(known[0], known[1])
  }
  if (signal.aborted) return new EnvironmentAccessError('request cancelled', 499)
  return new EnvironmentAccessError('the environment did not answer', 502)
}

/** How one Session's workbench reads files and terminals. */
export type SessionWorld =
  | { readonly kind: 'host' }
  | { readonly kind: 'environment'; readonly facts: WorkbenchEnvironment; readonly workspace: EnvironmentWorkspace }
  | { readonly kind: 'unavailable'; readonly reason: string }

const NOT_RUNNING = 'the Session environment is not running'
const NOT_RUNNING_CODE = 'environment-not-running'

/**
 * Whether the Session's log or its resident's charter says its tools belong in an isolated environment.
 * A Session that has no live Agent or no live binding must never fall back to the Host world when it does.
 */
function belongsToEnvironment(ctx: Context, sessionId: SessionId): boolean {
  const session = ctx.get('sessions')?.get(sessionId)
  const logged = session === undefined ? undefined : ctx.get('sessionProjections')?.stateOf(session, 'environmentBinding')
  if (logged !== undefined && (logged.failed || (logged.current !== null && logged.current.isolation !== 'same-world'))) return true
  const residentId = ctx.get('residentBindings')?.boundResidentId(sessionId)
  const section = residentId === undefined ? undefined : ctx.get('residents')?.get(residentId)?.charter.environment
  return section !== undefined && section.mode !== 'host'
}

/**
 * Decide which world a Session's workbench reads. Only a live Agent bound to an isolated environment
 * leaves the Host world. A Session that belongs to an isolated environment according to its log or its resident's
 * charter, but has no live Agent, no live binding, or an ended lease, is `unavailable`, never Host.
 * @param ctx - Host Cordis context.
 * @param sessionId - Session identifier received from the client.
 * @returns the Host world, the bound environment, or the reason the bound environment cannot be read.
 */
export function resolveSessionWorld(ctx: Context, sessionId: string): SessionWorld {
  const id = sessionId as SessionId
  const agent = ctx.get('agents')?.get(id)
  const binding = agent === undefined ? undefined : ctx.get('environmentBindings')?.current(agent)
  if (agent === undefined || binding === undefined) {
    return belongsToEnvironment(ctx, id) ? { kind: 'unavailable', reason: NOT_RUNNING } : { kind: 'host' }
  }
  const { connection } = binding.lease
  if (connection.kind === 'host') return { kind: 'host' }
  if (!binding.lease.active) return { kind: 'unavailable', reason: NOT_RUNNING }
  const { data } = binding
  return {
    kind: 'environment',
    workspace: new EnvironmentWorkspace(connection.connection, data.workspacePath),
    facts: {
      environmentId: data.environmentId,
      provider: data.provider,
      os: data.os,
      workspacePath: data.workspacePath,
      terminal: binding.mounted && ctx.get('agentPresets')?.serviceFor(agent, 'subprocess') !== undefined ? 'environment' : 'host',
      capabilities: { write: true, mkdir: false, delete: false },
    },
  }
}

type EnvironmentBody = WorkbenchEnvironmentResponse | WorkbenchEnvironmentListResponse | WorkbenchEnvironmentReadResponse

function json(body: EnvironmentBody, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' },
  })
}

function failure(error: unknown, signal: AbortSignal): Response {
  const refusal = refusalOf(error, signal)
  return json({ ok: false, error: refusal.message, ...(refusal.status === 413 ? { code: 'file-too-large' } : {}) }, refusal.status)
}

function queryOf(request: Request): URLSearchParams {
  return new URL(request.url, 'http://workbench.invalid').searchParams
}

/**
 * Handle `GET /api/workbench.environment`.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context.
 * @returns the bound environment facts, or `environment: null` for the Host world.
 */
export function handleWorkbenchEnvironment(request: Request, ctx: Context): Response {
  const sessionId = queryOf(request).get('sessionId') ?? ''
  if (sessionId.length === 0) return json({ ok: false, error: 'sessionId is required' }, 400)
  const world = resolveSessionWorld(ctx, sessionId)
  if (world.kind === 'environment') {
    return json({ ok: true, environment: world.facts })
  }
  const id = sessionId as SessionId
  const session = ctx.get('sessions')?.get(id)
  const logged = session === undefined ? undefined : ctx.get('sessionProjections')?.stateOf(session, 'environmentBinding')
  if (logged?.current !== null && logged?.current !== undefined && logged.current.isolation !== 'same-world') {
    const rec = logged.current
    return json({
      ok: true,
      environment: {
        environmentId: rec.environmentId,
        provider: rec.provider,
        os: rec.os,
        workspacePath: rec.workspacePath,
        terminal: 'environment',
        capabilities: { write: true, mkdir: true, delete: true },
      },
    })
  }
  const registry = ctx.get('workspaceRegistry' as string) as {
    readonly list?: () => readonly {
      readonly path: string
      readonly sessionIds: readonly SessionId[]
      readonly location?: { readonly kind: string; readonly profileId?: string; readonly environmentId?: string } | undefined
    }[]
  } | undefined
  const ws = registry?.list?.().find(item => item.sessionIds.includes(id))
  if (ws?.location !== undefined && ws.location.kind !== 'host') {
    const provider = ws.location.kind === 'ssh' ? 'ssh' : 'docker'
    const environmentId = ws.location.kind === 'environment'
      ? (ws.location.environmentId ?? ws.path)
      : `ssh:${ws.location.profileId ?? ws.path}`
    return json({
      ok: true,
      environment: {
        environmentId,
        provider,
        os: 'linux',
        workspacePath: ws.path,
        terminal: 'environment',
        capabilities: { write: true, mkdir: true, delete: true },
      },
    })
  }
  if (world.kind === 'unavailable') return json({ ok: false, error: world.reason, code: NOT_RUNNING_CODE }, 503)
  return json({ ok: true, environment: null })
}

async function withEnvironment<T extends EnvironmentBody>(
  request: Request,
  ctx: Context,
  run: (workspace: EnvironmentWorkspace, query: URLSearchParams) => Promise<T>,
): Promise<Response> {
  const query = queryOf(request)
  const sessionId = query.get('sessionId') ?? ''
  if (sessionId.length === 0) return json({ ok: false, error: 'sessionId is required' }, 400)
  const world = resolveSessionWorld(ctx, sessionId)
  if (world.kind === 'unavailable') return json({ ok: false, error: world.reason }, 503)
  if (world.kind === 'host') return json({ ok: false, error: 'the Session is not bound to an isolated environment' }, 409)
  try {
    return json(await run(world.workspace, query))
  } catch (error: unknown) {
    return failure(error, request.signal)
  }
}

/**
 * Handle `GET /api/workbench.environment.list`.
 * @param request - authenticated incoming HTTP request with `sessionId` and optional `path`.
 * @param ctx - Host Cordis context.
 * @returns the children of the requested directory inside the bound environment.
 */
export function handleWorkbenchEnvironmentList(request: Request, ctx: Context): Promise<Response> {
  return withEnvironment<Extract<WorkbenchEnvironmentListResponse, { ok: true }>>(request, ctx, async (workspace, query) => ({
    ok: true,
    entries: await workspace.list(query.get('path') ?? '.', request.signal),
  }))
}

/**
 * Handle `GET /api/workbench.environment.read`.
 * @param request - authenticated incoming HTTP request with `sessionId` and `path`.
 * @param ctx - Host Cordis context.
 * @returns the UTF-8 text of the requested file inside the bound environment.
 */
export function handleWorkbenchEnvironmentRead(request: Request, ctx: Context): Promise<Response> {
  return withEnvironment<Extract<WorkbenchEnvironmentReadResponse, { ok: true }>>(request, ctx, async (workspace, query) => ({
    ok: true,
    text: await workspace.read(query.get('path') ?? '', request.signal),
  }))
}

/**
 * Perform a file mutation inside a bound environment. Folder creation and deletion need helper operations
 * the protocol does not have, so they are refused instead of being emulated.
 * @param workspace - the bound environment's workspace.
 * @param op - requested operation.
 * @param path - workspace-relative path.
 * @param content - UTF-8 content for `write` and `create`.
 * @param signal - request cancellation.
 * @returns the HTTP response body and status.
 */
export async function executeEnvironmentFileOp(
  workspace: EnvironmentWorkspace,
  op: WorkbenchFileOp,
  path: string,
  content: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly body: WorkbenchFileResponse; readonly status: number }> {
  if (op === 'mkdir' || op === 'delete') {
    return { body: { ok: false, error: `${op} is not available inside an environment` }, status: 501 }
  }
  try {
    const written = await workspace.write(path, content ?? '', op === 'create', signal)
    return { body: { ok: true, path: written }, status: 200 }
  } catch (error: unknown) {
    if (error instanceof EnvironmentAccessError) return { body: { ok: false, error: error.message }, status: error.status }
    return { body: { ok: false, error: 'environment request failed' }, status: 500 }
  }
}
