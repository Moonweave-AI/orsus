/**
 * Changes a person states in their own words ("I moved to Lyon"). Such a statement moves the earlier value to history
 * without a question; every other disagreement waits for a person as an open conflict.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/stated-changes
 */

import { CONTRADICTS_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import { readOpenConflicts } from './conflicts.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import type { FactVersionRecord, ObservationRecord, QualifiedNamespace, SourceRef } from './types.ts'

/** One assertion with the facts the writer model matched it to. */
export interface StatedChangeRequest {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  /** Message that states the change. */
  readonly message: ObservationRecord
  /** Passage of the message that the writer model named as stating the change. */
  readonly passage: SourceRef
  /** When the new value takes effect. */
  readonly effective_at: string
  /** Facts whose value the assertion changes. */
  readonly changed_fact_ids: readonly string[]
  /** Facts that already say the same as the assertion. */
  readonly equal_fact_ids: readonly string[]
  /** Sources this window adds before the assertion, by fact id; the store does not hold them yet. */
  readonly added: ReadonlyMap<string, readonly SourceRef[]>
  /** Messages of this window in the order they were sent. */
  readonly window: readonly ObservationRecord[]
  /** Speaker id under which the local owner writes in chats, when a single owner is known. */
  readonly local_owner?: string | undefined
  readonly now: Date
}

/** Speaker of the local owner's prompts on this computer. */
const LOCAL_SPEAKER = 'human'

/**
 * Whether an observation is what a person wrote themselves.
 * @param observation - stored source.
 * @returns false for agent output, tool results, documents, quotes and declared writes.
 */
export function isPersonStatement(observation: ObservationRecord): boolean {
  return observation.speaker_role === 'user' && observation.source_kind === 'direct_statement'
}

/**
 * When a source said what it says.
 * @param observation - stored source.
 * @returns the time a person wrote the message, or the time any other source was received, in epoch milliseconds.
 */
export function statedAt(observation: ObservationRecord): number {
  return Date.parse(isPersonStatement(observation) ? observation.event_time ?? observation.received_at : observation.received_at)
}

/**
 * Whether a cited passage is in the person's own words. A chat message delivered to an agent also carries the lines
 * others wrote before it; its sender's words begin at `own_text_start`.
 * @param observation - stored source.
 * @param ref - the cited passage of that source.
 * @returns false for a passage someone else wrote, and for a chat message that does not say where the sender's words begin.
 */
export function isOwnWords(observation: ObservationRecord, ref: SourceRef): boolean {
  if (!isPersonStatement(observation)) return false
  const start = observation.metadata['own_text_start']
  return typeof start === 'number' ? ref.start >= start : observation.metadata['speaker_identity_kind'] !== 'declared'
}

/**
 * Whether one message came after another.
 * @param message - the message to place.
 * @param earlier - the message to compare it with.
 * @param window - messages of the current window in the order they were sent.
 * @returns true when `message` is later; two messages of the window compare by their order, others by their time.
 */
export function isLater(message: ObservationRecord, earlier: ObservationRecord, window: readonly ObservationRecord[]): boolean {
  const position = (observation: ObservationRecord): number =>
    window.findIndex(sent => sent.observation_id === observation.observation_id)
  const [at, before] = [position(message), position(earlier)]
  return at === -1 || before === -1 ? statedAt(message) > statedAt(earlier) : at > before
}

/** Sides of the open conflicts that involve one of the facts. Values kept together stay unless a side contradicts them. */
async function openSides(
  storage: CompleteMemoryStoragePort, request: StatedChangeRequest, factIds: ReadonlySet<string>,
): Promise<readonly FactVersionRecord[]> {
  const open = await readOpenConflicts(storage, request.tenant_id, [request.namespace], request.now)
  return open.filter(conflict => conflict.group.some(fact => factIds.has(fact.fact_id))).flatMap(({ group }) => {
    const contradicted = new Set(group.flatMap((fact) => {
      const named: unknown = fact.qualifiers[CONTRADICTS_QUALIFIER]
      return Array.isArray(named) ? named.map(String) : []
    }))
    return group.filter(fact => fact.cardinality === 'single' || contradicted.has(fact.fact_id))
  })
}

/**
 * Find the facts a person's statement moves to history. An open conflict about one of them is answered by the same
 * statement. Nothing is replaced, so that the person is asked, when the passage is not in a person's own words, the
 * change has not taken effect, a source of an earlier value is newer than the message, or another person stated that value.
 * @param storage - fact and observation store.
 * @param request - the assertion, the passage that states it and the facts it was matched to.
 * @returns ids of the replaced facts, the previously accepted value first; undefined when none is replaced.
 */
export async function findReplacedFacts(
  storage: CompleteMemoryStoragePort, request: StatedChangeRequest,
): Promise<readonly string[] | undefined> {
  const { message, added, window } = request
  const matched = [...new Set([...request.changed_fact_ids, ...request.equal_fact_ids])]
  if (matched.length === 0 || !isOwnWords(message, request.passage)
    || Date.parse(request.effective_at) > request.now.getTime()) return undefined
  const sides = await openSides(storage, request, new Set(matched))
  const changed = request.changed_fact_ids.some(id => !request.equal_fact_ids.includes(id))
  if (!changed && sides.length === 0) return undefined

  const rows = new Map((await storage.getFactsByIds(request.tenant_id, [request.namespace], matched, { activeOnly: true }))
    .concat(sides).map(row => [row.fact_id, row]))
  const refs = [
    ...[...rows.values()].flatMap(row => row.source_refs),
    ...[...new Set([...matched, ...rows.keys()])].flatMap(id => added.get(id) ?? []),
  ]
  const known = new Map(window.map(observation => [observation.observation_id, observation]))
  const missing = [...new Set(refs.map(ref => ref.observation_id))].filter(id => !known.has(id))
  const sources = refs.flatMap(ref => known.get(ref.observation_id) ?? [])
    .concat(missing.length === 0 ? [] : await storage.getObservationsByIds(request.tenant_id, missing, [request.namespace]))
  const speaker = (observation: ObservationRecord): string =>
    observation.speaker_id === request.local_owner ? LOCAL_SPEAKER : observation.speaker_id
  // An agent that repeats the earlier value after the message does not make that value newer.
  const blocked = sources.some(source => source.observation_id !== message.observation_id
    && ((isPersonStatement(source) && speaker(source) !== speaker(message))
      || (source.source_kind !== 'agent_output' && source.source_kind !== 'tool_result' && isLater(source, message, window))))
  if (blocked) return undefined
  const accepted = [...rows.values()].filter(row => row.epistemic_status === 'supported').map(row => row.fact_id)
  return [...new Set([
    ...accepted.filter(id => !request.equal_fact_ids.includes(id)),
    ...matched.filter(id => added.has(id) || rows.has(id)), ...rows.keys(),
  ])]
}
