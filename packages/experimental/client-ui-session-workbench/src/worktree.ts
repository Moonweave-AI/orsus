/**
 * `/api/workbench.worktree`: the worktree a Session works in. The route is exact, so only the owner of the Host
 * reaches it, as with the other Git actions of the workbench.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/worktree
 */

import { isAbsolute, relative, sep } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type {} from '@moonweaveai/orsus-api-session-controller'
import type { WorktreeRefused, WorktreeService } from '@moonweaveai/orsus-experimental-worktree'
import type {} from '@moonweaveai/orsus-working-directory'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { resolveProjectSessionCwd } from './cwd.ts'
import { resolveSessionWorld } from './environment.ts'
import { captureSessionFiles, discardNewCheckout, writeSessionFiles, type SessionFiles } from './snapshots.ts'
import type { WorkbenchWorktreeRequest, WorkbenchWorktreeResult, WorkbenchWorktreeState } from './types.ts'

type OpenRequest = Extract<WorkbenchWorktreeRequest, { action: 'open' }>

const refusal = (code: string, detail = ''): { readonly ok: false; readonly code: string; readonly detail: string } =>
  ({ ok: false, code, detail })

// Matched by name: the worktree package is an optional Host plugin this package only types against.
const isRefusal = (error: unknown): error is WorktreeRefused => error instanceof Error && error.name === 'WorktreeRefused'

function parseRequest(value: unknown): WorkbenchWorktreeRequest | undefined {
  if (typeof value !== 'object' || value === null || !('sessionId' in value) || !('action' in value)) return undefined
  const { sessionId, action } = value
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  if (action === 'leave') return { sessionId, action }
  if (action === 'remove') return { sessionId, action, confirm: 'confirm' in value && value.confirm === true }
  if (action !== 'open' || !('branch' in value) || typeof value.branch !== 'string' || !('create' in value)) return undefined
  const open: OpenRequest = { sessionId, action, branch: value.branch, create: value.create === true }
  if (!('carryFrom' in value)) return open
  const { carryFrom } = value
  return typeof carryFrom === 'string' && carryFrom !== '' && open.create ? { ...open, carryFrom } : undefined
}

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

