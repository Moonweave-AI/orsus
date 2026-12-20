/**
 * Atomic DAG batch execution engine (`workspace_batch`) with `$ops.<stepId>.<path>` template substitution,
 * reverse-order compensating rollback on failure, and composite `workspace.batch-inverse` undo support.
 * @module @moonweaveai/orsus-experimental-workspace-domain/batch
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { storedInverseSchema, type StoredInverse } from './schema.ts'
import type { ActFailure, ActResult, BatchActResult, BatchOperationInput, EntityPatch, WorkspaceActor } from './types.ts'
import { ActivityId } from './types.ts'

/** Space ledger undo operation name for composite batch rollbacks. */
export const WORKSPACE_BATCH_INVERSE_OPERATION = 'workspace.batch-inverse'

/** Stored payload for reversing an entire committed batch in reverse order. */
export const storedBatchInverseSchema = z.object({
  steps: z.array(storedInverseSchema),
})

/** Stored value of {@link storedBatchInverseSchema}. */
export type StoredBatchInverse = z.infer<typeof storedBatchInverseSchema>

const EXACT_REF_RE = /^\$ops\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)$/u
const INLINE_REF_RE = /\$ops\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)/gu

function readPath(root: unknown, path: string): unknown {
  let cursor: unknown = root
  for (const segment of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    if (Array.isArray(cursor)) {
      const idx = Number(segment)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) return undefined
      cursor = cursor[idx]
      continue
    }
    if (typeof cursor === 'object') {
      cursor = (cursor as Record<string, unknown>)[segment]
      continue
    }
    return undefined
  }
  return cursor
}

function resolveTemplates(
  value: unknown,
  resultsByKey: ReadonlyMap<string, JsonValue>,
): { readonly ok: true; readonly value: JsonValue } | { readonly ok: false; readonly message: string } {
  if (typeof value === 'string') {
    const exact = EXACT_REF_RE.exec(value)
    if (exact !== null && exact[1] !== undefined && exact[2] !== undefined) {
      const stepKey = exact[1]
      const path = exact[2]
      if (!resultsByKey.has(stepKey)) {
        return { ok: false, message: `Batch template reference '${value}' points to unknown or unexecuted step '${stepKey}'.` }
      }
      const resolved = readPath(resultsByKey.get(stepKey), path)
      if (resolved === undefined) {
        return { ok: false, message: `Batch template reference '${value}' resolved to undefined at path '${path}'.` }
      }
      return { ok: true, value: resolved as JsonValue }
    }
    if (value.includes('$ops.')) {
      let missingError: string | undefined
      const replaced = value.replace(INLINE_REF_RE, (full, stepKey: string, path: string) => {
        if (!resultsByKey.has(stepKey)) {
          missingError = `Batch template reference '${full}' points to unknown or unexecuted step '${stepKey}'.`
          return full
        }
        const resolved = readPath(resultsByKey.get(stepKey), path)
        if (resolved === undefined) {
          missingError = `Batch template reference '${full}' resolved to undefined at path '${path}'.`
          return full
        }
        return typeof resolved === 'string' || typeof resolved === 'number' || typeof resolved === 'boolean'
          ? String(resolved)
          : JSON.stringify(resolved)
      })
      if (missingError !== undefined) return { ok: false, message: missingError }
      return { ok: true, value: replaced }
    }
    return { ok: true, value }
  }
  if (Array.isArray(value)) {
    const out: JsonValue[] = []
    for (const item of value) {
      const res = resolveTemplates(item, resultsByKey)
      if (!res.ok) return res
      out.push(res.value)
    }
    return { ok: true, value: out }
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(value)) {
      const res = resolveTemplates(v, resultsByKey)
      if (!res.ok) return res
      out[k] = res.value
    }
    return { ok: true, value: out }
  }
  return { ok: true, value: value as JsonValue }
}

/** Hooks supplied by {@link WorkspaceDomain} to run steps, rollback inverses, and record composite undo. */
export interface BatchExecutorHost {
  hasAction(action: string): boolean
  runStep(
    action: string,
    input: JsonValue,
    actor: WorkspaceActor,
    options: {
      readonly force: boolean
      readonly sessionId?: string
      readonly approvedBy?: string
      readonly record: boolean
      readonly isUndo?: boolean
    },
  ): Promise<{ readonly result: ActResult; readonly inverse?: StoredInverse }>
  recordBatchActivity(
    actor: WorkspaceActor,
    count: number,
    firstTarget: { readonly kind: string; readonly id: string },
    inverses: readonly StoredInverse[],
  ): Promise<ActivityId>
}

