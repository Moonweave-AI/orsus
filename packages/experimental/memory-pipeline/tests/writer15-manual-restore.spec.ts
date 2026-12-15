/** Restore exact stored assertion support through the product memory service. */

import { Context } from '@moonweaveai/cordis'
import { FactId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { groupAssertionSourceRefs } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it } from 'vitest'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import type { ProposedKnowledgeAction, SourceRef } from '../src/types.ts'
import { computePropositionKey, computeSlotKey } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

it('restores an exact assertion with its independent support sets and does not accept caller-authored sets', async () => {
  const ctx = new Context()
  const tenant = 'manual-restore'
  const resident = ResidentId('courier')
  const namespace = 'agent_private:courier'
  const principal = makePrincipal(tenant, [namespace], { principalId: resident })
  let recordedAt = Date.parse('2025-10-02T00:00:00.000Z')
  const { pipeline, storage } = createTestPipeline({ now: () => new Date(recordedAt) })
  const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId: tenant })
  try {
    await fiber
    const refs: SourceRef[] = []
    for (const [index, text] of ['I am the courier.', 'The courier carries a compass.', 'I carry a compass.'].entries()) {
      const key = 'origin-' + String(index)
      const receipt = await pipeline.ingest(principal, {
        namespace, session_id: 'courier-log', idempotency_key: key, source_id: 'chat', source_event_id: key,
        speaker_id: 'Dana', speaker_role: 'user', content: text,
      })
      refs.push({ observation_id: receipt.observation_id, start: 0, end: text.length, source_content_hash: receipt.content_sha256 })
    }
    const grouped = [...groupAssertionSourceRefs(refs.slice(0, 2)), ...groupAssertionSourceRefs(refs.slice(2))]
    const proposition = {
      subject_id: 'courier', predicate: 'equipment', value: 'compass', statement: 'The courier carries a compass.',
      polarity: 'positive', modality: 'fact', category: 'agent', qualifiers: {}, cardinality: 'single', epistemic_kind: 'reported_fact',
    } as const
    const action: ProposedKnowledgeAction = {
      kind: 'new', target_fact_id: null, proposition, relation_to_prior: 'independent',
      valid_from: '2025-10-01T00:00:00.000Z', valid_to: '2025-10-02T00:00:00.000Z',
      time_precision: 'instant', time_basis: 'event_timestamp', source_refs: grouped, reason_code: 'new_evidence',
      brief_justification: 'Seed historically verified assertion support.', uncertainty: 'low',
    }
    const slot = computeSlotKey(tenant, namespace, proposition.subject_id, proposition.predicate, proposition.qualifiers)
    const [prior] = await storage.commitConsolidation({
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: pipeline.config.pipeline_version,
      expected_scope_epoch: 0, source_observation_ids: refs.map(ref => ref.observation_id), now_iso: '2025-10-03T00:00:00.000Z',
      actions: [{
        action, slot_key: slot, model_run_id: null,
        proposition_key: computePropositionKey(slot, proposition.value, proposition.polarity, proposition.modality),
        independent_families: [],
      }],
    })
    if (prior === undefined) throw new Error('The fixture did not persist the grouped assertion.')
    recordedAt = Date.parse('2025-11-03T00:00:00.000Z')
    const renewed = await ctx.memory.restoreFact(resident, FactId(prior.fact_id), new Date('2025-11-01T00:00:00.000Z'))
    const live = await storage.getMemoryHistory(tenant, [namespace], renewed)
    const restored = live?.versions.find(version => 'fact_id' in version && version.fact_id === renewed)
    if (restored === undefined || !('fact_id' in restored)) throw new Error('The restored assertion was not retained.')
    expect(restored.statement).toBe(proposition.statement)
    expect(restored.source_refs.map(ref => ref.derivation_groups)).toEqual(grouped.map(ref => ref.derivation_groups))
    expect(restored.source_refs.every(ref => ref.required_for_derivation !== true)).toBe(true)

    const [occupiedRestore] = (await pipeline.proposeFacts(principal, {
      namespace,
      actions: [{
        ...action, valid_from: '2025-09-01T00:00:00.000Z', valid_to: '2025-09-02T00:00:00.000Z',
        proposition: { ...proposition, value: 'map', statement: 'The courier carries a map.' },
      }],
    })).committed_facts
    if (occupiedRestore === undefined) throw new Error('The fixture did not persist a separate earlier assertion.')
    await expect(ctx.memory.restoreFact(resident, FactId(occupiedRestore.fact_id), new Date('2025-11-02T00:00:00.000Z')))
      .rejects.toMatchObject({ code: 'SLOT_CONFLICT' })

    const attempted = await pipeline.proposeFacts(principal, {
      namespace,
      actions: [{ ...action, proposition: { ...proposition, predicate: 'spare-equipment' } }],
    })
    expect(attempted.committed_facts[0]?.source_refs.map(ref => ref.derivation_groups))
      .toEqual(grouped.map(() => undefined))
    const [incomplete, , independent] = refs
    if (incomplete === undefined || independent === undefined) throw new Error('Missing source fixture.')
    await pipeline.forget(principal, {
      namespace, request_id: 'forget-incomplete', idempotency_key: 'forget-incomplete',
      target_observation_ids: [incomplete.observation_id], reason: 'Withdraw the first member of one support set.',
    })
    const after = await storage.getMemoryHistory(tenant, [namespace], renewed)
    const survivor = after?.versions.find(version => 'fact_id' in version && version.fact_id === renewed)
    if (survivor === undefined || !('fact_id' in survivor)) throw new Error('Independent restore support was lost.')
    expect(survivor.source_refs.map(ref => ref.observation_id)).toEqual([independent.observation_id])
  } finally {
    await fiber.dispose()
  }
})
