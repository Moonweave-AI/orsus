/** Current acceptance over retained task, run, and artifact evidence. @module orsus-space/task-acceptance */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AcceptanceRecord, PageRecord, PrincipalRecord, ProseBlock, RevisionRecord, RunRecord, TaskMetaRecord } from './spec.ts'
import { currentRunArtifacts, type RunArtifactRecord } from './run-resources.ts'
import { makeTaskEvidenceCandidate, type TaskEvidenceCandidateRecord, type TaskEvidenceCandidateId,
  type TaskEvidenceInputBinding } from './task-candidate.ts'
import { taskEvidenceReadDurable, type TaskEvidenceReadId, type TaskEvidenceReadRecord } from './task-evidence-read.ts'

/** Why a historically completed task needs another independent acceptance. */
export type TaskAcceptanceReason = 'recheck_required' | 'artifact_changed' | 'evidence_missing'

/** Derived current acceptance; historical task and acceptance records remain unchanged. */
export interface TaskAcceptanceState {
  readonly current: boolean
  readonly reason: TaskAcceptanceReason | null
}

/** Retained independent acceptance, separate from applicability to current page versions. */
export interface TaskHistoricalAcceptanceState {
  readonly accepted: boolean
  readonly acceptedAt: string | null
  readonly acceptedBy: string | null
  readonly decisionId: string | null
}

/** Independently approved readable input revisions, supplied only after validating their retained review receipt. */
export type TaskAcceptanceBaseline = readonly { readonly pageId: string; readonly revisionId: string }[]

/** Approved native evidence: validates criteria, exact artifacts and readable pins, including rich legacy review ledgers.
 * Null rejects changed criteria; undefined supplies no independent proof. Never calls snapshot.
 */
export type TaskAcceptanceBaselineResolver = (run: RunRecord & { readonly id: string }, acceptance: AcceptanceRecord,
  meta: TaskMetaRecord) => TaskAcceptanceBaseline | null | undefined

/**
 * Identify task requirements independently of execution progress and editor revisions.
 * @param meta - current task agreement.
 * @returns digest of the objective, criteria, declared outputs and destination.
 */
export function acceptanceRequirementDigest(meta: Pick<TaskMetaRecord,
  'objective' | 'acceptanceCriteria' | 'expectedOutputs' | 'outputPageId' | 'deliveryBaselineId' | 'verificationCaseId'>): string {
  return createHash('sha256').update(JSON.stringify([meta.objective, meta.acceptanceCriteria,
    meta.expectedOutputs, meta.outputPageId, ...meta.deliveryBaselineId == null ? [] : [meta.deliveryBaselineId],
    ...meta.verificationCaseId == null ? [] : [{ verificationCaseId: meta.verificationCaseId }]])).digest('hex')
}

/** Retained evidence read from the authoritative ledger, independent of viewer filtering. */
export interface TaskAcceptanceInput {
  /** Task metadata, including its current lifecycle and stored completion label. */
  readonly page: PageRecord & { readonly id: string }
  /** Current task agreement; undefined when no agreement was retained. */
  readonly meta: TaskMetaRecord | undefined
  /** Retained execution attempts; the projection selects this task's attempts. */
  readonly runs: readonly (RunRecord & { readonly id: string })[]
  /** Current owner's principal kind; undefined when that principal is absent. */
  readonly ownerKind: PrincipalRecord['kind'] | undefined
  /**
   * Read one immutable independent decision.
   * @param decisionId - Decision identity, including successor decisions.
   * @returns the receipt, or undefined when absent.
   */
  acceptance(decisionId: string): AcceptanceRecord | undefined
  /**
   * Read current page metadata from the ledger.
   * @param pageId - Page identity.
   * @returns metadata, or undefined when absent.
   */
  getPage(pageId: string): PageRecord | undefined
  /**
   * Read one retained immutable revision.
   * @param revisionId - Exact revision identity.
   * @returns the revision, or undefined when unavailable.
   */
  revision(revisionId: string): RevisionRecord | undefined
  /**
   * Read under current authority; omission disables equivalence across revisions.
   * @param pageId - Page identity.
   * @param revisionId - Exact retained revision identity.
   * @returns the readable revision, or undefined when current access denies it.
   */
  readonly readableRevision?: (pageId: string, revisionId: string) => RevisionRecord | undefined
  /** Registered independent-review authority; absent providers cannot authorize native acceptance. */
  readonly reviewedInputs?: TaskAcceptanceBaselineResolver
  /** Read one retained immutable candidate, never its page's working head. */
  readonly candidate?: (id: TaskEvidenceCandidateId) => TaskEvidenceCandidateRecord | undefined
  /** Immutable successful producer reads; absence cannot establish durable observed evidence. */
  readonly observedRead?: (id: TaskEvidenceReadId) => TaskEvidenceReadRecord | undefined
  /** Exact artifacts from the producer's selected historical independent decision. */
  readonly acceptedArtifacts?: (taskId: string) => readonly RunArtifactRecord[] | undefined
}

