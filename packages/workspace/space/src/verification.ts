/** Atomic verification allocation and immutable evidence-version history. */
import { createHash, randomUUID } from 'node:crypto'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { pageRecord, revisionRecord, taskMetaRecord, type spaceDomainSpec } from './spec.ts'
import { acceptanceRequirementDigest } from './task-acceptance.ts'
import { currentRunArtifacts } from './run-resources.ts'
import { stageReferenceClaim } from './reference-ledger.ts'
import { VerificationTargetId, VerificationCaseId, VerificationAttachmentId, VerificationAttemptId,
  verificationCaseSpec, type VerificationCaseSpec,
  type VerificationCaseRecord, type VerificationAttachmentRecord } from './verification-records.ts'

import type { EnsureVerificationCase, VerificationTargetView, VerificationHistory, LegacyVerificationMapping,
  VerificationProducerAdmission } from './verification-types.ts'
export type { EnsureVerificationCase, VerificationTargetView, VerificationHistory } from './verification-types.ts'

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value,
  (_key, item: unknown) => item !== null && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)).digest('hex')

/** Minimal current permissions and acceptance reads; no cached snapshots or authority. */
export interface VerificationHost {
  assertRead(pageId: string, actorId: string, revisionId?: string): void
  assertWrite(pageId: string, actorId: string): void
  dependencySatisfied(taskId: string, actorId: string): boolean
  acceptance(taskId: string, checkCurrent?: boolean): {
    readonly current: boolean
    readonly decisionId: string | null
    readonly runId: string | null
    readonly candidateId: string | null
    readonly acceptedAt: string | null
    readonly reportRefs: readonly { readonly pageId: string; readonly revisionId: string }[]
    readonly reviewedInputs: readonly { readonly pageId: string; readonly revisionId: string }[] }
  changed(spaceId: string): void
  /** Called after a stored change moves a task's agreement ownership, so notices to the previous owner close. */
  ownerChanged(spaceId: string, taskId: string, owner: string, previous: string): Promise<void>
  fail(code: 'page/not-found' | 'page/revision-conflict' | 'page/forbidden' | 'task/active-run', message: string): never
}

/** Owns allocation receipts and case budgets in the same atomic Space domain as their task page. */
export class Verifications {
  private readonly switching = new Set<string>()
  /**
   * @param domain - Atomic Space transaction owner.
   * @param host - Current authority and exact evidence reads.
   */
  constructor(private readonly domain: Domain<typeof spaceDomainSpec>, private readonly host: VerificationHost) {}

  private targetId(projectId: string, milestoneId: string | null): VerificationTargetId {
    return VerificationTargetId(digest([projectId, milestoneId === null ? 'delivery' : 'milestone', milestoneId]))
  }

