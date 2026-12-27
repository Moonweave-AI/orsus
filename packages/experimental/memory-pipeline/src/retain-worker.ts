/** Own one bounded, scoped sweep of durable raw-source projection work. */

import { randomUUID } from 'node:crypto'
import { EmbeddedMemoryError, type SettleRetainJobInput } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryPipeline } from './pipeline.ts'
import type { projectSourceScenes } from './consolidate.ts'
import { flushSessionMemCells, retainCheckpointCovers, type RetainDeps } from './retain.ts'
import { runSourceEmbeddingPage, type SourceEmbeddingIdentity } from './source-embeddings.ts'
import type { PrincipalContext } from './types.ts'

type WorkerOptions = ({ readonly jobType: 'encode' } | {
  readonly jobType?: 'segment' | 'encode' | undefined
  readonly projectScenes: (input: Parameters<typeof projectSourceScenes>[2]) => Promise<void>
}) & { readonly sessionId?: string | undefined }

function priorPageCount(value: unknown, resumed: boolean): number {
  return resumed && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * Claim one trigger, run a bounded projection step, and settle its exact lease.
 * @param deps - Storage, encoder, writer, limits, and authorized Retain machinery.
 * @param principal - Current trusted service principal with explicit scope grants.
 * @param workerId - Identity of the host worker holding the lease.
 * @param options - Scope-neutral job filter and required authoring projection callback.
 * @returns Whether a trigger was claimed.
 */
export async function processNextRetainJob(
  deps: RetainDeps, principal: PrincipalContext, workerId: string, options: WorkerOptions,
): Promise<boolean> {
  if (principal.actor_type !== 'service') {
    throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Retain leases require a maintenance service grant.' })
  }
  const namespaces = principal.writable_namespaces.filter(scope => principal.allowed_namespaces.includes(scope))
  const { storage, telemetry } = deps
  // A segment job claimed while the hourly model limit is used up would only spend one of its attempts.
  const blocked = (deps.modelBlockedForMs?.() ?? 0) > 0
  if (blocked && options.jobType === 'segment') return false
  const jobType = blocked ? 'encode' : options.jobType
  const job = await storage.claimRetainJob({
    tenant_id: principal.tenant_id,
    namespaces,
    worker_id: workerId,
    lease_duration_ms: deps.config.retain.worker_lease_ms,
    ...(jobType === undefined ? {} : { job_types: [jobType] }),
    ...(options.sessionId === undefined ? {} : { session_id: options.sessionId }),
  })
  if (job === null) return false
  if (job.status === 'dead') return true

  const namespace = job.namespace
  const { session_id, target_seq, observation_id, acl_version, stage } = job.payload
  if (!namespaces.includes(namespace) || job.tenant_id !== principal.tenant_id) {
    throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Retain lease has no authorized scope.' })
  }
  const fail = (code: string): SettleRetainJobInput['outcome'] =>
    ({ status: 'failed', code, retry_delay_ms: deps.config.retain.worker_retry_ms })
  const process = async (): Promise<SettleRetainJobInput['outcome']> => {
    if (job.payload['namespace'] !== namespace || typeof acl_version !== 'number' || !Number.isSafeInteger(acl_version)) {
      return { status: 'invalid' }
    }
    const tenantId = principal.tenant_id
    const scope = await storage.getScopeState(tenantId, namespace)
    if (scope.acl_version !== acl_version) return { status: 'revoked' }
    if (scope.read_barrier_until !== null && Date.parse(scope.read_barrier_until) > Date.now()) return fail('READ_BARRIER')
    const isReindex = job.job_type === 'encode' && stage === 'source_dense_scope'
    const hasSource = typeof session_id === 'string' && session_id.length > 0 && typeof observation_id === 'string'
      && typeof target_seq === 'number' && Number.isSafeInteger(target_seq) && target_seq > 0
    if (!isReindex) {
      if (!hasSource) return { status: 'invalid' }
      const [source] = await storage.listSessionObservations(tenantId, namespace, session_id, target_seq, 1)
      if (source?.observation_id !== observation_id) return { status: 'revoked' }
    }

    if (job.job_type === 'encode') {
      const expectedSpace = job.payload['embedding_space_id']
      const expectedFingerprint = job.payload['model_fingerprint']
      const expectedEpoch = job.payload['deletion_epoch']
      let expectedEncoder: SourceEmbeddingIdentity | undefined
      if (isReindex) {
        if (typeof expectedSpace !== 'string' || typeof expectedFingerprint !== 'string' || typeof expectedEpoch !== 'number'
          || !Number.isSafeInteger(expectedEpoch)) return { status: 'invalid' }
        if (expectedEpoch !== scope.deletion_epoch) return { status: 'revoked' }
        expectedEncoder = { embedding_space_id: expectedSpace, model_fingerprint: expectedFingerprint }
      }
      const passageId = job.result_ref?.['passage_id']
      const start = job.result_ref?.['start_code_point']
      const space = job.result_ref?.['embedding_space_id']
      const fingerprint = job.result_ref?.['model_fingerprint']
      const resume = typeof passageId === 'string' && typeof start === 'number' && Number.isSafeInteger(start) && start >= 0
        && typeof space === 'string' && typeof fingerprint === 'string'
        ? { passage_id: passageId, start_code_point: start, embedding_space_id: space, model_fingerprint: fingerprint }
        : undefined
      const result = await runSourceEmbeddingPage(deps, {
        tenant_id: tenantId,
        namespace,
        observation_id: !isReindex && hasSource ? observation_id : undefined,
        expected_encoder: expectedEncoder,
        expected_scope_epoch: scope.deletion_epoch,
        expected_acl_version: acl_version,
        ...(resume === undefined ? {} : { resume }),
      })
      if (!('embedding_space_id' in result)) {
        return result.state === 'encoder_superseded' ? { status: 'revoked' } : fail('SOURCE_ENCODER_UNAVAILABLE')
      }
      const progress = {
        embedding_space_id: result.embedding_space_id, model_fingerprint: result.model_fingerprint,
        skipped_too_large: priorPageCount(job.result_ref?.['skipped_too_large'], result.resumed) + result.skipped_too_large,
        indexed: priorPageCount(job.result_ref?.['indexed'], result.resumed) + result.indexed,
        already_indexed: priorPageCount(job.result_ref?.['already_indexed'], result.resumed) + result.already_indexed,
      }
      if (result.next !== undefined) return { status: 'continue', progress: { ...result.next, ...progress } }
      return progress.skipped_too_large > 0 ? { status: 'partial', progress } : { status: 'complete', progress }
    }

    if (!hasSource || !('projectScenes' in options)) return { status: 'invalid' }
    const readCheckpoint = () => storage.getRetainCheckpoint(tenantId, namespace, session_id)
    const initialCheckpoint = await readCheckpoint()
    if (retainCheckpointCovers(initialCheckpoint, target_seq)) {
      if (!(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, session_id, target_seq))) {
        return { status: 'invalid' }
      }
    } else {
      const result = await flushSessionMemCells(deps, principal, { namespace, session_id }, {
        maxWindows: 1,
        pageSize: deps.config.retain.worker_observation_page_size,
        expectedAclVersion: acl_version,
        expectedScopeEpoch: scope.deletion_epoch,
      })
      if (result.derivation_failure !== undefined) return fail(result.derivation_failure.code)
      const afterCheckpoint = await readCheckpoint()
      if (!retainCheckpointCovers(afterCheckpoint, target_seq)) return { status: 'continue' }
      if (!(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, session_id, target_seq))) {
        return { status: 'invalid' }
      }
    }
    await options.projectScenes({
      tenant_id: tenantId, namespace, session_id, sequence: target_seq, observation_id,
      expected_scope_epoch: scope.deletion_epoch, expected_acl_version: acl_version,
    })
    return { status: 'complete' }
  }

  let outcome: SettleRetainJobInput['outcome']
  try {
    outcome = await process()
  } catch (error) {
    if (error instanceof MemoryPipelineError && error.code === 'FORBIDDEN_SCOPE') {
      outcome = { status: 'revoked' }
    } else if ((error instanceof MemoryPipelineError || error instanceof EmbeddedMemoryError) && error.code === 'SOURCE_REVOKED') {
      const scope = await storage.getScopeState(job.tenant_id, namespace)
      outcome = scope.acl_version !== acl_version ? { status: 'revoked' } : fail(error.code)
    } else {
      outcome = fail(error instanceof MemoryPipelineError ? error.code : 'RETAIN_PROJECTION_FAILED')
    }
  }
  await storage.settleRetainJob({
    tenant_id: principal.tenant_id, namespace, job_id: job.job_id, worker_id: workerId, fence: job.fence, outcome,
  })
  telemetry.incrementCounter('memory_retain_worker_settlement_total', 1, { job_type: job.job_type, outcome: outcome.status })
  return true
}