/**
 * Read an independently committed historical receipt without granting current completion.
 * A selected association must match its metadata and complete predecessor chain.
 * After an explicit reopen clears that association, one unambiguous original
 * receipt remains historical evidence; competing originals are not selected.
 * @param input - retained task, run, and acceptance readers.
 * @returns the selected historical receipt, or an explicit absent state.
 */
export function historicalTaskAcceptance(input: TaskAcceptanceInput): TaskHistoricalAcceptanceState {
  const absent: TaskHistoricalAcceptanceState = { accepted: false, acceptedAt: null, acceptedBy: null, decisionId: null }
  const { page, meta } = input
  if (page.kind !== 'task') return absent
  const runs = input.runs.filter(run => run.taskPageId === page.id && run.spaceId === page.spaceId)
  if (runs.length === 0) {
    const human = meta?.humanTask?.acceptance
    return meta !== undefined && meta.acceptedRunId === null && human != null && meta.acceptedAt === human.acceptedAt
      && meta.acceptedBy === human.acceptedBy && page.assigneeAgentId === null
      && input.ownerKind !== 'agent' && input.ownerKind !== 'automation'
      ? { accepted: true, acceptedAt: human.acceptedAt, acceptedBy: human.acceptedBy, decisionId: null } : absent
  }
  if (meta?.acceptedRunId != null) {
    const run = runs.find(item => item.id === meta.acceptedRunId)
    const decisionId = meta.acceptedDecisionId ?? meta.acceptedRunId
    const receipt = run === undefined ? undefined : committedReceipt(input, run, decisionId)
    return receipt === undefined || receipt.acceptedAt !== meta.acceptedAt || receipt.acceptedBy !== meta.acceptedBy
      ? absent : { accepted: true, acceptedAt: receipt.acceptedAt, acceptedBy: receipt.acceptedBy, decisionId }
  }
  const originals = runs.flatMap((run) => {
    const receipt = committedReceipt(input, run, run.id)
    return receipt === undefined ? [] : [{ run, receipt }]
  })
  const original = originals.length === 1 ? originals[0] : undefined
  return original === undefined ? absent : { accepted: true, acceptedAt: original.receipt.acceptedAt,
    acceptedBy: original.receipt.acceptedBy, decisionId: original.run.id }
}

/** Validate that a selected receipt reaches the original decision committed with this run's completion. */
function committedReceipt(input: TaskAcceptanceInput, run: RunRecord & { readonly id: string },
  decisionId: string): AcceptanceRecord | undefined {
  if (run.phase !== 'submitted' || run.endedAt === null) return undefined
  const selected = input.acceptance(decisionId)
  let receipt = selected
  const visited = new Set<string>()
  let id = decisionId
  while (receipt !== undefined) {
    if (receipt.runId !== run.id || visited.has(id)) return undefined
    visited.add(id)
    if (receipt.previousAcceptanceId == null) return receipt.acceptedAt === run.endedAt ? selected : undefined
    id = receipt.previousAcceptanceId
    const previous = input.acceptance(id)
    if (previous === undefined || previous.acceptedAt > receipt.acceptedAt) return undefined
    receipt = previous
  }
  return undefined
}

/** Block identities are editor metadata; all payload fields and nested content participate in exact comparison. */
function blockContent(block: ProseBlock): object {
  const { id: _id, ...content } = block
  return 'children' in content && content.children !== undefined
    ? { ...content, children: content.children.map(blockContent) } : content
}

/** Only retained, readable prose with identical UTF-8 text and block payloads can reuse an earlier version's acceptance. */
function equivalentProseRevision(input: TaskAcceptanceInput, page: PageRecord, pageId: string, revisionId: string,
  comparedRevisionId: string): boolean {
  if (input.readableRevision === undefined || page.bodyKind !== 'prose') return false
  const previous = input.readableRevision(pageId, revisionId)
  const current = input.readableRevision(pageId, comparedRevisionId)
  if (previous === undefined || current === undefined || previous.pageId !== pageId || current.pageId !== pageId
    || previous.mediaType !== current.mediaType || current.mediaType !== page.mediaType
    || previous.text === null || current.text === null || previous.text !== current.text
    || !isDeepStrictEqual(previous.blocks.map(blockContent), current.blocks.map(blockContent))
    || previous.fileName !== null || current.fileName !== null
    || previous.blobId !== null || current.blobId !== null || previous.mountId !== null || current.mountId !== null
    || previous.externalUri !== null || current.externalUri !== null) return false
  const digest = createHash('sha256').update(previous.text).digest('hex')
  return (previous.digest === null || previous.digest === digest) && (current.digest === null || current.digest === digest)
}

