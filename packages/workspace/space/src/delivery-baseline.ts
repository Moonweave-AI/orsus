/** Immutable project delivery versions, independent of working pages and execution attempt history. */
import { createHash } from 'node:crypto'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { acceptanceRequirementDigest } from './task-acceptance.ts'
import { currentRunArtifacts } from './run-resources.ts'
import type { SpaceSnapshot } from './public-types.ts'
import type { AcceptanceRecord, spaceDomainSpec } from './spec.ts'
import type { StructuredPlanState } from './workstreams.ts'
import { DeliveryBaselineId, DeliveryAcceptanceId } from './delivery-baseline-records.ts'
import { deliveryBaselineRecord } from './delivery-baseline-records.ts'
import type { DeliveryBaselineRecord, DeliveryAcceptanceRecord, ProjectDeliveryRefs } from './delivery-baseline-records.ts'

export { DeliveryBaselineId, DeliveryAcceptanceId } from './delivery-baseline-records.ts'
export type { DeliveryBaselineRecord, DeliveryAcceptanceRecord, ProjectDeliveryRefs } from './delivery-baseline-records.ts'

type Stored<T> = T & { readonly id: string }
type Evidence = Omit<DeliveryBaselineRecord, 'createdAt'>

/** Authoritative reads and current authorization supplied by the owning Space service. */
export interface DeliveryBaselineHost {
  state(projectId: string, actorId: string): { readonly snapshot: SpaceSnapshot; readonly plan: StructuredPlanState }
  decision(runId: string): Stored<AcceptanceRecord> | undefined
  assertWrite(projectId: string, actorId: string): void
  assertRead(pageId: string, actorId: string, revisionId?: string): void
  fail(code: 'page/not-found' | 'page/revision-conflict' | 'dependency', message: string): never
}

/** Independently selected candidate and accepted delivery, plus immutable retained history. */
export interface ProjectDeliveryState {
  readonly refs: ProjectDeliveryRefs | null
  readonly candidate: (DeliveryBaselineRecord & { readonly id: DeliveryBaselineId }) | null
  readonly accepted: (DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }) | null
  readonly baselines: readonly (DeliveryBaselineRecord & { readonly id: DeliveryBaselineId })[]
  readonly acceptances: readonly (DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId })[]
}

/** Selected delivery evidence only; equality compares version identities rather than current working content. */
export interface ProjectDeliverySummary {
  readonly candidate: {
    readonly baselineId: DeliveryBaselineId
    readonly planVersion: number
    readonly businessTaskCount: number
  } | null
  readonly accepted: {
    readonly id: DeliveryAcceptanceId
    readonly baselineId: DeliveryBaselineId
    readonly planVersion: number
    readonly businessTaskCount: number
    readonly deliveryTaskId: string
    readonly deliveryDecisionId: string
    readonly acceptedAt: string
  } | null
  readonly candidateMatchesAccepted: boolean
}

const hash = (value: object): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/**
 * Identify durable delivery evidence independently of record key order, creation time and repeated approval identity.
 * @param evidence - exact retained plan, business cohort and selected task evidence.
 * @returns canonical source evidence digest; existing equivalent historical identifiers remain reusable.
 */
