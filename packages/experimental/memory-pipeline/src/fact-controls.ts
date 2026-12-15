/** Policy admission for scoped search, context composition and citation verification. */

import type { FactControlSnapshot } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryStoragePort } from './ports.ts'
import type { ChronologicalUpdateChain, QualifiedNamespace, RetrievalCandidate } from './types.ts'

/**
 * Capture a scoped control revision and load only the facts and source observations under consideration.
 * Compose and citation verification recheck object liveness in their own readers and can discard withdrawn items.
 * Recall can require an unchanged scope through return because it directly returns ranked candidates.
 * @param storage - Authoritative storage adapter.
 * @param tenantId - Authenticated tenant.
 * @param namespaces - Authorized read scopes.
 * @returns Admission and a final scoped revision check.
 */
export async function createFactControlAdmission(
  storage: MemoryStoragePort, tenantId: string, namespaces: readonly QualifiedNamespace[],
): Promise<{
  admit(
    candidates: readonly RetrievalCandidate[], chains?: readonly ChronologicalUpdateChain[],
  ): Promise<{ candidates: RetrievalCandidate[]; chains: ChronologicalUpdateChain[] }>
  assertCurrent(stableScope?: boolean): Promise<void>
}> {
  const initial = await storage.readFactControls({ tenant_id: tenantId, namespaces, fact_ids: [], observation_ids: [] })
  const check = (snapshot: FactControlSnapshot, stableScope = false): void => {
    if (initial.revision !== snapshot.revision || initial.acl_revision !== snapshot.acl_revision
      || (stableScope && initial.scope_revision !== snapshot.scope_revision)) {
      throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'Fact controls or their sources changed. Retry the read.' })
    }
  }
  const admit = async (
    candidates: readonly RetrievalCandidate[], chains: readonly ChronologicalUpdateChain[] = [],
  ) => {
    const versions = chains.flatMap(chain => [chain.current, ...chain.superseded_entries])
    const ids = candidates.flatMap(candidate => [
      ...(candidate.object_kind === 'fact' ? [candidate.object_id] : []), ...(candidate.source_fact_ids ?? []),
    ])
    const observations = candidates.flatMap(candidate => [
      ...(candidate.source_observation_ids ?? []), ...candidate.source_refs.map(ref => ref.observation_id),
    ])
    const historicalObservations = versions.flatMap(version => version.source_refs.map(ref => ref.observation_id))
    const current = await storage.readFactControls({
      tenant_id: tenantId,
      namespaces,
      fact_ids: [...new Set([...ids, ...versions.map(version => version.fact_id)])],
      observation_ids: [...new Set([...observations, ...historicalObservations])],
    })
    check(current)
    const flags = new Map(current.facts.map(fact => [fact.fact_id, fact]))
    const blocked = new Set(current.blocked_observation_ids)
    const paused = (id: string): boolean => flags.get(id)?.paused === true
    const readable = (sources: readonly { readonly observation_id: string }[]): boolean =>
      sources.every(source => !blocked.has(source.observation_id))
    const allowed = candidates.flatMap((candidate) => {
      if (!readable(candidate.source_refs) || candidate.source_observation_ids?.some(id => blocked.has(id))
        || candidate.source_fact_ids?.some(paused)) return []
      if (candidate.object_kind !== 'fact') return [candidate]
      if (paused(candidate.object_id)) return []
      const pinned = flags.get(candidate.object_id)?.pinned
      return [pinned == null ? candidate : { ...candidate, mandatory_constraint: pinned }]
    })
    const readableChains = chains.flatMap((chain) => {
      if (paused(chain.current.fact_id) || !readable(chain.current.source_refs)) return []
      const history = chain.superseded_entries.filter(entry => !paused(entry.fact_id) && readable(entry.source_refs))
      return history.length === 0 ? [] : [{ ...chain, superseded_entries: history }]
    })
    return { candidates: allowed, chains: readableChains }
  }
  return {
    admit,
    assertCurrent: async (stableScope = false) => {
      const current = await storage.readFactControls({ tenant_id: tenantId, namespaces, fact_ids: [], observation_ids: [] })
      check(current, stableScope)
    },
  }
}