/**
 * Execute an ordered batch of workspace operations atomically with `$ops.<id>.<field>` template substitution.
 * If any step fails, every prior step with an inverse is compensated in strict reverse order.
 * @param host - engine callbacks.
 * @param operations - ordered operations to execute.
 * @param actor - acting human or agent.
 * @param options - optional force/session/approval context.
 * @returns batch result containing all step outputs or rollback details.
 */
export async function executeWorkspaceBatch(
  host: BatchExecutorHost,
  operations: readonly BatchOperationInput[],
  actor: WorkspaceActor,
  options: { readonly force?: boolean; readonly sessionId?: string; readonly approvedBy?: string } = {},
): Promise<BatchActResult> {
  if (operations.length === 0) {
    return {
      ok: false,
      failedIndex: 0,
      failure: { ok: false, status: 'invalid', reason: { key: 'batch.empty' } },
      rolledBackCount: 0,
    }
  }

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i]
    if (op === undefined) continue
    if (!host.hasAction(op.action)) {
      return {
        ok: false,
        failedIndex: i,
        ...(op.id === undefined ? {} : { failedId: op.id }),
        failure: {
          ok: false,
          status: 'invalid',
          reason: { key: 'act.unknown-action', params: { action: op.action } },
        },
        rolledBackCount: 0,
      }
    }
  }

  const resultsByKey = new Map<string, JsonValue>()
  const stepValues: { readonly id?: string; readonly action: string; readonly value: JsonValue }[] = []
  const allPatches: EntityPatch[] = []
  const appliedInverses: StoredInverse[] = []

  const rollbackAll = async (): Promise<number> => {
    let rolledBack = 0
    for (let i = appliedInverses.length - 1; i >= 0; i -= 1) {
      const inv = appliedInverses[i]
      if (inv === undefined) continue
      try {
        const undone = await host.runStep(inv.action, inv.input, actor, {
          force: true,
          record: false,
          isUndo: true,
          ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
        })
        if (undone.result.ok) rolledBack += 1
      } catch (_rollbackError: unknown) {
        // Continue rolling back remaining earlier steps even if one inverse fails.
      }
    }
    return rolledBack
  }

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i]
    if (op === undefined) continue
    const resolvedInput = resolveTemplates(op.input, resultsByKey)
    if (!resolvedInput.ok) {
      const rolledBackCount = await rollbackAll()
      const failure: ActFailure = {
        ok: false,
        status: 'invalid',
        reason: { key: 'batch.template-error', params: { detail: resolvedInput.message } },
        remediation: { hint: resolvedInput.message },
      }
      return {
        ok: false,
        failedIndex: i,
        ...(op.id === undefined ? {} : { failedId: op.id }),
        failure,
        rolledBackCount,
      }
    }

    const step = await host.runStep(op.action, resolvedInput.value, actor, {
      force: op.force === true || options.force === true,
      record: false,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
    })

    if (!step.result.ok) {
      const rolledBackCount = await rollbackAll()
      return {
        ok: false,
        failedIndex: i,
        ...(op.id === undefined ? {} : { failedId: op.id }),
        failure: step.result,
        rolledBackCount,
      }
    }

    resultsByKey.set(String(i), step.result.value)
    if (op.id !== undefined && op.id.trim() !== '') {
      resultsByKey.set(op.id.trim(), step.result.value)
    }
    stepValues.push({
      ...(op.id === undefined ? {} : { id: op.id }),
      action: op.action,
      value: step.result.value,
    })
    allPatches.push(...step.result.patches)
    if (step.inverse !== undefined) appliedInverses.push(step.inverse)
  }

  const firstPatch = allPatches[0]
  const target = firstPatch === undefined
    ? { kind: 'batch', id: 'batch' }
    : { kind: firstPatch.kind, id: String(firstPatch.id) }
  const activityId = await host.recordBatchActivity(actor, operations.length, target, appliedInverses)

  return {
    ok: true,
    id: activityId,
    results: stepValues,
    patches: allPatches,
    ...(appliedInverses.length === 0 ? {} : { undoId: activityId }),
  }
}