  private readable(pageId: string, actorId: string, revisionId?: string): boolean {
    try { this.host.assertRead(pageId, actorId, revisionId); return true } catch (error) {
      // Hidden history must neither disclose its metadata nor deny otherwise readable target navigation.
      if (error instanceof Error && 'code' in error && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return false
      throw error
    }
  }

  private caseDigest(spec: VerificationCaseSpec): string {
    const parsed = verificationCaseSpec.parse(spec)
    const { sourceDigest: _sourceDigest, instruction: _instruction, ...identity } = parsed
    return digest({ ...identity, inputs: [...new Map(parsed.inputs.map(pin => [`${pin.pageId}\0${pin.revisionId}`, pin])).values()]
      .sort((a, b) => a.pageId.localeCompare(b.pageId) || a.revisionId.localeCompare(b.revisionId)),
    dependencies: [...parsed.dependencies].sort((a, b) => a.taskId.localeCompare(b.taskId)),
    sourceEvidence: parsed.sourceEvidence.map(source => ({ ...source,
      artifacts: [...source.artifacts].sort((a, b) => a.pageId.localeCompare(b.pageId)),
      reviewedInputs: [...source.reviewedInputs].sort((a, b) => a.pageId.localeCompare(b.pageId)
        || a.revisionId.localeCompare(b.revisionId)) }))
      .sort((a, b) => a.taskId.localeCompare(b.taskId)) })
  }

  /**
   * Allocate a target once and attach the exact frozen case before any model work is admitted.
   * @param input - Source specification and retained request identity.
   * @param authorize - Synchronous checks repeated inside the queued transaction.
   * @returns the committed allocation receipt; retries return the same task and case.
   */
  async ensure(input: EnsureVerificationCase, authorize: () => void):
  Promise<VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }> {
    const spec = verificationCaseSpec.parse(input.spec), targetId = this.targetId(input.projectId, input.milestoneId)
    const caseId = VerificationCaseId(digest([targetId, this.caseDigest(spec)]))
    const attachmentId = VerificationAttachmentId(digest([input.projectRunId, input.actorId, input.requestId]))
    const changingCase = this.domain.table('verification_targets').get(targetId)?.currentCaseId !== caseId
    if (changingCase) this.switching.add(targetId)
    try {
      const result = await this.domain.transaction((tx) => {
        authorize(); this.host.assertWrite(input.projectId, input.actorId)
        const project = tx.table('pages').get(input.projectId)
        if (project?.organizationRole !== 'project' || project.lifecycle !== 'active') this.host.fail('page/forbidden', 'Verification requires an active project.')
        const previous = tx.table('verification_attachments').get(attachmentId)
        if (previous !== undefined) {
          if (previous.targetId !== targetId || previous.caseId !== caseId || previous.state !== 'active') {
            this.host.fail('page/revision-conflict', 'This verification request already identifies another case or a cancelled attachment.')
          }
          this.host.assertRead(previous.taskId, input.actorId)
          return { receipt: { id: attachmentId, ...previous }, changed: false, spaceId: project.spaceId }
        }
        for (const pin of spec.inputs) this.host.assertRead(pin.pageId, input.actorId, pin.revisionId)
        this.assertSources(spec, input.projectId, input.actorId)
        const agent = tx.table('agents').get(spec.assigneeAgentId)
        if (agent?.spaceId !== project.spaceId || agent.status !== 'active' || !agent.mayOwnTasks) {
          this.host.fail('page/forbidden', 'The verification executor is not an active eligible project member.')
        }
        const now = new Date().toISOString(), target = tx.table('verification_targets').get(targetId)
        const taskId = target?.pageId ?? randomUUID()
        const existingCase = tx.table('verification_cases').get(caseId)
        const existingTask = tx.table('pages').get(taskId)
        const meta = tx.table('task_meta').get(taskId)
        const changing = target !== undefined && target.currentCaseId !== caseId
        if (changing && [...tx.table('verification_attachments').entries()].some(([, row]) => row.targetId === targetId
          && row.state === 'active' && row.projectRunId !== input.projectRunId)) {
          this.host.fail('task/active-run', 'Another authorized execution still subscribes to the preceding verification case.')
        }
        if (changing && [...tx.table('runs').entries()].some(([, run]) => run.taskPageId === taskId && run.endedAt === null)) {
          this.host.fail('task/active-run', 'The preceding verification attempt must settle before changing its case.')
        }
        if (existingTask !== undefined) this.host.assertWrite(taskId, input.actorId)
        if (existingCase === undefined) {
          const accepted = existingTask === undefined ? null : this.host.acceptance(taskId)
          const sameRequirements = meta?.objective === spec.agreement.objective
            && meta.acceptanceCriteria === spec.agreement.acceptanceCriteria.join('\n')
            && JSON.stringify(meta.expectedOutputs) === JSON.stringify(spec.agreement.expectedOutputs)
            && (meta.deliveryBaselineId ?? null) === spec.deliveryBaselineId
          const provenPins = new Set(accepted?.reviewedInputs.map(pin => `${pin.pageId}\0${pin.revisionId}`))
          const sameAuthority = [...tx.table('verification_attachments').entries()].some(([, row]) => row.taskId === taskId
            && row.actorId === input.actorId)
          const legacyReuse = input.allowLegacyReuse === true && sameAuthority && meta?.verificationCaseId == null
            && accepted?.current === true && sameRequirements
            && spec.inputs.every(pin => provenPins.has(`${pin.pageId}\0${pin.revisionId}`))
          tx.table('verification_cases').put(caseId, { targetId, taskId, spec, legacyPlanVersion: null,
            legacyDecisionId: legacyReuse ? accepted.decisionId : null, maxAttempts: input.maxAttempts, createdAt: now })
          if (meta?.verificationCaseId == null && sameRequirements) {
            for (const [runId, run] of tx.table('runs').entries()) {
              if (run.taskPageId !== taskId || !spec.sourceEvidence.every(source => source.artifacts.every(artifact =>
                run.inputPins.some(pin => pin.pageId === artifact.pageId && pin.revisionId === artifact.revisionId)))) continue
              tx.table('verification_attempts').put(VerificationAttemptId(digest([caseId, 'legacy', runId])), {
                caseId, projectRunId: meta.verificationFor?.projectRunId ?? input.projectRunId,
                actorId: input.actorId, requestId: `legacy:${runId}`, runId, createdAt: run.startedAt })
            }
          }
          if (legacyReuse && accepted.runId !== null && accepted.decisionId !== null
            && accepted.acceptedAt !== null) {
            tx.table('verification_results').put(`${caseId}:${accepted.decisionId}`, { caseId, decisionId: accepted.decisionId,
              runId: accepted.runId, candidateId: accepted.candidateId, reportRefs: [...accepted.reportRefs],
              acceptedAt: accepted.acceptedAt })
          }
          if (!legacyReuse) {
            const nextMeta = taskMetaRecord.parse({ ...meta, objective: spec.agreement.objective,
              acceptanceCriteria: spec.agreement.acceptanceCriteria.join('\n'), expectedOutputs: spec.agreement.expectedOutputs,
              revision: (meta?.revision ?? 0) + 1, acceptanceRuleId: meta?.acceptanceRuleId ?? null,
              outputPageId: meta?.outputPageId ?? taskId, recheckRequired: meta?.recheckRequired ?? false,
              planRevision: (meta?.planRevision ?? 0) + 1, blockedReason: null,
              deliveryBaselineId: spec.deliveryBaselineId, verificationCaseId: caseId,
              verificationFor: meta?.verificationFor ?? { projectRunId: input.projectRunId, projectId: input.projectId,
                kind: input.milestoneId === null ? 'delivery' : 'milestone', milestoneId: input.milestoneId } })
            tx.table('task_meta').put(taskId, nextMeta)
          }
        }
        if (existingTask === undefined) {
          const revisionId = randomUUID(), revision = revisionRecord.parse({ pageId: taskId, sequence: 1,
            predecessorId: null, mediaType: 'text/plain', text: spec.instruction, digest: createHash('sha256').update(spec.instruction).digest('hex'),
            authorPrincipalId: input.actorId, createdAt: now })
          tx.table('revisions').put(revisionId, revision)
          tx.table('pages').put(taskId, pageRecord.parse({ spaceId: project.spaceId, title: input.title, kind: 'task',
            parentId: input.projectId, bodyKind: 'prose', mediaType: 'text/plain', mountRelativePath: null, status: 'draft',
            assigneeAgentId: spec.assigneeAgentId, sessionId: null, weight: 1, organizationRole: null, lifecycle: 'active',
            favorite: false, orderKey: now, dueAt: null, aclMode: 'inherit', tags: [], headRevisionId: revisionId,
            createdBy: input.actorId, createdAt: now, updatedAt: now }))
          tx.table('page_meta').put(taskId, { createdBy: input.actorId, verified: false, audience: 'space', properties: [], propertyRevision: 0 })
        } else if (changing && meta?.acceptedRunId == null) {
          tx.table('pages').put(taskId, { ...existingTask, status: 'queued', assigneeAgentId: spec.assigneeAgentId, updatedAt: now })
        } else if (input.resumeCancelled === true && (existingTask.status === 'cancelled'
          || [...tx.table('runs').entries()].map(([, row]) => row).filter(run => run.taskPageId === taskId)
            .sort((a, b) => b.attempt - a.attempt)[0]?.phase === 'cancelled')) {
          const spent = [...tx.table('verification_attempts').entries()].filter(([, row]) => row.caseId === caseId).length
          if (spent >= (existingCase?.maxAttempts ?? input.maxAttempts)) {
            this.host.fail('page/forbidden', 'The cancelled case has no remaining producer budget.')
          }
          tx.table('pages').put(taskId, { ...existingTask, status: 'queued', assigneeAgentId: spec.assigneeAgentId, updatedAt: now })
        } else if (changing && existingTask.assigneeAgentId !== spec.assigneeAgentId) {
          tx.table('pages').put(taskId, { ...existingTask, assigneeAgentId: spec.assigneeAgentId, updatedAt: now })
        }
        if (changing && existingCase !== undefined && existingCase.spec !== null) {
          const priorResult = this.result(caseId)
          const priorDecision = priorResult === undefined ? undefined : tx.table('acceptances').get(priorResult.decisionId)
          tx.table('task_meta').put(taskId, taskMetaRecord.parse({ ...meta, verificationCaseId: caseId,
            objective: spec.agreement.objective, acceptanceCriteria: spec.agreement.acceptanceCriteria.join('\n'),
            expectedOutputs: spec.agreement.expectedOutputs, deliveryBaselineId: spec.deliveryBaselineId,
            revision: (meta?.revision ?? 0) + 1,
            ...(priorResult === undefined || priorDecision === undefined ? {} : { acceptedRunId: priorResult.runId,
              acceptedDecisionId: priorResult.decisionId, candidateId: priorResult.candidateId,
              acceptedAt: priorDecision.acceptedAt, acceptedBy: priorDecision.acceptedBy }) }))
        }
        if (existingCase === undefined || changing) {
          tx.table('task_relations').put(taskId, { revision: (tx.table('task_relations').get(taskId)?.revision ?? 0) + 1,
            spaceId: project.spaceId, taskPageId: taskId, primaryProjectId: input.projectId, projectIds: [input.projectId],
            dependencyTaskIds: spec.dependencies.map(item => item.taskId),
            dependencies: spec.dependencies, requests: [] })
          for (const pin of spec.inputs) stageReferenceClaim({ relations: tx.table('reference_relations'),
            claims: tx.table('reference_claims'), aliases: tx.table('reference_aliases') },
          { fromPageId: taskId, fromSpaceId: project.spaceId, toPageId: pin.pageId, toSpaceId: project.spaceId,
            kind: 'input', pin: pin.revisionId, anchor: null, anchorKind: null },
          { kind: 'verification-case', caseId, taskId }, { createdAt: now, createdBy: input.actorId })
        }
        const assigned = tx.table('pages').get(taskId), agreement = tx.table('task_meta').get(taskId)
        let movedFrom: string | null = null
        if (assigned?.assigneeAgentId === spec.assigneeAgentId && agreement !== undefined
          && agreement.ownerPrincipalId !== spec.assigneeAgentId) {
          movedFrom = agreement.ownerPrincipalId
          tx.table('task_meta').put(taskId, { ...agreement, ownerPrincipalId: spec.assigneeAgentId, revision: agreement.revision + 1 })
        }
        tx.table('verification_targets').put(targetId, { projectId: input.projectId, spaceId: project.spaceId,
          kind: input.milestoneId === null ? 'delivery' : 'milestone', milestoneId: input.milestoneId,
          pageId: taskId, currentCaseId: caseId, createdAt: target?.createdAt ?? now })
        const receipt: VerificationAttachmentRecord = { projectRunId: input.projectRunId, projectId: input.projectId,
          actorId: input.actorId, requestId: input.requestId, targetId, caseId, taskId, state: 'active', createdAt: now }
        for (const [id, row] of tx.table('verification_attachments').entries()) {
          if (row.projectRunId === input.projectRunId && row.targetId === targetId && row.caseId !== caseId
            && row.state === 'active') tx.table('verification_attachments').put(id, { ...row, state: 'superseded' })
        }
        tx.table('verification_attachments').put(attachmentId, receipt)
        return { receipt: { id: attachmentId, ...receipt }, changed: true, spaceId: project.spaceId,
          reassigned: movedFrom === null ? undefined : { taskId, owner: spec.assigneeAgentId, previous: movedFrom } }
      })
      if (result.changed) this.host.changed(result.spaceId)
      if (result.reassigned !== undefined) {
        const { taskId, owner, previous } = result.reassigned
        await this.host.ownerChanged(result.spaceId, taskId, owner, previous)
      }
      return structuredClone(result.receipt)
    } finally { if (changingCase) this.switching.delete(targetId) }
  }

