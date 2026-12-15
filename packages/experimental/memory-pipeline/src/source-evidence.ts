/** Revalidate literal source, exact interval, and any fact required for its visibility. */

import type { createFactControlAdmission } from './fact-controls.ts'
import type { MemoryStoragePort } from './ports.ts'
import type { QualifiedNamespace, RetrievalCandidate, SourceRef, ValidTimeFilter } from './types.ts'

/** A source interval submitted to the read policy for one ranked or displayed source. */
export interface SourceEvidenceRequest {
  readonly memory_version_id: string
  readonly namespace: QualifiedNamespace
  readonly span: Pick<SourceRef, 'observation_id' | 'start' | 'end' | 'source_content_hash' | 'source_coordinate_space'>
  readonly proof_fact_version_id?: string | undefined
  readonly proof_derivation_group_id?: string | undefined
}

/** A scoped exact slice and its original retrieved candidate metadata. */
export interface VerifiedSourceEvidence extends SourceEvidenceRequest {
  readonly candidate: RetrievalCandidate
  readonly text: string
  /** Durable membership of the verified proof set, when one was requested. */
  readonly assertion_members?: readonly SourceRef[] | undefined
}

/**
 * Identify an original source coordinate space independently of passage aliases.
 * @param evidence - Scope and exact source locator.
 * @returns Stable scoped source key for interval coverage.
 */
export function sourceEvidenceIdentity(evidence: Pick<SourceEvidenceRequest, 'namespace' | 'span'>): string {
  const { namespace, span } = evidence
  return JSON.stringify([namespace, span.observation_id, span.source_content_hash, span.source_coordinate_space])
}

function covers(ref: SourceRef, request: SourceEvidenceRequest['span']): boolean {
  return ref.observation_id === request.observation_id && ref.source_content_hash === request.source_content_hash
    && (ref.source_coordinate_space === undefined || request.source_coordinate_space === ref.source_coordinate_space)
    && ref.start <= request.start && request.end <= ref.end
}

/**
 * Collect complete, internally consistent group memberships on one visible fact revision.
 * @param refs - Authoritative exact source references carried by the revision.
 * @returns Grouped source spans keyed by their stored group identity.
 */
export function completeAssertionGroups(refs: readonly SourceRef[]): ReadonlyMap<string, readonly SourceRef[]> {
  const groups = new Map<string, { count: number; members: Map<string, SourceRef> }>()
  for (const ref of refs) {
    if (ref.derivation_groups === undefined) continue
    const key = JSON.stringify([ref.observation_id, ref.passage_id ?? null, ref.start, ref.end, ref.source_content_hash])
    const valid = Number.isSafeInteger(ref.start) && Number.isSafeInteger(ref.end) && ref.start >= 0 && ref.end > ref.start
    for (const group of ref.derivation_groups) {
      let state = groups.get(group.id)
      if (state === undefined) {
        state = { count: group.member_count, members: new Map() }
        groups.set(group.id, state)
      }
      if (!valid || state.count !== group.member_count) state.count = -1
      state.members.set(key, ref)
    }
  }
  return new Map(Array.from(groups).flatMap(([id, group]) =>
    group.count === group.members.size ? [[id, [...group.members.values()]] as const] : []))
}

/**
 * Require the exact disclosed source slices to cover every member of the live proof set.
 * @param members - Authoritatively reopened proof slices for one fact revision and group.
 * @returns Whether the complete independently sufficient set is represented.
 */
export function coversAssertionGroup(members: readonly VerifiedSourceEvidence[]): boolean {
  const first = members[0]
  const groupId = first?.proof_derivation_group_id
  const expected = first?.assertion_members
  if (first === undefined || groupId === undefined || expected === undefined || expected.length === 0) return false
  if (members.some(member => member.proof_derivation_group_id !== groupId
    || member.proof_fact_version_id !== first.proof_fact_version_id || member.namespace !== first.namespace)) return false

  const identity = (ref: SourceEvidenceRequest['span'], withCoordinate = true) => JSON.stringify([
    ref.observation_id, ref.source_content_hash, withCoordinate ? ref.source_coordinate_space ?? null : null,
  ])
  const matches = new Map<string, SourceEvidenceRequest['span'][]>()
  for (const { span } of members) {
    const keys = span.source_coordinate_space === undefined ? [identity(span)] : [identity(span), identity(span, false)]
    for (const key of keys) {
      const intervals = matches.get(key)
      if (intervals === undefined) matches.set(key, [span])
      else intervals.push(span)
    }
  }
  for (const intervals of matches.values()) intervals.sort((a, b) => a.start - b.start || a.end - b.end)
  return expected.every((ref) => {
    let through = ref.start
    for (const interval of matches.get(identity(ref)) ?? []) {
      if (interval.start > through) break
      through = Math.max(through, interval.end)
      if (through >= ref.end) return true
    }
    return false
  })
}

