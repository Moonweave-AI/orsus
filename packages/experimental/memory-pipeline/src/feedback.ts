/** Attribute feedback to the exact live versions rendered in a reader-bound Context Pack. */
import type { ReaderFeedbackEffects, ReaderFeedbackTarget } from '@moonweaveai/orsus-experimental-memory-embedded'
import { fsrs6Step, type Fsrs6State } from '@moonweaveai/orsus-experimental-memory-math'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryStoragePort } from './ports.ts'
import type { ExposureReceipt, FeedbackEvent, FsrsMemoryState, PrincipalContext } from './types.ts'

function stepReview(before: FsrsMemoryState | null, rating: 1 | 2 | 3 | 4, reviewedAt: string): FsrsMemoryState {
  if (before !== null && before.algorithm !== 'FSRS-6') {
    throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'The active review history uses an unsupported algorithm' })
  }
  const previous: Fsrs6State | null = before?.last_reviewed_at == null ? null : {
    stabilityDays: before.stability_days,
    difficulty: before.difficulty,
    lastReviewedAtMs: Date.parse(before.last_reviewed_at),
    version: before.state_version,
    parameterFingerprint: before.parameter_hash,
    reviewKind: 'probe_review',
  }
  const { state } = fsrs6Step(previous, rating, Date.parse(reviewedAt), { reviewKind: 'probe_review' })
  return {
    algorithm: 'FSRS-6',
    stability_days: state.stabilityDays,
    difficulty: state.difficulty,
    last_reviewed_at: new Date(state.lastReviewedAtMs).toISOString(),
    state_version: state.version,
    parameter_hash: state.parameterFingerprint,
  }
}

/**
 * Build effects that may be committed after the storage owner rechecks scope and version.
 * @param storage - authoritative memory storage.
 * @param principal - authenticated reader.
 * @param receipt - exact reader-bound Context Pack exposure.
 * @param event - validated feedback event.
 * @param now - current recording cutoff.
 * @returns Scoped targets and the deterministic probe transition.
 */
export async function planReaderFeedback(
  storage: MemoryStoragePort,
  principal: PrincipalContext,
  receipt: ExposureReceipt,
  event: FeedbackEvent,
  now: string,
): Promise<ReaderFeedbackEffects> {
  if (!Number.isFinite(Date.parse(event.observed_at))) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Feedback observed_at must be a valid timestamp' })
  }
  const rendered = new Set(receipt.reader_presented_ids ?? [])
  const writable = principal.writable_namespaces.filter(namespace => Object.hasOwn(receipt.scope_epochs, namespace))
  const ids = new Set<string>()
  const items = new Map<string, FeedbackEvent['items'][number]>()
  for (const [index, item] of event.items.entries()) {
    const reward = item.attributed_reward
    if (reward !== null && (!Number.isFinite(reward) || reward < -1 || reward > 1)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Attributed reward must lie in [-1, 1]',
        details: { field: `items[${String(index)}].attributed_reward` },
      })
    }
    if (ids.has(item.memory_version_id)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Submit one feedback item for each memory version',
        details: { field: `items[${String(index)}].memory_version_id` },
      })
    }
    ids.add(item.memory_version_id)
    if (item.presented && item.utilized === true && rendered.has(item.memory_version_id)) {
      items.set(item.memory_version_id, item)
    }
  }
  const targets: ReaderFeedbackTarget[] = []
  if (items.size > 0 && writable.length > 0) {
    const verified = await storage.verifyLiveCandidates(principal.tenant_id, writable, [...items.keys()], { relation: 'any' }, now)
    for (const [id, candidate] of verified) {
      const item = items.get(id)
      const kind = candidate.object_kind
      if (item === undefined || (kind !== 'fact' && kind !== 'episode' && kind !== 'procedure')) continue
      const trustedProbe = kind === 'fact' && principal.is_trusted_verifier === true && event.feedback_source === 'environment_verifier'
        && item.attribution_method === 'tool_outcome' && item.factual_validity === 'supported' && item.evidence_refs.length > 0
      targets.push({
        memory_type: kind,
        memory_id: candidate.object_id,
        version_id: id,
        revision: candidate.revision,
        namespace: candidate.namespace,
        reward: item.attributed_reward,
        rating: trustedProbe ? item.fsrs_probe_rating : undefined,
      })
    }
  }
  return { targets, scope_epochs: receipt.scope_epochs, writable_namespaces: writable, review: stepReview }
}