/**
 * Poll source encoding and semantic jobs independently and await both active steps on disposal.
 * @param options - Pipeline, startup grants, and the host's failure reporter.
 * @returns The asynchronous lifecycle disposer.
 */
export function startRetainWorker(options: ({
  readonly pipeline: MemoryPipeline
  readonly pollMs?: number
} | {
  readonly pipeline: () => MemoryPipeline
  readonly pollMs: number
}) & {
  readonly principals: readonly PrincipalContext[] | (() => readonly PrincipalContext[])
  readonly reportFailure: () => void
}): () => Promise<void> {
  const { pipeline, principals: grants, reportFailure } = options
  const delay = options.pollMs ?? (typeof pipeline === 'function' ? pipeline() : pipeline).config.retain.worker_poll_ms
  const resolvePrincipals = () => typeof grants === 'function' ? grants() : grants

  const startLane = (jobType: 'encode' | 'segment'): (() => Promise<void>) => {
    const workerId = randomUUID()
    let offset = 0
    let scopeRound = 0
    let stopped = false
    const isStopped = () => stopped
    let timer: ReturnType<typeof setTimeout> | undefined
    let active: Promise<void> | undefined

    const run = async (): Promise<void> => {
      const count = resolvePrincipals().length
      if (count === 0) return
      const current = typeof pipeline === 'function' ? pipeline() : pipeline
      const calls = Math.min(count, current.config.maintenance.max_replay_jobs_per_run)
      for (let index = 0; index < calls && !stopped; index += 1) {
        const principals = resolvePrincipals()
        if (principals.length === 0) break
        if (offset >= principals.length) {
          offset = 0
          scopeRound += 1
        }
        const principal = principals[offset]
        offset += 1
        if (principal?.actor_type !== 'service') continue
        if (jobType === 'encode') {
          const scopes = principal.allowed_namespaces.filter(namespace => principal.writable_namespaces.includes(namespace))
          const namespace = scopes.length === 0 ? undefined : scopes[scopeRound % scopes.length]
          if (namespace !== undefined) {
            try {
              await current.scheduleSourceEncodingReindex(principal, namespace)
            } catch (_error) {
              reportFailure()
            }
          }
        }

        if (isStopped()) break
        const currentPrincipal = resolvePrincipals()[offset - 1]
        if (currentPrincipal?.actor_type === 'service' && currentPrincipal.tenant_id === principal.tenant_id
          && currentPrincipal.principal_id === principal.principal_id) {
          try {
            await current.processNextRetainJob(currentPrincipal, workerId, { jobType })
          } catch (_error) {
            reportFailure()
          }
        }
      }
    }
    const schedule = (wait: number) => {
      timer = setTimeout(() => {
        active = run().catch(reportFailure).finally(() => {
          active = undefined
          if (!stopped) schedule(delay)
        })
      }, wait)
      timer.unref()
    }
    if (typeof grants === 'function' || grants.length > 0) schedule(0)
    return async () => {
      stopped = true
      clearTimeout(timer)
      await active
    }
  }
  const stopEncoding = startLane('encode')
  const stopAuthoring = startLane('segment')
  return async () => {
    await Promise.all([stopEncoding(), stopAuthoring()])
  }
}