  /**
   * Associate proven legacy task ownership without changing its requirements or historical decisions.
   * Call newest applicable tasks first to choose the initial canonical page.
   * @param input - Exact retained execution mapping.
   * @returns when the additive historical association is durable.
   */
  async adoptLegacy(input: LegacyVerificationMapping): Promise<void> {
    const targetId = this.targetId(input.projectId, input.milestoneId)
    const caseId = VerificationCaseId(digest([targetId, 'legacy', input.taskId, input.planVersion]))
    await this.domain.transaction((tx) => {
      const alias = tx.table('verification_aliases').get(input.taskId)
      if (alias !== undefined) {
        if (alias.caseId !== caseId || alias.projectRunId !== input.projectRunId) return
        const legacy = tx.table('verification_cases').get(caseId)
        if (legacy?.spec !== null || tx.table('task_meta').get(input.taskId)?.verificationCaseId != null) return
        const accepted = this.host.acceptance(input.taskId, false)
        const key = `${caseId}:${accepted.decisionId}`
        if (accepted.decisionId !== null && accepted.decisionId === legacy.legacyDecisionId
          && accepted.runId !== null && accepted.acceptedAt !== null && accepted.reportRefs.length > 0
          && tx.table('verification_results').get(key) === undefined) {
          tx.table('verification_results').put(key, { caseId, decisionId: accepted.decisionId,
            runId: accepted.runId, candidateId: accepted.candidateId, reportRefs: [...accepted.reportRefs],
            acceptedAt: accepted.acceptedAt })
        }
        return
      }
      const task = tx.table('pages').get(input.taskId), project = tx.table('pages').get(input.projectId)
      const meta = tx.table('task_meta').get(input.taskId)
      if (task?.kind !== 'task' || project === undefined || meta?.verificationCaseId != null
        || meta?.verificationFor?.projectRunId !== input.projectRunId
        || !tx.table('task_relations').get(input.taskId)?.projectIds.includes(input.projectId)) return
      const target = tx.table('verification_targets').get(targetId)
      tx.table('verification_cases').put(caseId, { targetId, taskId: input.taskId, spec: null,
        legacyPlanVersion: input.planVersion, legacyDecisionId: meta.acceptedDecisionId ?? meta.acceptedRunId,
        maxAttempts: input.maxAttempts, createdAt: task.createdAt })
      tx.table('verification_aliases').put(input.taskId, { targetId, caseId, projectRunId: input.projectRunId, planVersion: input.planVersion })
      const requestId = input.milestoneId === null ? `${input.projectRunId}:delivery` : `${input.projectRunId}:milestone:${input.milestoneId}:create`
      tx.table('verification_attachments').put(VerificationAttachmentId(digest([input.projectRunId, input.actorId, requestId])), {
        projectRunId: input.projectRunId, projectId: input.projectId, actorId: input.actorId, requestId,
        targetId, caseId, taskId: input.taskId, state: input.state, createdAt: task.createdAt })
      const accepted = this.host.acceptance(input.taskId, false)
      if (accepted.decisionId !== null && accepted.runId !== null && accepted.acceptedAt !== null && accepted.reportRefs.length > 0) {
        tx.table('verification_results').put(`${caseId}:${accepted.decisionId}`, { caseId, decisionId: accepted.decisionId,
          runId: accepted.runId, candidateId: accepted.candidateId, reportRefs: [...accepted.reportRefs],
          acceptedAt: accepted.acceptedAt })
      }
      if (target === undefined) tx.table('verification_targets').put(targetId, { projectId: input.projectId,
        spaceId: project.spaceId, kind: input.milestoneId === null ? 'delivery' : 'milestone', milestoneId: input.milestoneId,
        pageId: input.taskId, currentCaseId: caseId, createdAt: task.createdAt })
    })
  }

