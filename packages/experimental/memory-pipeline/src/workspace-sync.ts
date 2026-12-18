/** Explicit, scope-checked workspace intake through the same journal as live observations. */

import { setImmediate } from 'node:timers/promises'
import {
  MemoryError, type MemoryBackfillOptions, type MemoryBackfillResult, type MemoryScope, type MemoryWorkspaceSource,
} from '@moonweaveai/orsus-experimental-memory'
import { EmbeddedMemoryError } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from './errors.ts'
import { observationId } from './observation.ts'
import type { MemoryPipeline } from './pipeline.ts'
import type { PrincipalContext, QualifiedNamespace } from './types.ts'
import { sha256Hex } from './utils.ts'

interface Destination {
  readonly principal: PrincipalContext
  readonly namespace: QualifiedNamespace
  readonly adopted: () => void
}

/**
 * Accept only host-provided sources. Existing observations are the revision watermarks, including after restart.
 * @param pipeline - Pipeline pinned for this pass.
 * @param options - The verified caller and authorized source stream.
 * @param destination - Resolve an exact write grant and its background projection target.
 * @param assertActive - Reject storage switches or shutdown during a pass.
 * @returns Counts at durable source acceptance, before background Retain.
 */
export async function syncWorkspaceSources(
  pipeline: MemoryPipeline,
  options: MemoryBackfillOptions,
  destination: (scope: MemoryScope, session: string) => Destination,
  assertActive: () => void,
): Promise<MemoryBackfillResult> {
  const { spaceId, principalId, sources, authorize, signal, maxItemsPerSource } = options
  if (!spaceId || !principalId || sources === undefined || authorize === undefined
    || (maxItemsPerSource !== undefined && (!Number.isSafeInteger(maxItemsPerSource) || maxItemsPerSource < 1))) {
    throw new MemoryError('memory: workspace sync requires authorized Space sources', 'MEMORY_INVALID_REQUEST')
  }
  const check = (): void => {
    signal?.throwIfAborted()
    assertActive()
    authorize()
  }
  check()
  const epochs = new Map<QualifiedNamespace, number>()
  const pending = new Map<QualifiedNamespace, Destination>()
  const counts = new Map<MemoryWorkspaceSource['kind'], number>()
  let processedSources = 0
  let ingestedSources = 0
  let skippedWatermarks = 0
  let skippedSources = 0
  const pageSize = pipeline.config.retain.worker_observation_page_size
  const page: MemoryWorkspaceSource[] = []
  async function accept(batch: readonly MemoryWorkspaceSource[]): Promise<void> {
    check()
    const rows = batch.map((source) => {
      const scope: MemoryScope = source.kind === 'session'
        ? { layer: 'session', id: source.sessionId } : { layer: 'space', id: source.spaceId }
      const session = source.kind === 'session' ? source.sessionId : `orsus-workspace:${source.spaceId}`
      const target = destination(scope, session)
      const family = JSON.stringify([source.spaceId, source.kind, session, source.id])
      const sourceEventId = sha256Hex(JSON.stringify([family, sha256Hex(source.text)]))
      const uuid = sha256Hex(JSON.stringify([target.principal.tenant_id, target.namespace, sourceEventId]))
      return { target, session, source, family, sourceEventId, uuid }
    })
    const first = rows[0]
    if (first === undefined) return
    const tenant = first.target.principal.tenant_id
    const namespaces = [...new Set(rows.map(row => row.target.namespace))]
    const live = options.force === true ? [] : await pipeline.storage.getObservationsByIds(
      tenant, rows.map(row => observationId(row.uuid)), namespaces,
    )
    const revisions = new Set(live.map(row => row.source_event_id))
    for (const { target, session, source, family, sourceEventId, uuid } of rows) {
      if (revisions.has(sourceEventId)) {
        skippedWatermarks++
        continue
      }
      const { namespace, principal } = target
      let epoch = epochs.get(namespace)
      if (epoch === undefined) {
        epoch = (await pipeline.storage.getScopeState(tenant, namespace)).deletion_epoch
        epochs.set(namespace, epoch)
      }
      try {
        const receipt = await pipeline.ingest(principal, {
          namespace,
          session_id: session,
          source_id: 'orsus-workspace',
          source_event_id: sourceEventId,
          idempotency_key: `orsus-workspace:${sourceEventId}`,
          evidence_family_id: family,
          event_time: source.recordedAt,
          speaker_id: source.kind === 'session' ? source.speaker : source.kind,
          speaker_role: source.kind === 'session' ? source.role : 'external',
          source_kind: source.kind !== 'session' ? 'imported_record'
            : source.role === 'assistant' ? 'agent_output' : 'direct_statement',
          content: source.text,
          metadata: { workspace_kind: source.kind, workspace_id: source.id },
        }, {
          uuid,
          expectedScopeEpoch: epoch,
          recordedAt: source.recordedAt,
          authorize() {
            check()
            if (!source.readable()) throw new MemoryError('memory: workspace source access changed', 'MEMORY_INVALID_REQUEST')
          },
        })
        if (receipt.dedup_hit) skippedWatermarks++
        else {
          ingestedSources++
          pending.set(namespace, target)
        }
      } catch (error) {
        if (!(error instanceof EmbeddedMemoryError || error instanceof MemoryPipelineError) || error.code !== 'SOURCE_REVOKED') {
          throw error
        }
        skippedSources++
      }
    }
  }
  for await (const source of sources) {
    signal?.throwIfAborted()
    if (source.spaceId !== spaceId) throw new MemoryError('memory: workspace source is outside this Space', 'MEMORY_INVALID_REQUEST')
    const count = counts.get(source.kind) ?? 0
    if (maxItemsPerSource !== undefined && count >= maxItemsPerSource) continue
    counts.set(source.kind, count + 1)
    processedSources++
    if (!source.text.trim() || source.text.includes('\0') || !source.text.isWellFormed()
      || Buffer.byteLength(source.text) > pipeline.config.retain.max_observation_bytes) {
      skippedSources++
    } else {
      page.push(source)
    }
    if (processedSources % pageSize === 0) {
      await accept(page)
      page.length = 0
      await setImmediate()
      check()
    }
  }
  await accept(page)
  check()
  for (const target of pending.values()) target.adopted()
  return {
    processedSources, ingestedSources, skippedWatermarks, skippedSources,
    ingestedFacts: 0, ingestedEdges: 0, ingestedEpisodes: 0, updatedEntities: 0,
  }
}
