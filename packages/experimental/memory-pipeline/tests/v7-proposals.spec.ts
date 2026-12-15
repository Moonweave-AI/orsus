import { describe, expect, it, vi } from 'vitest'
import type { ProposedKnowledgeAction, QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const scope: QualifiedNamespace = 'project:sample'
const other: QualifiedNamespace = 'project:other'

describe('explicit fact proposals', () => {
  it('validates every source before writing and commits each batch once', async () => {
    const { pipeline, models, storage } = createTestPipeline()
    const user = makePrincipal('tenant', [scope, other])
    const ingest = (namespace: QualifiedNamespace) => pipeline.ingest(user, {
      namespace, idempotency_key: namespace, session_id: namespace,
      source_id: 'events', source_event_id: namespace, speaker_id: 'reader',
      speaker_role: 'user', content: '🪴苗',
    })
    const source = await ingest(scope)
    const foreign = await ingest(other)
    const action: ProposedKnowledgeAction = {
      kind: 'new', target_fact_id: null,
      proposition: {
        subject_id: '苗', predicate: '位置', value: '窗口', statement: '苗在窗口', modality: 'asserted',
        polarity: 'positive', epistemic_kind: 'reported_fact', category: 'fact', qualifiers: {}, cardinality: 'single',
      },
      valid_from: null, valid_to: null, time_precision: 'unknown', time_basis: 'unknown',
      source_refs: [{ observation_id: source.observation_id, start: 0, end: 2, source_content_hash: source.content_sha256 }],
      relation_to_prior: 'independent', reason_code: 'new_evidence', uncertainty: 'low', brief_justification: '观察',
    }
    const write = (actions: readonly ProposedKnowledgeAction[]) => pipeline.proposeFacts(user, { namespace: scope, actions })
    const embedding = vi.spyOn(models, 'embed')
    const commit = vi.spyOn(storage, 'commitConsolidation')
    const ref = action.source_refs[0]
    if (ref === undefined) throw new Error('Missing source')
    for (const badRef of [
      { ...ref, end: 3 }, { ...ref, source_content_hash: 'different' }, { ...ref, observation_id: foreign.observation_id },
    ]) {
      await expect(write([action, { ...action, source_refs: [badRef] }])).rejects.toThrow()
    }
    expect(commit).not.toHaveBeenCalled()
    expect(embedding).not.toHaveBeenCalled()
    const conflicting = { ...action, proposition: { ...action.proposition, value: '门口' } }
    await expect(write([action, conflicting])).rejects.toMatchObject({ code: 'SLOT_CONFLICT' })
    expect(await storage.listFacts({ tenant_id: user.tenant_id, namespaces: [scope] })).toHaveLength(0)
    const independent = { ...action, proposition: { ...action.proposition, predicate: '高度', value: '八厘米' } }
    const result = await write([action, independent, { ...action, kind: 'defer' }, { ...action, kind: 'noop' }])
    expect(commit).toHaveBeenCalledTimes(2)
    expect(embedding).toHaveBeenCalledTimes(2)
    expect(result.committed_facts).toHaveLength(2)
    expect(result.deferred_actions).toHaveLength(1)
    expect(result.noop_count).toBe(1)
  })
})