/**
 * Compare an explicit upstream contribution with accepted producer content, independent of review receipt identity.
 * @param input - authoritative readable revisions and page metadata.
 * @param binding - exact contribution retained by the consuming candidate.
 * @param artifact - producer's accepted selected output.
 * @returns whether the artifact is the same retained version or exact readable prose content.
 */
export function taskEvidenceBindingMatches(input: TaskAcceptanceInput, binding: TaskEvidenceInputBinding,
  artifact: RunArtifactRecord): boolean {
  if (artifact.pageId !== binding.pageId || artifact.mediaType !== binding.mediaType || artifact.digest !== binding.digest) return false
  const page = input.getPage(binding.pageId)
  return artifact.revisionId === binding.revisionId || binding.digest !== null && page !== undefined
    && equivalentProseRevision(input, page, binding.pageId, binding.revisionId, artifact.revisionId)
}

/** Working-page revision drift is informational and never advances immutable evidence or approval. */
export interface TaskWorkingCopyDrift {
  readonly candidateId: TaskEvidenceCandidateId
  readonly changed: boolean
  readonly outputPageIds: readonly string[]
  readonly inputPageIds: readonly string[]
}

/**
 * Compare the selected evidence with mutable working revisions without changing its acceptance.
 * @param input - selected candidate and authoritative working-page readers.
 * @returns revision drift, or null when no selected evidence is retained.
 */
export function taskWorkingCopyDrift(input: TaskAcceptanceInput): TaskWorkingCopyDrift | null {
  const id = input.meta?.candidateId, candidate = id == null ? undefined : input.candidate?.(id)
  if (id == null || candidate === undefined || candidate.taskId !== input.page.id) return null
  const changed = (pins: readonly { pageId: string; revisionId: string }[]) => [...new Set(pins
    .filter(pin => input.getPage(pin.pageId)?.headRevisionId !== pin.revisionId).map(pin => pin.pageId))].sort()
  const observedPins = (candidate.observedReadIds ?? []).flatMap((id) => {
    const read = input.observedRead?.(id)
    return read?.reference.target.sourceKind === 'space' && read.reference.target.scopeId === input.page.spaceId
      ? [{ pageId: read.reference.target.objectId, revisionId: read.reference.selection.versionId }] : []
  })
  const outputPageIds = changed(candidate.artifacts), inputPageIds = changed([...candidate.inputPins, ...observedPins])
  return { candidateId: id, changed: outputPageIds.length > 0 || inputPageIds.length > 0, outputPageIds, inputPageIds }
}

/**
 * Compare two evidence pin lists as sets of page revisions.
 * @param left - first pin list.
 * @param right - second pin list.
 * @returns whether both lists pin the same page revisions.
 */
export function sameEvidencePins(left: readonly { pageId: string; revisionId: string }[],
  right: readonly { pageId: string; revisionId: string }[]): boolean {
  const pins = (items: typeof left) => [...new Set(items.map(pin => `${pin.pageId}\0${pin.revisionId}`))].sort()
  return isDeepStrictEqual(pins(left), pins(right))
}

/**
 * Check completion of selected immutable evidence against its exact independent decision.
 * Mutable heads do not change frozen output or feedback evidence; explicit upstream bindings follow accepted producer versions.
 * @param input - task, selected candidate, authoritative evidence, and independent-review readers.
 * @returns selected-version acceptance or the reason that selected evidence needs attention.
 */
