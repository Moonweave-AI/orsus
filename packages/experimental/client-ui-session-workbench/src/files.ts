/**
 * Authenticated file mutation handler for `POST /api/workbench.file`, strictly confined to Session `cwd`.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/files
 */

import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { confinePath, PathConfinementError, resolveSessionCwd } from './cwd.ts'
import { executeEnvironmentFileOp, resolveSessionWorld } from './environment.ts'
import type { WorkbenchFileOp, WorkbenchFileResponse } from './types.ts'

const MAX_CONTENT_BYTES = 4 * 1024 * 1024
const VALID_OPS = new Set<WorkbenchFileOp>(['write', 'create', 'mkdir', 'delete'])

function jsonResponse(body: WorkbenchFileResponse, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
  })
}

function isFileOp(value: unknown): value is WorkbenchFileOp {
  return typeof value === 'string' && VALID_OPS.has(value as WorkbenchFileOp)
}

function errorCodeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

/**
 * Perform a confined UTF-8 file or directory mutation inside a resolved workspace root.
 * @param cwd - absolute workspace root directory.
 * @param op - operation (`write`, `create`, `mkdir`, or `delete`).
 * @param targetPath - workspace-relative or absolute path inside `cwd`.
 * @param content - UTF-8 content for `write` and `create`.
 * @returns canonical POSIX relative path affected.
 */
export async function executeWorkbenchFileOp(
  cwd: string,
  op: WorkbenchFileOp,
  targetPath: string,
  content?: string,
): Promise<string> {
  const confined = await confinePath(cwd, targetPath)
  if (confined.relativePath.length === 0) {
    throw new PathConfinementError('INVALID_PATH', 'cannot mutate the workspace root directory itself')
  }
  if ((op === 'write' || op === 'create') && content !== undefined && Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    throw new PathConfinementError('INVALID_PATH', `content exceeds ${MAX_CONTENT_BYTES} byte limit`)
  }
  switch (op) {
    case 'write': {
      let existingIsDir = false
      try {
        existingIsDir = (await lstat(confined.absolutePath)).isDirectory()
      } catch (_missing) {
        // File does not exist yet; writeFile will create it after ensuring parent directory exists.
      }
      if (existingIsDir) throw new PathConfinementError('INVALID_PATH', `target "${confined.relativePath}" is a directory`)
      await mkdir(dirname(confined.absolutePath), { recursive: true })
      await writeFile(confined.absolutePath, content ?? '', 'utf8')
      return confined.relativePath
    }
    case 'create': {
      await mkdir(dirname(confined.absolutePath), { recursive: true })
      await writeFile(confined.absolutePath, content ?? '', { encoding: 'utf8', flag: 'wx' })
      return confined.relativePath
    }
    case 'mkdir': {
      await mkdir(confined.absolutePath, { recursive: true })
      return confined.relativePath
    }
    case 'delete': {
      await rm(confined.absolutePath, { recursive: true, force: false })
      return confined.relativePath
    }
  }
}

/**
 * Handle `POST /api/workbench.file` requests against the calling Session's workspace.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context.
 * @returns JSON response naming the mutated relative path or error.
 */
export async function handleWorkbenchFile(request: Request, ctx: Context): Promise<Response> {
  let payload: unknown
  try {
    payload = await request.json()
  } catch (_badJson) {
    return jsonResponse({ ok: false, error: 'invalid JSON body' }, 400)
  }
  if (typeof payload !== 'object' || payload === null) {
    return jsonResponse({ ok: false, error: 'JSON object body required' }, 400)
  }
  const record = payload as Record<string, unknown>
  const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : ''
  const op = record['op']
  const path = typeof record['path'] === 'string' ? record['path'] : ''
  const content = typeof record['content'] === 'string' ? record['content'] : undefined
  if (sessionId.length === 0 || !isFileOp(op) || path.length === 0) {
    return jsonResponse({ ok: false, error: 'sessionId, valid op, and path are required' }, 400)
  }
  if (op === 'write' && content === undefined) {
    return jsonResponse({ ok: false, error: 'content is required for write' }, 400)
  }
  const world = resolveSessionWorld(ctx, sessionId)
  if (world.kind === 'unavailable') return jsonResponse({ ok: false, error: world.reason }, 503)
  if (world.kind === 'environment') {
    const outcome = await executeEnvironmentFileOp(world.workspace, op, path, content, request.signal)
    return jsonResponse(outcome.body, outcome.status)
  }
  const cwd = await resolveSessionCwd(ctx, sessionId)
  if (cwd === undefined) {
    return jsonResponse({ ok: false, error: 'session workspace directory not found' }, 404)
  }
  try {
    const mutated = await executeWorkbenchFileOp(cwd, op, path, content)
    return jsonResponse({ ok: true, path: mutated })
  } catch (error: unknown) {
    if (error instanceof PathConfinementError) {
      return jsonResponse({ ok: false, error: error.message }, error.code === 'OUTSIDE_WORKSPACE' ? 403 : 400)
    }
    const code = errorCodeOf(error)
    if (code === 'EEXIST') return jsonResponse({ ok: false, error: 'path already exists' }, 409)
    if (code === 'ENOENT') return jsonResponse({ ok: false, error: 'path not found' }, 404)
    if (code === 'EISDIR') return jsonResponse({ ok: false, error: 'target is a directory' }, 400)
    return jsonResponse({ ok: false, error: error instanceof Error ? error.message : 'file operation failed' }, 500)
  }
}