  /**
   * Read an exact allocation receipt under current project and task permissions.
   * @param projectRunId - Original execution identity.
   * @param actorId - Current authorizer.
   * @param requestId - Exact request.
   * @returns the known committed attachment, or undefined; absence never proves a legacy command had no effects.
   */
  receipt(projectRunId: string, actorId: string, requestId: string):
  (VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }) | undefined {
    const id = VerificationAttachmentId(digest([projectRunId, actorId, requestId]))
    const record = this.domain.table('verification_attachments').get(id)
    if (record === undefined) return undefined
    this.host.assertRead(record.projectId, actorId); this.host.assertRead(record.taskId, actorId)
    return structuredClone({ id, ...record })
  }

  /**
   * Check the retained attachment and current target case before any executor effect.
   * @param projectRunId - Admitted execution.
   * @param taskId - Canonical verifier task.
   * @param actorId - Current authorizer.
   * @returns its frozen case, or undefined for unchanged legacy executions.
   */
  assertCurrent(projectRunId: string, taskId: string, actorId: string):
  (VerificationCaseRecord & { readonly id: VerificationCaseId }) | undefined {
    const attachment = [...this.domain.table('verification_attachments').entries()].find(([, item]) =>
      item.projectRunId === projectRunId && item.taskId === taskId && item.actorId === actorId
      && (item.state === 'active' || item.state === 'completed'))
    if (attachment === undefined) {
      const alias = this.domain.table('verification_aliases').get(taskId)
      if (alias?.projectRunId !== projectRunId) return undefined
      const target = this.domain.table('verification_targets').get(alias.targetId)
      if (this.switching.has(alias.targetId) || target?.currentCaseId !== alias.caseId) {
        this.host.fail('page/revision-conflict', 'This historical verifier no longer owns the current target case.')
      }
      return undefined
    }
    const [, record] = attachment, target = this.domain.table('verification_targets').get(record.targetId)
    this.host.assertWrite(taskId, actorId)
    if (this.switching.has(record.targetId) || target?.currentCaseId !== record.caseId) {
      this.host.fail('page/revision-conflict', 'The verification attachment is cancelled or its case has been replaced.')
    }
    const item = this.domain.table('verification_cases').get(record.caseId)
    if (item === undefined) this.host.fail('page/not-found', 'The retained verification case is unavailable.')
    return structuredClone({ id: record.caseId, ...item })
  }

  /**
   * Reserve one producer attempt once; a new project run cannot reset a case's spent budget.
   * @param input - Exact execution request and current authorizer.
   * @param authorize - Current queued checks.
   * @returns the retained admission identity.
   */
  async reserve(input: VerificationProducerAdmission,
    authorize: () => void): Promise<VerificationAttemptId | null> {
    return this.domain.transaction((tx) => {
      authorize()
      this.assertTask(input.taskId, input.actorId)
      const item = this.assertCurrent(input.projectRunId, input.taskId, input.actorId)
      if (item?.spec == null) return null
      const caseId = VerificationCaseId(item.id), id = VerificationAttemptId(digest([caseId, input.requestId]))
      const existing = tx.table('verification_attempts').get(id)
      if (existing !== undefined) return id
      const attempts = [...tx.table('verification_attempts').entries()].filter(([, attempt]) => attempt.caseId === caseId)
      if (attempts.some(([, attempt]) => attempt.runId === null
        || tx.table('runs').get(attempt.runId)?.endedAt == null)) {
        this.host.fail('task/active-run', 'The previous verification admission must have a known settled outcome before another attempt.')
      }
      if (attempts.length >= item.maxAttempts) this.host.fail('page/forbidden', 'The retained verification case producer budget is exhausted.')
      tx.table('verification_attempts').put(id, { caseId, projectRunId: input.projectRunId, actorId: input.actorId,
        requestId: input.requestId, runId: null, createdAt: new Date().toISOString() })
      return id
    })
  }

  /**
   * Count consumed admissions for the exact current case, independent of project run baselines.
   * @param projectRunId - Current execution.
   * @param taskId - Verifier task.
   * @param actorId - Authorizer.
   * @returns consumed producer slots, or null for a legacy execution.
   */
  attemptCount(projectRunId: string, taskId: string, actorId: string): number | null {
    const item = this.assertCurrent(projectRunId, taskId, actorId)
    return item?.spec == null ? null : [...this.domain.table('verification_attempts').entries()].filter(([, row]) => row.caseId === item.id).length
  }

  /**
   * Detach a project execution without erasing reports or another subscriber's authority.
   * @param projectRunId - Cancelled execution.
   * @param actorId - Current authorizer.
   * @param authorize - Caller authorization.
   * @returns verifier task IDs which no longer have any active subscribers.
   */
  async detach(projectRunId: string, actorId: string, authorize: () => void): Promise<readonly string[]> {
    return this.domain.transaction((tx) => {
      authorize()
      const tasks: string[] = []
      for (const [id, row] of tx.table('verification_attachments').entries()) {
        if (row.projectRunId !== projectRunId || row.actorId !== actorId || row.state !== 'active') continue
        tx.table('verification_attachments').put(id, { ...row, state: 'cancelled' })
        if (![...tx.table('verification_attachments').entries()].some(([, other]) => other.caseId === row.caseId
          && other.projectRunId !== projectRunId && other.state === 'active')) tasks.push(row.taskId)
      }
      return tasks
    })
  }

  /**
   * List readable stable targets without expanding their historical cases.
   * @param projectId - Current project.
   * @param actorId - Current reader.
   * @returns bounded current target summaries.
   */
  targets(projectId: string, actorId: string): readonly VerificationTargetView[] {
    this.host.assertRead(projectId, actorId)
    return [...this.domain.table('verification_targets').entries()].flatMap(([id, target]) => {
      if (target.projectId !== projectId || !this.readable(target.pageId, actorId)) return []
      const page = this.domain.table('pages').get(target.pageId)
      if (page === undefined) return []
      const item = target.currentCaseId === null ? undefined : this.domain.table('verification_cases').get(target.currentCaseId)
      const approval = item === undefined ? null : this.host.acceptance(item.taskId)
      const result = target.currentCaseId === null ? undefined : this.result(target.currentCaseId)
      const refs = result?.reportRefs.filter(pin => this.readable(pin.pageId, actorId, pin.revisionId)) ?? []
      const state = result === undefined ? item?.legacyDecisionId == null ? 'unverified' as const : 'blocked' as const
        : approval?.current === true && approval.decisionId === result.decisionId ? 'approved' as const : 'blocked' as const
      return [{ id, projectId, kind: target.kind, milestoneId: target.milestoneId, pageId: target.pageId, title: page.title,
        currentCaseId: target.currentCaseId, currentCase: item === undefined || target.currentCaseId === null ? null : {
          id: target.currentCaseId, state,
          historicallyApproved: result !== undefined || item.legacyDecisionId !== null,
          planVersion: item.spec?.planVersion ?? item.legacyPlanVersion ?? 1,
          decisionId: result?.decisionId ?? item.legacyDecisionId, reportRefs: refs } }]
    })
  }

  /**
   * Page retained case metadata; inaccessible historical tasks and reports are omitted.
   * @param targetId - Stable target identity.
   * @param actorId - Current reader.
   * @param options - Bounded page and opaque cursor.
   * @returns permission-filtered history and the next cursor.
   */
  history(targetId: VerificationTargetId, actorId: string, options: { limit: number; cursor?: string }): VerificationHistory {
    const target = this.domain.table('verification_targets').get(targetId)
    if (target === undefined) this.host.fail('page/not-found', 'The verification target is unavailable.')
    this.host.assertRead(target.projectId, actorId); this.host.assertRead(target.pageId, actorId)
    const items = [...this.domain.table('verification_cases').entries()].filter(([, item]) => item.targetId === targetId)
      .sort(([a], [b]) => b.localeCompare(a)).filter(([id]) => options.cursor === undefined || id < options.cursor)
      .flatMap(([id, item]) => {
        if (!this.readable(item.taskId, actorId)) return []
        const result = this.result(id)
        return [{ id, planVersion: item.spec?.planVersion ?? item.legacyPlanVersion ?? 1, taskId: item.taskId,
          legacy: item.spec === null || item.legacyDecisionId !== null, createdAt: item.createdAt,
          decisionId: result?.decisionId ?? item.legacyDecisionId,
          reportRefs: result?.reportRefs.filter(pin => this.readable(pin.pageId, actorId, pin.revisionId)) ?? [] }]
      })
    const page = items.slice(0, options.limit)
    return structuredClone({ items: page, nextCursor: items.length > page.length ? page.at(-1)?.id ?? null : null })
  }

  private result(caseId: VerificationCaseId) {
    return [...this.domain.table('verification_results').entries()].map(([, row]) => row)
      .filter(row => row.caseId === caseId)
      .sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt) || b.decisionId.localeCompare(a.decisionId))[0]
  }

  private assertSources(spec: VerificationCaseSpec, projectId: string, actorId: string): void {
    if (this.domain.table('structured_plans').get(projectId)?.activeVersion !== spec.planVersion) {
      this.host.fail('page/revision-conflict', 'The verification case belongs to a different active plan.')
    }
    for (const source of spec.sourceEvidence) {
      const meta = this.domain.table('task_meta').get(source.taskId)
      const run = this.domain.table('runs').get(source.runId)
      const decision = meta?.acceptedRunId == null ? undefined
        : this.domain.table('acceptances').get(meta.acceptedDecisionId ?? meta.acceptedRunId)
      const artifacts = currentRunArtifacts(decision?.artifacts ?? run?.artifacts ?? []).map(item => ({
        pageId: item.pageId, revisionId: item.revisionId, digest: item.digest, mediaType: item.mediaType }))
      const pins = (decision?.reviewedInputs ?? run?.inputPins ?? []).map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId }))
      const artifactDigest = (items: typeof artifacts): string => digest([...items].sort((a, b) => a.pageId.localeCompare(b.pageId)))
      const pinDigest = (items: typeof pins): string => digest([...items].sort((a, b) => a.pageId.localeCompare(b.pageId)
        || a.revisionId.localeCompare(b.revisionId)))
      if (meta === undefined || meta.acceptedRunId !== source.runId || !this.host.dependencySatisfied(source.taskId, actorId)
        || source.candidateId !== null && meta.candidateId !== source.candidateId
        || acceptanceRequirementDigest(meta) !== source.requirementDigest
        || artifactDigest(artifacts) !== artifactDigest(source.artifacts)
        || pinDigest(pins) !== pinDigest(source.reviewedInputs)) {
        this.host.fail('page/revision-conflict', 'The selected accepted business evidence no longer matches this verification case.')
      }
    }
  }

  /**

   * Check an admitted task case without granting project execution authority.

   * @param taskId - Verification task.

   * @param actorId - Current authorizer.

   * @param expectedCaseId - Optional frozen reviewer identity.

   * @returns when case and business evidence remain exact.

   */
  assertTask(taskId: string, actorId: string, expectedCaseId?: string): void {
    const meta = this.domain.table('task_meta').get(taskId)
    const selectedCaseId = meta?.verificationCaseId ?? this.activeCaseId(taskId)
    if (selectedCaseId == null) {
      if (expectedCaseId !== undefined) this.host.fail('page/revision-conflict', 'The admitted verification case is unavailable.')
      return
    }
    const item = this.domain.table('verification_cases').get(selectedCaseId)
    const target = item === undefined ? undefined : this.domain.table('verification_targets').get(item.targetId)
    if (item === undefined || target === undefined || target.currentCaseId !== selectedCaseId
      || this.switching.has(item.targetId) || expectedCaseId !== undefined && expectedCaseId !== selectedCaseId) {
      this.host.fail('page/revision-conflict', 'The verification task no longer selects the admitted case.')
    }
    this.host.assertRead(taskId, actorId)
    if (item.spec !== null) this.assertSources(item.spec, target.projectId, actorId)
  }

  /**

   * Identify a canonical page without trusting its title.

   * @param taskId - Existing task.

   * @returns whether a stable target owns it.

   */
  ownsTask(taskId: string): boolean {
    return [...this.domain.table('verification_targets').entries()].some(([, target]) => target.pageId === taskId)
  }

  /**
   * Check an existing milestone's proof without treating a hidden task as an absent target.
   * @param projectId - Current project.
   * @param milestoneId - Exact logical milestone.
   * @param actorId - Current execution authorizer.
   * @param projectRunId - Optional execution whose exact subscription must own the current case.
   * @returns whether the selected target result or an unchanged explicit manual milestone acceptance remains applicable.
   */
  milestoneCurrent(projectId: string, milestoneId: string, actorId: string, projectRunId?: string): boolean {
    this.host.assertRead(projectId, actorId)
    const target = this.domain.table('verification_targets').get(this.targetId(projectId, milestoneId))
    if (target === undefined) {
      const state = this.domain.table('structured_plans').get(projectId)
      const plan = state?.versions.find(version => version.version === state.activeVersion)?.plan
      const milestone = plan?.milestones.find(item => item.id === milestoneId)
      const receipt = state?.milestoneAcceptances.find(item => item.version === state.activeVersion && item.milestoneId === milestoneId)
      if (milestone === undefined || receipt === undefined) return false
      const linked = milestone.taskIds.length > 0 ? milestone.taskIds
        : plan?.phases.find(phase => phase.id === milestone.phaseId)?.taskIds ?? []
      const acceptedAt = Date.parse(receipt.acceptedAt)
      return Number.isFinite(acceptedAt) && linked.every((taskId) => {
        const meta = this.domain.table('task_meta').get(taskId)
        const sourceAt = Date.parse(meta?.acceptedAt ?? meta?.humanTask?.acceptance?.acceptedAt ?? '')
        return this.readable(taskId, actorId) && this.host.dependencySatisfied(taskId, actorId)
          && Number.isFinite(sourceAt) && sourceAt <= acceptedAt
      })
    }
    if (!this.readable(target.pageId, actorId) || target.currentCaseId === null) return false
    if (projectRunId !== undefined && ![...this.domain.table('verification_attachments').entries()].some(([, row]) =>
      row.projectRunId === projectRunId && row.actorId === actorId && row.caseId === target.currentCaseId
      && (row.state === 'active' || row.state === 'completed'))) return false
    const result = this.result(target.currentCaseId), approval = this.host.acceptance(target.pageId)
    return result !== undefined && approval.current && result.decisionId === approval.decisionId
      && result.reportRefs.every(pin => this.readable(pin.pageId, actorId, pin.revisionId))
  }

  /**

   * Read the active nonlegacy case without changing legacy requirement digests.

   * @param taskId - Canonical task.

   * @returns case identity when versioned allocation owns this task.

   */
  activeCaseId(taskId: string): VerificationCaseId | undefined {
    const target = [...this.domain.table('verification_targets').entries()].find(([, row]) => row.pageId === taskId)?.[1]
    if (target?.currentCaseId == null || this.domain.table('verification_cases').get(target.currentCaseId)?.spec == null) return undefined
    return target.currentCaseId
  }

  /**

   * Check current source applicability without modifying a selected historical decision.

   * @param taskId - Canonical task.

   * @returns whether the case's retained authorizer still has exact applicable evidence.

   */
  applicable(taskId: string): boolean {
    const caseId = this.activeCaseId(taskId)
    if (caseId === undefined) return true
    const attachment = [...this.domain.table('verification_attachments').entries()].find(([, row]) => row.caseId === caseId)?.[1]
    if (attachment === undefined) return false
    try { this.assertTask(taskId, attachment.actorId, caseId); return true } catch (error) {
      if (error instanceof Error && 'code' in error) return false
      throw error
    }
  }

  /**

   * Check a producer's exact reserved slot.

   * @param attemptId - Trusted admission token.

   * @param taskId - Canonical task.

   * @param actorId - Current authorizer.

   * @returns when its unconsumed admission is current.

   */
  assertAdmission(attemptId: VerificationAttemptId | undefined, taskId: string, actorId: string): void {
    const caseId = this.activeCaseId(taskId)
    if (caseId === undefined) return
    const attempt = attemptId === undefined ? undefined : this.domain.table('verification_attempts').get(attemptId)
    if (attempt === undefined || attempt.caseId !== caseId || attempt.actorId !== actorId || attempt.runId !== null) {
      this.host.fail('page/forbidden', 'Verification production requires its exact unconsumed case budget admission.')
    }
    this.assertCurrent(attempt.projectRunId, taskId, actorId)
  }

  /**

   * Require every frozen case source at producer admission.

   * @param taskId - Canonical task.

   * @param pins - Actual delegated execution inputs.

   * @returns when all declared evidence is pinned.

   */
  assertInputPins(taskId: string, pins: readonly { pageId: string; revisionId: string }[]): void {
    const caseId = this.activeCaseId(taskId)
    const spec = caseId === undefined ? undefined : this.domain.table('verification_cases').get(caseId)?.spec
    if (spec != null && spec.inputs.some(source => !pins.some(pin => pin.pageId === source.pageId
      && pin.revisionId === source.revisionId))) {
      this.host.fail('page/forbidden', 'A verifier producer must receive every exact frozen case input.')
    }
  }

  /**

   * Bind an admitted producer to its actual run once.

   * @param attemptId - Retained admission.

   * @param runId - Allocated run.

   * @param authorize - Current checks.

   * @returns when the exact association is durable.

   */
  async bind(attemptId: VerificationAttemptId, runId: string, authorize: () => void): Promise<void> {
    await this.domain.transaction((tx) => {
      authorize()
      const attempt = tx.table('verification_attempts').get(attemptId), run = tx.table('runs').get(runId)
      const item = attempt === undefined ? undefined : tx.table('verification_cases').get(attempt.caseId)
      if (attempt === undefined || run === undefined || item?.taskId !== run.taskPageId
        || attempt.runId !== null && attempt.runId !== runId) this.host.fail('page/revision-conflict', 'The verification admission does not identify this producer run.')
      if (attempt.runId === null) tx.table('verification_attempts').put(attemptId, { ...attempt, runId })
    })
  }

  /**

   * Recover an exact producer owner.

   * @param runId - Existing run.

   * @returns retained execution owner, if this is a case attempt.

   */
  owner(runId: string): { readonly projectRunId: string; readonly actorId: string } | undefined {
    const item = [...this.domain.table('verification_attempts').entries()].find(([, row]) => row.runId === runId)?.[1]
    return item === undefined ? undefined : { projectRunId: item.projectRunId, actorId: item.actorId }
  }

  /**

   * Retain successful subscriptions without keeping their executors active.

   * @param projectRunId - Delivered execution.

   * @param actorId - Current authorizer.

   * @param authorize - Current checks.

   * @returns when completion is durable.

   */
  async complete(projectRunId: string, actorId: string, authorize: () => void): Promise<void> {
    await this.domain.transaction((tx) => {
      authorize()
      for (const [id, row] of tx.table('verification_attachments').entries()) {
        if (row.projectRunId === projectRunId && row.actorId === actorId && row.state === 'active') {
          tx.table('verification_attachments').put(id, { ...row, state: 'completed' })
        }
      }
    })
  }
}