export function deliveryEvidenceDigest(evidence: Evidence): string {
  const record = deliveryBaselineRecord.omit({ createdAt: true }).parse(evidence)
  const value = { ...record, tasks: record.tasks.map(({ decisionId: _decisionId, ...task }) => task) }
  const serialized = JSON.stringify(value, (_key, item: unknown) => item !== null && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
  return createHash('sha256').update(serialized).digest('hex')
}
const sortedPins = (pins: readonly { readonly pageId: string; readonly revisionId: string }[]) =>
  [...new Map(pins.map(pin => [`${pin.pageId}\0${pin.revisionId}`, { pageId: pin.pageId, revisionId: pin.revisionId }])).values()]
    .sort((a, b) => a.pageId.localeCompare(b.pageId) || a.revisionId.localeCompare(b.revisionId))

/** Owns atomic candidate selection and independently accepted immutable completion receipts. */
export class DeliveryBaselines {
  /**
   * @param domain - the Space ledger's single atomic write owner.
   * @param host - current source reads and permissions, never cached authorization.
   */
  constructor(private readonly domain: Domain<typeof spaceDomainSpec>, private readonly host: DeliveryBaselineHost) {}

  private evidence(projectId: string, actorId: string, businessTaskIds: readonly string[], admission: boolean): Evidence {
    if (admission) this.host.assertWrite(projectId, actorId)
    else this.host.assertRead(projectId, actorId)
    const { snapshot, plan } = this.host.state(projectId, actorId)
    const project = snapshot.projects.find(item => item.projectId === projectId)
    const active = plan.versions.find(item => item.version === plan.activeVersion)
    const ids = [...new Set(businessTaskIds)].sort()
    if (project === undefined || admission && project.status !== 'active' || active === undefined || ids.length === 0
      || ids.some(id => !project.taskIds.includes(id))) {
      this.host.fail('page/revision-conflict', 'Delivery requires an active plan and the authorized nonempty business task cohort.')
    }
    const tasks = ids.map((taskId) => {
      this.host.assertRead(taskId, actorId)
      const meta = snapshot.taskMeta.find(item => item.pageId === taskId)
      const run = snapshot.runs.find(item => item.id === meta?.acceptedRunId && item.taskPageId === taskId)
      const decision = run === undefined ? undefined : this.host.decision(run.id)
      const candidateId = meta?.candidateId
      const candidate = candidateId == null ? undefined : this.domain.table('task_evidence_candidates').get(candidateId)
      if (meta?.currentAcceptance?.current !== true || run === undefined || decision === undefined || decision.runId !== run.id
        || candidateId == null || candidate === undefined || candidate.runId !== run.id || candidate.taskId !== taskId) {
        this.host.fail('dependency', 'Every delivery source requires its exact current independent acceptance.')
      }
      const outputs = candidate.artifacts.map((artifact) => {
        this.host.assertRead(artifact.pageId, actorId, artifact.revisionId)
        return { pageId: artifact.pageId, revisionId: artifact.revisionId, digest: artifact.digest }
      }).sort((a, b) => a.pageId.localeCompare(b.pageId))
      const originalInputs = sortedPins(run.inputPins)
      const reviewedInputs = sortedPins(candidate.inputPins)
      for (const pin of [...originalInputs, ...reviewedInputs]) this.host.assertRead(pin.pageId, actorId, pin.revisionId)
      return { taskId, candidateId, requirementDigest: acceptanceRequirementDigest(meta), runId: run.id,
        decisionId: decision.id, outputs, originalInputs, reviewedInputs }
    })
    return { projectId, spaceId: snapshot.space.id, planVersion: active.version, planDigest: hash(active.plan),
      businessTaskIds: ids, tasks }
  }

  /**
   * Select an immutable ready-for-verification source version without changing the accepted delivery.
   * @param projectId - currently authorized project.
   * @param actorId - retained execution authorizer.
   * @param businessTaskIds - explicitly authorized complete business cohort; generated verification tasks are excluded by its owner.
   * @param authorize - current execution authorization, rechecked after serialization; omission adds no execution-specific check.
   * @returns canonical evidence record; identical capture neither appends history nor advances its reference revision.
   */
  capture(projectId: string, actorId: string, businessTaskIds: readonly string[], authorize?: () => void): Promise<
    DeliveryBaselineRecord & { readonly id: DeliveryBaselineId }> {
    return this.domain.transaction((tx) => {
      authorize?.()
      const evidence = this.evidence(projectId, actorId, businessTaskIds, true), digest = deliveryEvidenceDigest(evidence)
      const canonicalId = DeliveryBaselineId(digest), refs = tx.table('project_delivery_refs').get(projectId)
      const keyed = tx.table('delivery_baselines').get(canonicalId)
      if (keyed !== undefined && deliveryEvidenceDigest(keyed) !== digest) {
        this.host.fail('page/revision-conflict', 'The canonical delivery identity already refers to different retained evidence.')
      }
      const matches = [...tx.table('delivery_baselines').entries()].filter(([, row]) => deliveryEvidenceDigest(row) === digest)
        .sort(([left], [right]) => left.localeCompare(right))
      const existing = matches.find(([id]) => id === refs?.candidateBaselineId) ?? matches.find(([id]) => id === canonicalId) ?? matches[0]
      const id = existing === undefined ? canonicalId : DeliveryBaselineId(existing[0]), retained = existing?.[1]
      const record = retained ?? { ...evidence, createdAt: new Date().toISOString() }
      if (retained === undefined) tx.table('delivery_baselines').put(id, record)
      if (refs?.candidateBaselineId !== id) tx.table('project_delivery_refs').put(projectId, {
        candidateBaselineId: id, acceptedDeliveryId: refs?.acceptedDeliveryId ?? null, revision: (refs?.revision ?? 0) + 1,
      })
      return { id, ...structuredClone(record) }
    })
  }

  /**
   * Bind a final report's review requirements to the selected immutable source version before execution or review.
   * @param baselineId - exact current candidate source version.
   * @param deliveryTaskId - authorized final-report task, distinct from every business source.
   * @param actorId - retained execution authorizer.
   * @param authorize - current execution authorization; omission adds no execution-specific check.
   * @returns completion after the binding is durable; identical binding leaves the task revision unchanged.
   */
  bind(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string, authorize?: () => void): Promise<void> {
    return this.domain.transaction((tx) => {
      authorize?.()
      const baseline = tx.table('delivery_baselines').get(baselineId)
      if (baseline === undefined) this.host.fail('page/not-found', 'The selected delivery evidence version is unavailable.')
      const refs = tx.table('project_delivery_refs').get(baseline.projectId)
      const current = this.evidence(baseline.projectId, actorId, baseline.businessTaskIds, true)
      this.host.assertWrite(deliveryTaskId, actorId)
      const { snapshot } = this.host.state(baseline.projectId, actorId)
      const relations = snapshot.taskRelations.find(item => item.taskPageId === deliveryTaskId)
      const meta = tx.table('task_meta').get(deliveryTaskId)
      if (refs?.candidateBaselineId !== baselineId || deliveryEvidenceDigest(current) !== deliveryEvidenceDigest(baseline)
        || baseline.businessTaskIds.includes(deliveryTaskId) || !relations?.projectIds.includes(baseline.projectId) || meta === undefined) {
        this.host.fail('page/revision-conflict', 'The final report can bind only the current authorized delivery source version.')
      }
      if (meta.deliveryBaselineId === baselineId) return
      tx.table('task_meta').put(deliveryTaskId, { ...meta, deliveryBaselineId: baselineId,
        revision: meta.revision + 1, recheckRequired: meta.acceptedRunId !== null || meta.recheckRequired })
    })
  }

  /**
   * Accept the selected source version only with current independent final-report evidence covering its exact outputs.
   * @param baselineId - immutable candidate selected when verification was admitted.
   * @param deliveryTaskId - independently accepted final-report task, distinct from the business cohort.
   * @param actorId - retained execution authorizer.
   * @param authorize - current execution authorization, rechecked after serialization; omission adds no execution-specific check.
   * @returns immutable completion receipt; replay of the same final decision returns the same receipt.
   */
  accept(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string, authorize?: () => void): Promise<
    DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }> {
    return this.domain.transaction((tx) => {
      authorize?.()
      const baseline = tx.table('delivery_baselines').get(baselineId)
      if (baseline === undefined) this.host.fail('page/not-found', 'The selected delivery evidence version is unavailable.')
      const current = this.evidence(baseline.projectId, actorId, baseline.businessTaskIds, true)
      const refs = tx.table('project_delivery_refs').get(baseline.projectId)
      if (refs?.candidateBaselineId !== baselineId || deliveryEvidenceDigest(current) !== deliveryEvidenceDigest(baseline)
        || baseline.businessTaskIds.includes(deliveryTaskId)) {
        this.host.fail('page/revision-conflict', 'The selected delivery sources or candidate changed; verify the current version.')
      }
      const { snapshot } = this.host.state(baseline.projectId, actorId)
      const relations = snapshot.taskRelations.find(item => item.taskPageId === deliveryTaskId)
      const meta = snapshot.taskMeta.find(item => item.pageId === deliveryTaskId)
      const run = snapshot.runs.find(item => item.taskPageId === deliveryTaskId && item.id === meta?.acceptedRunId)
      const decision = run === undefined ? undefined : this.host.decision(run.id)
      if (meta === undefined || decision === undefined || meta.deliveryBaselineId !== baselineId
        || decision.requirementDigest !== acceptanceRequirementDigest(meta)) {
        this.host.fail('page/revision-conflict', 'The final independent decision does not approve this exact delivery baseline.')
      }
      if (!relations?.projectIds.includes(baseline.projectId) || meta.currentAcceptance?.current !== true
        || run === undefined || decision.runId !== run.id) {
        this.host.fail('dependency', 'Delivery requires the final report current independent acceptance.')
      }
      const reviewed = decision.reviewedInputs ?? run.inputPins
      if (baseline.tasks.some(task => task.outputs.some(pin =>
        !reviewed.some(input => input.pageId === pin.pageId && input.revisionId === pin.revisionId)))) {
        this.host.fail('dependency', 'The final report did not independently verify every exact accepted business output.')
      }
      const outputs = currentRunArtifacts(decision.artifacts ?? run.artifacts).map((artifact) => {
        this.host.assertRead(artifact.pageId, actorId, artifact.revisionId)
        return { pageId: artifact.pageId, revisionId: artifact.revisionId, digest: artifact.digest }
      }).sort((a, b) => a.pageId.localeCompare(b.pageId))
      const identity = { projectId: baseline.projectId, baselineId, deliveryTaskId, deliveryRunId: run.id,
        deliveryDecisionId: decision.id }
      const id = DeliveryAcceptanceId(hash(identity))
      const retained = tx.table('delivery_acceptances').get(id)
      const record = retained ?? { ...identity, spaceId: baseline.spaceId, outputs, acceptedAt: decision.acceptedAt }
      if (retained === undefined) tx.table('delivery_acceptances').put(id, record)
      if (refs.acceptedDeliveryId !== id) tx.table('project_delivery_refs').put(baseline.projectId, {
        ...refs, acceptedDeliveryId: id, revision: refs.revision + 1,
      })
      return { id, ...structuredClone(record) }
    })
  }

  /**
   * Observe current completion independently of execution admission and project archival.
   * @param projectId - readable project whose selected delivery is checked.
   * @param actorId - current reader of the complete selected evidence.
   * @returns exact current completion receipt, or null for absent or changed evidence; permission failures remain errors.
   */
  currentAcceptance(projectId: string, actorId: string): (DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }) | null {
    this.host.assertRead(projectId, actorId)
    const refs = this.domain.table('project_delivery_refs').get(projectId)
    const accepted = refs?.acceptedDeliveryId == null ? undefined : this.domain.table('delivery_acceptances').get(refs.acceptedDeliveryId)
    const baseline = accepted === undefined ? undefined : this.domain.table('delivery_baselines').get(accepted.baselineId)
    if (refs?.acceptedDeliveryId == null || accepted === undefined || baseline === undefined
      || accepted.projectId !== projectId || refs.candidateBaselineId !== accepted.baselineId) return null
    let current: Evidence
    try { current = this.evidence(projectId, actorId, baseline.businessTaskIds, false) } catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'dependency' || error.code === 'page/revision-conflict')) return null
      throw error
    }
    if (deliveryEvidenceDigest(current) !== deliveryEvidenceDigest(baseline)) return null
    const { snapshot } = this.host.state(projectId, actorId)
    const meta = snapshot.taskMeta.find(item => item.pageId === accepted.deliveryTaskId)
    const relations = snapshot.taskRelations.find(item => item.taskPageId === accepted.deliveryTaskId)
    const decision = this.host.decision(accepted.deliveryRunId)
    if (meta?.acceptedRunId !== accepted.deliveryRunId || meta.currentAcceptance?.current !== true
      || !relations?.projectIds.includes(projectId)
      || meta.deliveryBaselineId !== accepted.baselineId || decision?.id !== accepted.deliveryDecisionId
      || decision.requirementDigest !== acceptanceRequirementDigest(meta)) return null
    this.host.assertRead(accepted.deliveryTaskId, actorId)
    for (const pin of accepted.outputs) this.host.assertRead(pin.pageId, actorId, pin.revisionId)
    return { id: refs.acceptedDeliveryId, ...structuredClone(accepted) }
  }

  /**
   * Collect exact revisions held by every retained delivery version without granting access through its references.
   * @param spaceId - Space whose immutable delivery records are retained.
   * @param readable - Current reader of owning records and exact pinned revisions.
   * @returns Deduplicated readable output and original/reviewed input revisions across the complete history.
   */
  retentionPins(spaceId: string, readable: (pageId: string, revisionId?: string) => boolean):
  readonly { readonly pageId: string; readonly revisionId: string }[] {
    const pins: { readonly pageId: string; readonly revisionId: string }[] = []
    for (const [, baseline] of this.domain.table('delivery_baselines').entries()) {
      if (baseline.spaceId !== spaceId || !readable(baseline.projectId)) continue
      for (const task of baseline.tasks) {
        if (!readable(task.taskId)) continue
        for (const pin of [...task.outputs, ...task.originalInputs, ...task.reviewedInputs]) {
          if (readable(pin.pageId, pin.revisionId)) pins.push(pin)
        }
      }
    }
    for (const [, acceptance] of this.domain.table('delivery_acceptances').entries()) {
      if (acceptance.spaceId !== spaceId || !readable(acceptance.projectId) || !readable(acceptance.deliveryTaskId)) continue
      for (const pin of acceptance.outputs) if (readable(pin.pageId, pin.revisionId)) pins.push(pin)
    }
    return sortedPins(pins)
  }

  /** Require read access to every task and exact evidence revision that one baseline retains. */
  private assertBaselineRead(baseline: Pick<DeliveryBaselineRecord, 'tasks'>, actorId: string): void {
    for (const task of baseline.tasks) {
      this.host.assertRead(task.taskId, actorId)
      for (const pin of [...task.outputs, ...task.originalInputs, ...task.reviewedInputs]) {
        this.host.assertRead(pin.pageId, actorId, pin.revisionId)
      }
    }
  }

  /**
   * Read bounded selected delivery metadata without scanning history or changing either reference.
   * @param projectId - selected readable project.
   * @param actorId - current reader, authorized for every selected evidence revision.
   * @returns candidate and accepted version identities; equality makes no claim about unaccepted working edits.
   */
  summary(projectId: string, actorId: string): ProjectDeliverySummary {
    this.host.assertRead(projectId, actorId)
    const refs = this.domain.table('project_delivery_refs').get(projectId)
    const selected = refs?.candidateBaselineId == null ? undefined : this.domain.table('delivery_baselines').get(refs.candidateBaselineId)
    const accepted = refs?.acceptedDeliveryId == null ? undefined : this.domain.table('delivery_acceptances').get(refs.acceptedDeliveryId)
    const acceptedBaseline = accepted === undefined ? undefined : this.domain.table('delivery_baselines').get(accepted.baselineId)
    if (refs?.candidateBaselineId != null && selected === undefined || accepted !== undefined && acceptedBaseline === undefined
      || refs?.acceptedDeliveryId != null && accepted === undefined) {
      this.host.fail('page/not-found', 'A selected immutable delivery receipt is unavailable.')
    }
    for (const baseline of [selected, acceptedBaseline]) if (baseline !== undefined) this.assertBaselineRead(baseline, actorId)
    if (accepted !== undefined) {
      this.host.assertRead(accepted.deliveryTaskId, actorId)
      for (const pin of accepted.outputs) this.host.assertRead(pin.pageId, actorId, pin.revisionId)
    }
    return {
      candidate: selected === undefined || refs?.candidateBaselineId == null ? null : { baselineId: refs.candidateBaselineId,
        planVersion: selected.planVersion, businessTaskCount: selected.businessTaskIds.length },
      accepted: accepted === undefined || acceptedBaseline === undefined || refs?.acceptedDeliveryId == null ? null
        : { id: refs.acceptedDeliveryId, baselineId: accepted.baselineId, planVersion: acceptedBaseline.planVersion,
          businessTaskCount: acceptedBaseline.businessTaskIds.length, deliveryTaskId: accepted.deliveryTaskId,
          deliveryDecisionId: accepted.deliveryDecisionId, acceptedAt: accepted.acceptedAt },
      candidateMatchesAccepted: selected !== undefined && accepted !== undefined && refs?.candidateBaselineId === accepted.baselineId,
    }
  }

  /**
   * Read selected delivery versions and immutable history without capturing or accepting work.
   * @param projectId - selected readable project.
   * @param actorId - current reader.
   * @returns independently selected candidate and accepted delivery plus retained versions.
   */
  state(projectId: string, actorId: string): ProjectDeliveryState {
    this.host.assertRead(projectId, actorId)
    const refs = this.domain.table('project_delivery_refs').get(projectId) ?? null
    const baselines = [...this.domain.table('delivery_baselines').entries()]
      .filter(([, item]) => item.projectId === projectId).map(([id, item]) => ({ id: DeliveryBaselineId(id), ...item }))
    const acceptances = [...this.domain.table('delivery_acceptances').entries()]
      .filter(([, item]) => item.projectId === projectId).map(([id, item]) => ({ id: DeliveryAcceptanceId(id), ...item }))
    for (const baseline of baselines) this.assertBaselineRead(baseline, actorId)
    for (const acceptance of acceptances) {
      this.host.assertRead(acceptance.deliveryTaskId, actorId)
      for (const pin of acceptance.outputs) this.host.assertRead(pin.pageId, actorId, pin.revisionId)
    }
    return structuredClone({ refs, baselines, acceptances, candidate: baselines.find(item => item.id === refs?.candidateBaselineId) ?? null,
      accepted: acceptances.find(item => item.id === refs?.acceptedDeliveryId) ?? null })
  }
}
