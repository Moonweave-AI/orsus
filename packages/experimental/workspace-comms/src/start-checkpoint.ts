/**
 * The checkpoint every Session saves before its first turn can change a file. The capture runs beside the first
 * model request and the first tool call waits for it, for at most `startCheckpointTimeoutMs`. A Session whose files
 * cannot be saved keeps a record with the reason. Only these records are removed by the age and count limits.
 * @module @moonweaveai/orsus-experimental-workspace-comms/start-checkpoint
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-tools'
import { bumpPatch, type CommsContext } from './core.ts'
import type { CheckpointRecord } from './schema.ts'
import { CHECKPOINT_KIND, spaceOfProductSession, type SessionSnapshotsFace } from './sessions.ts'

/** Limits of the automatic start checkpoints. */
export interface StartCheckpointLimits {
  /** Longest a capture runs before it is cancelled, in milliseconds. */
  readonly startCheckpointTimeoutMs: number
  /** Most files a workspace may hold to be captured. */
  readonly startCheckpointMaxFiles: number
  /** Most bytes those files may hold together. */
  readonly startCheckpointMaxBytes: number
  /** Most automatic checkpoints kept; older ones are removed. */
  readonly startCheckpointKeep: number
  /** Days an automatic checkpoint is kept. */
  readonly startCheckpointKeepDays: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Record id of the start checkpoint of a product Session.
 * @param sessionId - product Session.
 * @returns the id, the same on every call, so a Session has at most one.
 */
export const startCheckpointId = (sessionId: string): string => `cp_start_${sessionId}`

function announce(c: CommsContext, sessionId: string, patch: ReturnType<typeof bumpPatch>): void {
  const bound = [...c.domain.table('session').entries()].map(([, row]) => row).find(row => row.sessionId === sessionId)
  const space = spaceOfProductSession(c, sessionId) ?? bound?.spaceId
  for (const id of space === undefined ? c.registry.listSpaces().map(row => row.id) : [space]) {
    c.workspace.announce(id, [patch])
  }
}

/**
 * Save a start checkpoint for every new Session.
 * @param ctx - Host context whose Agent and tool events are observed.
 * @param c - communication context.
 * @param limits - time, size and retention limits.
 * @returns a disposer that cancels running captures and waits for them.
 */
export function registerStartCheckpoints(ctx: Context, c: CommsContext, limits: StartCheckpointLimits): () => Promise<void> {
  const table = () => c.domain.table('checkpoint')
  const snapshots = (): SessionSnapshotsFace | undefined => ctx.get('sessionSnapshots') as SessionSnapshotsFace | undefined
  const fresh = new Set<string>()
  const pending = new Map<string, Promise<void>>()
  const running = new Set<AbortController>()
  let closed = false

  const prune = async (): Promise<void> => {
    const cutoff = c.now() - limits.startCheckpointKeepDays * DAY_MS
    const automatic = [...table().entries()].map(([, row]) => row)
      // A restored checkpoint is what undoing that restore compares with.
      .filter(row => row.auto === true && row.status !== 'reverted' && row.failure?.code !== 'saving')
      .sort((a, b) => b.at - a.at)
    const expired = automatic.filter((row, index) => index >= limits.startCheckpointKeep || row.at < cutoff)
    for (const row of expired) {
      const sessionId = row.productSession ?? row.session
      if (row.snapshot !== undefined) {
        const released = await snapshots()?.release(sessionId, row.snapshot)
        if (released?.ok === false) {
          ctx.logger.warn(`workspace-comms: start checkpoint of ${sessionId} left its Git ref: ${released.code} ${released.detail}`)
        }
      }
      await table().delete(row.id)
      announce(c, sessionId, bumpPatch(c, CHECKPOINT_KIND, row.id, 'drop'))
    }
  }

  const save = async (sessionId: string): Promise<void> => {
    const id = startCheckpointId(sessionId)
    const record: CheckpointRecord = {
      id, spaceId: spaceOfProductSession(c, sessionId) ?? '$unassigned', session: sessionId, productSession: sessionId,
      title: '', at: c.now(), kind: 'checkpoint', status: 'open', by: 'system', auto: true,
      failure: { code: 'saving', detail: '' },
    }
    await table().put(id, record)
    const limit = new AbortController()
    running.add(limit)
    const timer = setTimeout(() => { limit.abort() }, limits.startCheckpointTimeoutMs)
    timer.unref()
    const expired = new Promise<{ ok: false; code: 'timed-out'; detail: string }>((settle) => {
      limit.signal.addEventListener('abort', () => { settle({ ok: false, code: 'timed-out', detail: '' }) }, { once: true })
    })
    try {
      const service = snapshots()
      const captured = service === undefined
        ? { ok: false as const, code: 'snapshots-unavailable', detail: '' }
        : await Promise.race([
          service.capture(sessionId, {
            signal: limit.signal, maxFiles: limits.startCheckpointMaxFiles, maxBytes: limits.startCheckpointMaxBytes,
          }),
          expired,
        ])
      const { failure: _saving, ...saved } = record
      await table().put(id, captured.ok
        ? { ...saved, snapshot: captured.id }
        : { ...saved, failure: { code: captured.code, detail: captured.detail } })
      announce(c, sessionId, bumpPatch(c, CHECKPOINT_KIND, id))
      await prune()
    } finally {
      clearTimeout(timer)
      running.delete(limit)
    }
  }

  const begin = (agent: Agent, turn: number): void => {
    const sessionId = agent.id
    const isNew = fresh.delete(sessionId) || turn === 1
    // A subagent works in its parent's files, which the parent saved before it could delegate.
    if (closed || !isNew || agent.session.header.origin === 'subagent' || table().get(startCheckpointId(sessionId)) !== undefined) return
    const task = save(sessionId)
      .catch((error: unknown) => { ctx.logger.warn(`workspace-comms: start checkpoint of ${sessionId} failed: ${String(error)}`) })
      .finally(() => { pending.delete(sessionId) })
    pending.set(sessionId, task)
  }

  // A record still being saved when the Host stopped never received its files.
  for (const [, row] of table().entries()) {
    if (row.failure?.code !== 'saving') continue
    void table().put(row.id, { ...row, failure: { code: 'interrupted', detail: '' } })
      .catch((error: unknown) => { ctx.logger.warn(`workspace-comms: could not close an interrupted start checkpoint: ${String(error)}`) })
  }

  const disposers = [
    ctx.on('agent/created', ({ agent, source }) => {
      if (source === 'startup') fresh.add(agent.id)
      return undefined
    }),
    ctx.on('agent/disposed', ({ agent }) => { fresh.delete(agent.id) }),
    ctx.on('agent/pre-step', async ({ agent, turn }, next) => {
      begin(agent, turn)
      return next()
    }),
    ctx.on('tools/execute', async (exec, next) => {
      await (exec.agent === undefined ? undefined : pending.get(exec.agent.id))
      return next()
    }),
  ]
  return async () => {
    closed = true
    for (const dispose of disposers) dispose()
    for (const limit of running) limit.abort()
    await Promise.all(pending.values())
  }
}