export function currentTaskAcceptance(input: TaskAcceptanceInput): TaskAcceptanceState {
  const { page: task, meta } = input
  if (task.kind !== 'task' || task.lifecycle !== 'active' || task.status !== 'done') return { current: false, reason: null }
  const runs = input.runs.filter(run => run.taskPageId === task.id)
  if (runs.length === 0) {
    if (meta?.recheckRequired === true) return { current: false, reason: 'recheck_required' }
    const human = meta?.humanTask?.acceptance
    return meta !== undefined && meta.acceptedRunId === null && human != null && meta.acceptedAt === human.acceptedAt
      && meta.acceptedBy === human.acceptedBy && task.assigneeAgentId === null
      && input.ownerKind !== 'agent' && input.ownerKind !== 'automation'
      ? { current: true, reason: null } : { current: false, reason: 'evidence_missing' }
  }
  const run = runs.find(item => item.id === meta?.acceptedRunId)
  const acceptance = run === undefined ? undefined : committedReceipt(input, run, meta?.acceptedDecisionId ?? run.id)
  if (run === undefined || run.spaceId !== task.spaceId || acceptance === undefined || meta === undefined
    || meta.acceptedAt !== acceptance.acceptedAt || meta.acceptedBy !== acceptance.acceptedBy) {
    return { current: false, reason: 'evidence_missing' }
  }
  const selectedId = meta.candidateId, candidate = selectedId == null ? undefined : input.candidate?.(selectedId)
  if (selectedId == null || candidate === undefined || candidate.taskId !== task.id || candidate.runId !== run.id
    || makeTaskEvidenceCandidate(candidate, candidate.createdAt).id !== selectedId) return { current: false, reason: 'evidence_missing' }
  const observedReads = (candidate.observedReadIds ?? []).map(id => input.observedRead?.(id))
  const retainedReads = observedReads.filter((read): read is TaskEvidenceReadRecord => read !== undefined)
  for (const read of observedReads) {
    if (read === undefined || read.runId !== run.id || !taskEvidenceReadDurable(read, retainedReads)) {
      return { current: false, reason: 'evidence_missing' }
    }
    if (read.reference.target.sourceKind === 'space') {
      const { objectId, scopeId } = read.reference.target, revisionId = read.reference.selection.versionId
      if (scopeId !== task.spaceId || input.getPage(objectId)?.lifecycle !== 'active'
        || input.revision(revisionId)?.pageId !== objectId
        || input.readableRevision !== undefined && input.readableRevision(objectId, revisionId) === undefined) {
        return { current: false, reason: 'evidence_missing' }
      }
    }
  }
  const requirementDigest = acceptanceRequirementDigest(meta)
  if (meta.failedChecks.length > 0 || candidate.requirementDigest !== requirementDigest
    || acceptance.requirementDigest !== undefined && acceptance.requirementDigest !== requirementDigest
    || acceptance.candidateId !== undefined && acceptance.requirementDigest === undefined) {
    return { current: false, reason: 'recheck_required' }
  }
  const artifacts = currentRunArtifacts(acceptance.artifacts ?? (acceptance.candidateId === undefined ? run.artifacts : []))
  const sorted = (values: readonly RunArtifactRecord[]) => [...values].sort((a, b) => a.pageId.localeCompare(b.pageId))
  if (acceptance.candidateId !== undefined && acceptance.candidateId !== selectedId) {
    return { current: false, reason: isDeepStrictEqual(sorted(artifacts), sorted(candidate.artifacts))
      ? 'recheck_required' : 'artifact_changed' }
  }
  const approved = input.reviewedInputs?.(run, acceptance, meta)
  const baseline = approved === undefined && acceptance.ruleId === null ? acceptance.reviewedInputs : approved
  if (baseline == null || !sameEvidencePins(baseline, candidate.inputPins)) return { current: false, reason: 'recheck_required' }
  if (candidate.artifacts.length === 0 || artifacts.length === 0) return { current: false, reason: 'evidence_missing' }
  if (!isDeepStrictEqual(sorted(artifacts), sorted(candidate.artifacts))
    || !sameEvidencePins(acceptance.reviewedInputs ?? baseline, candidate.inputPins)) {
    return { current: false, reason: 'artifact_changed' }
  }
  // A legacy receipt can authorize an adopted candidate only through its independently validated rich evidence.
  if (acceptance.candidateId === undefined && (acceptance.ruleId === null || approved == null)) {
    return { current: false, reason: 'evidence_missing' }
  }
  for (const artifact of candidate.artifacts) {
    const page = input.getPage(artifact.pageId), revision = input.revision(artifact.revisionId)
    if (page?.lifecycle !== 'active' || page.spaceId !== task.spaceId || revision?.pageId !== artifact.pageId
      || input.readableRevision !== undefined && input.readableRevision(artifact.pageId, artifact.revisionId) === undefined) {
      return { current: false, reason: 'evidence_missing' }
    }
    const digest = revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex'))
    if (artifact.digest !== digest || artifact.mediaType !== revision.mediaType) return { current: false, reason: 'artifact_changed' }
  }
  for (const pin of candidate.inputPins) {
    const page = input.getPage(pin.pageId), revision = input.revision(pin.revisionId)
    if (page?.lifecycle !== 'active' || page.spaceId !== task.spaceId || revision?.pageId !== pin.pageId
      || input.readableRevision !== undefined && input.readableRevision(pin.pageId, pin.revisionId) === undefined) {
      return { current: false, reason: 'evidence_missing' }
    }
  }
  for (const binding of candidate.inputBindings ?? []) {
    const producer = input.getPage(binding.producerTaskId)
    const artifact = input.acceptedArtifacts?.(binding.producerTaskId)?.find(item => item.pageId === binding.pageId)
    if (producer?.kind !== 'task' || producer.lifecycle !== 'active' || producer.spaceId !== task.spaceId
      || artifact === undefined || !taskEvidenceBindingMatches(input, binding, artifact)) {
      return { current: false, reason: 'recheck_required' }
    }
  }
  return { current: true, reason: null }
}