const within = (root: string, path: string): boolean => {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

async function liveAgent(ctx: Context, sessionId: string): Promise<Agent | undefined> {
  const id = sessionId as SessionId
  const live = ctx.get('agents')?.get(id)
  if (live !== undefined) return live
  const resolved = await ctx.get('sessionController')?.resolveAgent(id)
  return resolved !== undefined && 'agent' in resolved ? resolved.agent : undefined
}

const workingDirectoryOf = (ctx: Context, agent: Agent): Context['workingDirectory'] | undefined =>
  ctx.get('agentPresets')?.serviceFor(agent, 'workingDirectory') ?? agent.ctx.get('workingDirectory')

/** Whether another live Session currently works inside `path`. */
function usedByAnother(ctx: Context, sessionId: string, path: string): boolean {
  return (ctx.get('agents')?.list() ?? []).some((other) => {
    if (other.id === sessionId) return false
    const directory = workingDirectoryOf(ctx, other)?.get(other.session)
    return directory !== undefined && within(path, directory)
  })
}

/** Open a new branch that starts with the source Session's files; a failure removes the worktree and branch again. */
async function openWithFiles(
  ctx: Context, worktrees: WorktreeService, workingDirectory: Context['workingDirectory'], agent: Agent, project: string,
  request: OpenRequest, source: string, signal: AbortSignal,
): Promise<WorkbenchWorktreeResult> {
  if (await resolveProjectSessionCwd(ctx, source) !== project) {
    return refusal('carry-failed', 'the source Session works in another project')
  }
  let files: SessionFiles
  try {
    files = await captureSessionFiles(ctx, source, signal)
  } catch (error: unknown) {
    return refusal('carry-failed', reason(error))
  }
  const opened = await worktrees.openForSession(project, request.sessionId, request, signal)
  try {
    await writeSessionFiles(ctx, opened.path, files, signal)
    // Read again: the project directory's place in the checkout may exist only now that the files are there.
    const directory = await worktrees.sessionDirectory(project, request.sessionId) ?? opened.directory
    await workingDirectory.set(agent, directory, signal)
    return { ok: true }
  } catch (error: unknown) {
    await worktrees.leaveSession(project, request.sessionId)
    await discardNewCheckout(ctx, project, opened.path, request.branch)
    return refusal('carry-failed', reason(error))
  }
}

async function act(
  ctx: Context, worktrees: WorktreeService, project: string, request: WorkbenchWorktreeRequest,
): Promise<WorkbenchWorktreeResult> {
  const agent = await liveAgent(ctx, request.sessionId)
  if (agent === undefined) return refusal('session-unavailable')
  const workingDirectory = workingDirectoryOf(ctx, agent)
  if (workingDirectory === undefined) return refusal('unavailable')
  const run = async (signal: AbortSignal): Promise<WorkbenchWorktreeResult> => {
    switch (request.action) {
      case 'open': {
        if (request.carryFrom !== undefined) {
          return openWithFiles(ctx, worktrees, workingDirectory, agent, project, request, request.carryFrom, signal)
        }
        const opened = await worktrees.openForSession(project, request.sessionId, request, signal)
        await workingDirectory.set(agent, opened.directory, signal)
        return { ok: true }
      }
      case 'leave':
        await worktrees.leaveSession(project, request.sessionId)
        await workingDirectory.set(agent, project, signal)
        return { ok: true }
      case 'remove': {
        const removed = await worktrees.removeForSession(project, request.sessionId, {
          confirm: request.confirm === true,
          usedByAnother: path => usedByAnother(ctx, request.sessionId, path),
          sessionExists: async id => ctx.get('sessions')?.get(id as SessionId) !== undefined
            || await ctx.get('sessionPersistence')?.stat(id as SessionId) !== undefined,
        }, signal)
        if (!removed.ok) return removed
        await workingDirectory.set(agent, project, signal)
        return { ok: true }
      }
    }
  }
  let done: Promise<WorkbenchWorktreeResult>
  try {
    // No turn may start while the Session changes folders.
    done = agent.runMaintenance(run)
  } catch (_busy) {
    return refusal('session-running')
  }
  return done
}

/**
 * Handle `GET` (state and branches) and `POST` (open, leave, remove) of a Session's worktree.
 * @param request - authenticated request from the Host owner.
 * @param ctx - Host Cordis context; `worktrees` is optional.
 * @returns a {@link WorkbenchWorktreeState} or {@link WorkbenchWorktreeResult} as JSON.
 */
export async function handleWorkbenchWorktree(request: Request, ctx: Context): Promise<Response> {
  let parsed: WorkbenchWorktreeRequest | undefined
  let sessionId: string
  if (request.method === 'GET') {
    sessionId = new URL(request.url).searchParams.get('sessionId') ?? ''
  } else {
    try {
      parsed = parseRequest(await request.json())
    } catch (_badJson) {
      parsed = undefined
    }
    if (parsed === undefined) return Response.json(refusal('bad-request'), { status: 400 })
    sessionId = parsed.sessionId
  }
  const worktrees = ctx.get('worktrees')
  if (worktrees === undefined) return Response.json(refusal('unavailable'))
  if (resolveSessionWorld(ctx, sessionId).kind !== 'host') return Response.json(refusal('environment'))
  const project = await resolveProjectSessionCwd(ctx, sessionId)
  if (project === undefined) return Response.json(refusal('no-workspace'))
  try {
    const answer: WorkbenchWorktreeState | WorkbenchWorktreeResult = parsed === undefined
      ? { ok: true, ...await worktrees.sessionState(project, sessionId) }
      : await act(ctx, worktrees, project, parsed)
    return Response.json(answer)
  } catch (error: unknown) {
    if (isRefusal(error)) return Response.json(refusal(error.code, error.detail))
    return Response.json(refusal('git-failed', reason(error)))
  }
}