/**
 * Reopen exactly the requested text through a normal event read or an exact visible fact.
 * @param storage - Authoritative scoped reader.
 * @param controls - Current pause and scope checks for this read.
 * @param input - Snapshot and requested source intervals.
 * @returns Verified slices keyed by the request object.
 */
export async function verifySourceEvidence(
  storage: MemoryStoragePort,
  controls: Awaited<ReturnType<typeof createFactControlAdmission>>,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly fact_valid_time?: ValidTimeFilter | undefined
    readonly recorded_time_cutoff: string
    readonly requests: readonly SourceEvidenceRequest[]
  },
): Promise<ReadonlyMap<SourceEvidenceRequest, VerifiedSourceEvidence>> {
  const { tenant_id: tenant, namespaces, valid_time: validTime, recorded_time_cutoff: cutoff, requests } = input
  const direct = new Set<string>()
  const factVersions = new Set<string>()
  const proofSources = new Set<string>()
  for (const request of requests) {
    if (request.proof_fact_version_id === undefined) direct.add(request.memory_version_id)
    else {
      factVersions.add(request.proof_fact_version_id)
      proofSources.add(request.memory_version_id)
    }
  }
  const [timed, proof, facts] = await Promise.all([
    direct.size === 0 ? new Map<string, RetrievalCandidate>()
      : storage.verifyLiveCandidates(tenant, namespaces, [...direct], validTime, cutoff),
    proofSources.size === 0 ? new Map<string, RetrievalCandidate>()
      : storage.verifyLiveCandidates(tenant, namespaces, [...proofSources], { relation: 'any' }, cutoff),
    factVersions.size === 0 ? new Map<string, RetrievalCandidate>()
      : storage.verifyLiveCandidates(tenant, namespaces, [...factVersions], input.fact_valid_time ?? validTime, cutoff),
  ])
  const allowed = new Set((await controls.admit([...timed.values(), ...proof.values(), ...facts.values()])).candidates
    .map(item => item.memory_version_id))
  const groupsByFact = new Map(Array.from(facts, ([id, fact]) => [id, completeAssertionGroups(fact.source_refs)] as const))
  const out = new Map<SourceEvidenceRequest, VerifiedSourceEvidence>()
  for (const request of requests) {
    const {
      memory_version_id: id, namespace, span, proof_fact_version_id: factId, proof_derivation_group_id: groupId,
    } = request
    const candidate = (factId === undefined ? timed : proof).get(id)
    if (candidate === undefined || !allowed.has(id) || candidate.namespace !== namespace
      || (candidate.object_kind !== 'raw_passage' && candidate.object_kind !== 'raw_observation')) continue
    if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.start < 0 || span.end <= span.start) continue
    const original = candidate.source_refs.find(ref => covers(ref, {
      ...span, source_coordinate_space: span.source_coordinate_space ?? ref.source_coordinate_space,
    }))
    if (original === undefined || span.source_coordinate_space !== undefined
      && span.source_coordinate_space !== original.source_coordinate_space) continue
    const normalizedSpan = { ...span, source_coordinate_space: original.source_coordinate_space }
    let assertionMembers: readonly SourceRef[] | undefined
    if (factId !== undefined) {
      const fact = facts.get(factId)
      if (fact === undefined || !allowed.has(factId) || fact.object_kind !== 'fact' || fact.namespace !== namespace) continue
      if (groupId === undefined) {
        if (!fact.source_refs.some(ref => ref.derivation_groups === undefined && covers(ref, normalizedSpan))) continue
      } else {
        assertionMembers = groupsByFact.get(factId)?.get(groupId)
        if (!assertionMembers?.some(ref => covers(ref, normalizedSpan))) continue
      }
    } else if (groupId !== undefined) continue
    const points = Array.from(candidate.text)
    if (points.length !== original.end - original.start) continue
    const text = points.slice(span.start - original.start, span.end - original.start).join('')
    out.set(request, {
      ...request, candidate, text,
      span: normalizedSpan, assertion_members: assertionMembers,
    })
  }
  return out
}
