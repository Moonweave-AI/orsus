/** Dispatch of structured model requests: deadline, transient retry and model-run record. */

import { MemoryPipelineError } from './errors.ts'
import type { MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { withTransientRetry } from './utils.ts'

type ModelRequest = Parameters<MemoryModelPort['generateJson']>[0]

/** Ports and runtime limits a structured model request uses. */
export interface ModelTaskDeps {
  readonly models: Pick<MemoryModelPort, 'generateJson'>
  readonly storage: Pick<MemoryStoragePort, 'recordModelRun'>
  readonly config: {
    readonly runtime: {
      readonly llm_deadline_ms: number
      readonly retain_max_output_tokens: number
      readonly transient_retry_attempts: number
      readonly transient_retry_base_ms: number
    }
  }
}

/**
 * Await a storage call that belongs to a Retain model task.
 * @param call - the running storage call.
 * @returns the storage result.
 * @throws MemoryPipelineError that lets the task be repeated, because the model's answer is not at fault.
 */
export async function awaitTaskStorage<T>(call: Promise<T>): Promise<T> {
  try {
    return await call
  } catch (error: unknown) {
    if (error instanceof MemoryPipelineError) throw error
    throw new MemoryPipelineError({
      code: 'DEPENDENCY_UNAVAILABLE', message: 'The memory store failed during a model task.', cause: error,
    })
  }
}

/**
 * Run one Retain Writer or Resolver request with the configured output ceiling, deadline and retries.
 * @param deps - model, storage and runtime ports.
 * @param tenantId - tenant that owns the model-run record.
 * @param inputSourceIds - observation IDs the request is derived from.
 * @param prepare - builds the request before each attempt; it may throw to stop the task.
 * @returns schema-validated JSON and the recorded model run.
 */
export async function runRetainModelTask(
  deps: ModelTaskDeps,
  tenantId: string,
  inputSourceIds: ModelRequest['input_source_ids'],
  prepare: () => Promise<Omit<ModelRequest, 'input_source_ids' | 'max_output_tokens' | 'deadline_ms'>>,
): ReturnType<MemoryModelPort['generateJson']> {
  const generated = await withTransientRetry(
    async () => {
      const task = await prepare()
      return deps.models.generateJson({
        ...task,
        input_source_ids: inputSourceIds,
        max_output_tokens: deps.config.runtime.retain_max_output_tokens,
        deadline_ms: deps.config.runtime.llm_deadline_ms,
      })
    },
    {
      maxRetries: deps.config.runtime.transient_retry_attempts,
      baseMs: deps.config.runtime.transient_retry_base_ms,
    },
  )
  await awaitTaskStorage(deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId }))
  return generated
}

/**
 * Run one query-time Router request with the configured deadline and at most one retry.
 * @param deps - model, storage and runtime ports.
 * @param tenantId - tenant that owns the model-run record.
 * @param request - request without its deadline.
 * @returns schema-validated JSON and the recorded model run.
 */
export async function runRouterModelTask(
  deps: ModelTaskDeps,
  tenantId: string,
  request: Omit<ModelRequest, 'deadline_ms'>,
): ReturnType<MemoryModelPort['generateJson']> {
  const generated = await withTransientRetry(
    () => deps.models.generateJson({ ...request, deadline_ms: deps.config.runtime.llm_deadline_ms }),
    {
      maxRetries: Math.min(1, deps.config.runtime.transient_retry_attempts),
      baseMs: deps.config.runtime.transient_retry_base_ms,
    },
  )
  await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId })
  return generated
}
