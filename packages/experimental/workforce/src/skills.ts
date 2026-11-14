/**
 * Provider of `ctx.skillPromotions`.
 * Evaluation reuses {@link ProbationRunner} against a shadow workforce record, so a skill run cannot complete
 * real probation. Shared use changes the role template only after the configured owner approves.
 * @module @moonweaveai/dsh-experimental-workforce/skills
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { RequisitionId } from './types.ts'
import type { WorkforceRecord } from './types.ts'
import type { EvaluationRoleClass, RoleTemplate, RoleTemplateId, RoleTemplateService } from './assembly-types.ts'
import { ProbationRunner, type ProbationExecution } from './probation.ts'
import type { LoadedProbationTask } from './probation-loader.ts'
import { SkillPromotionError } from './skills-errors.ts'
import { evaluationFromSuite, promotionRefusal, tasksForSkill } from './skills-judge.ts'
import { canonicalSkillMarkdown, parseSkillMarkdown } from './skills-draft.ts'
import { changelogKey } from './skills-schema.ts'
import type { skillPromotionDomainSpec } from './skills-schema.ts'
import {
  SkillChangeId, SkillDecisionId, SkillLineId,
} from './skills-types.ts'
import type {
  SkillActor, SkillApplyIntent, SkillChange, SkillChangeKind, SkillChangelogEntry, SkillDecision, SkillDecisionKind,
  SkillEvaluation, SkillLine, SkillPromotionService, SkillStatus, SkillSubmission,
} from './skills-types.ts'

/** Tunables of skill promotion. The plugin fills them from validated config. */
export interface SkillPromotionLimits {
  readonly temporaryRoot: string
  readonly retainHomes: boolean
  readonly mode: 'replay' | 'live' | 'record'
  readonly maxDraftBytes: number
  readonly maxCandidates: number
  readonly approvalDays: number
  readonly ownerPrincipal: string
}

/** Dependencies of {@link SkillPromotionProvider}. */
export interface SkillPromotionProviderOptions {
  readonly clock: Clock
  /** Mints raw id text. */
  readonly ids: () => string
  readonly limits: SkillPromotionLimits
  readonly domain: Domain<typeof skillPromotionDomainSpec>
  readonly templates: Pick<RoleTemplateService, 'get' | 'register'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'get' | 'audit'>
  readonly tasks: readonly LoadedProbationTask[]
  readonly execution: ProbationExecution
}

const DAY_MS = 86_400_000
const MAX_REASON = 400

/**
 * Reject limits outside the config schema. Direct construction uses the same rules as the loader.
 * @param limits - limits to check.
 */
function assertLimits(limits: SkillPromotionLimits): void {
  const whole = (name: string, value: number, min: number, max: number): void => {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new SkillPromotionError('invalid-config', `${name} must be a whole number from ${String(min)} to ${String(max)}.`)
    }
  }
  if (limits.temporaryRoot.trim().length === 0) {
    throw new SkillPromotionError('invalid-config', 'temporaryRoot must be a non-empty directory path.')
  }
  whole('maxDraftBytes', limits.maxDraftBytes, 1024, 1_048_576)
  whole('maxCandidates', limits.maxCandidates, 1, 10_000)
  whole('approvalDays', limits.approvalDays, 1, 90)
  if (limits.ownerPrincipal.trim().length === 0) {
    throw new SkillPromotionError('invalid-config', 'ownerPrincipal must name the human who approves shared skills.')
  }
}

function sameSkills(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((skill, index) => skill === right[index])
}

function shadowRecord(line: SkillLine): WorkforceRecord {
  return {
    residentId: line.residentId,
    requisitionId: RequisitionId(`skill:${line.id}`),
    circleId: line.circleId,
    role: 'skill-promotion',
    state: 'probation',
    kind: 'standing',
    hiredAt: line.createdAt,
    since: line.updatedAt,
    history: [],
  }
}

interface LineExtras {
  readonly draftRevision?: number
  readonly description?: string
  readonly tags?: readonly string[]
  readonly body?: string
  readonly markdown?: string
  readonly origin?: SkillLine['origin']
  readonly evaluation?: SkillEvaluation
  readonly floorScore?: number
  readonly sharedVersion?: number
  readonly inboxItemId?: string
  readonly intent?: SkillApplyIntent
  readonly changeId?: SkillChangeId
  readonly clearEvaluation?: boolean
  readonly clearInbox?: boolean
  readonly clearChange?: boolean
}

function nextLine(line: SkillLine, status: SkillStatus, at: number, extras: LineExtras = {}): SkillLine {
  const evaluation = extras.clearEvaluation === true ? undefined : extras.evaluation ?? line.evaluation
  const inboxItemId = extras.clearInbox === true ? undefined : extras.inboxItemId ?? line.inboxItemId
  const changeId = extras.clearChange === true ? undefined : extras.changeId ?? line.changeId
  const floorScore = extras.floorScore ?? line.floorScore
  const sharedVersion = extras.sharedVersion ?? line.sharedVersion
  return {
    id: line.id,
    templateId: line.templateId,
    residentId: line.residentId,
    circleId: line.circleId,
    origin: extras.origin ?? line.origin,
    name: line.name,
    description: extras.description ?? line.description,
    tags: extras.tags ?? line.tags,
    body: extras.body ?? line.body,
    markdown: extras.markdown ?? line.markdown,
    draftRevision: extras.draftRevision ?? line.draftRevision,
    status,
    createdAt: line.createdAt,
    updatedAt: at,
    ...evaluation === undefined ? {} : { evaluation },
    ...floorScore === undefined ? {} : { floorScore },
    ...sharedVersion === undefined ? {} : { sharedVersion },
    ...inboxItemId === undefined ? {} : { inboxItemId },
    ...extras.intent === undefined ? {} : { intent: extras.intent },
    ...changeId === undefined ? {} : { changeId },
  }
}

/** Stores skill lines and applies owner decisions to role templates. */
export class SkillPromotionProvider implements SkillPromotionService {
  private readonly cancellation = new AbortController()
  private active: ProbationRunner | undefined
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param options - clock, limits, storage, templates, inbox, corpus, and execution.
   * @throws SkillPromotionError `invalid-config` when a limit is out of range.
   */
  constructor(private readonly options: SkillPromotionProviderOptions) {
    assertLimits(options.limits)
  }

  /**
   * Reject new work, cancel the evaluation in flight, and wait for it to leave its home.
   * @returns after owned work settles.
   */
  async close(): Promise<void> {
    this.closed = true
    this.cancellation.abort()
    const runner = this.active
    if (runner !== undefined) await runner.close()
    await this.tail
  }

  /** @inheritDoc */
  submit(input: SkillSubmission): Promise<SkillLine> {
    return this.serial(() => this.submitLine(input))
  }

  /** @inheritDoc */
  line(id: SkillLineId): SkillLine | undefined {
    this.gate()
    const found = this.options.domain.table('lines').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  lines(templateId: RoleTemplateId): readonly SkillLine[] {
    this.gate()
    return this.all().filter(item => item.templateId === templateId).sort((a, b) => a.name.localeCompare(b.name))
      .map(item => structuredClone(item))
  }

  /** @inheritDoc */
  evaluate(id: SkillLineId): Promise<SkillLine> {
    return this.serial(() => this.evaluateLine(id))
  }

  /** @inheritDoc */
  requestPromotion(id: SkillLineId, by: MemberRef): Promise<SkillLine> {
    return this.serial(() => this.requestPromotionLine(id, by))
  }

  /** @inheritDoc */
  settlePromotion(id: SkillLineId): Promise<SkillLine> {
    return this.serial(() => this.settlePromotionLine(id))
  }

  /** @inheritDoc */
  requestChange(id: SkillLineId, kind: SkillChangeKind, reason: string, by: MemberRef): Promise<SkillChange> {
    return this.serial(() => this.requestChangeLine(id, kind, reason, by))
  }

  /** @inheritDoc */
  settleChange(id: SkillChangeId): Promise<SkillChange> {
    return this.serial(() => this.settleChangeLine(id))
  }

  /** @inheritDoc */
  shared(templateId: RoleTemplateId): readonly string[] {
    this.gate()
    return this.all().filter(item => item.templateId === templateId && item.status === 'shared')
      .map(item => item.name).sort((a, b) => a.localeCompare(b))
  }

  /** @inheritDoc */
  withheld(templateId: RoleTemplateId): readonly string[] {
    this.gate()
    return this.all().filter(item => item.templateId === templateId && item.status !== 'shared')
      .map(item => item.name).sort((a, b) => a.localeCompare(b))
  }

  /** @inheritDoc */
  changelog(templateId: RoleTemplateId, name: string): readonly SkillChangelogEntry[] {
    this.gate()
    return [...this.options.domain.table('changelog').entries()].map(([, row]) => row)
      .filter(row => row.templateId === templateId && row.name === name)
      .sort((a, b) => a.version - b.version || a.kind.localeCompare(b.kind))
      .map(row => structuredClone(row))
  }

  /** @inheritDoc */
  decisions(subjectId: string): readonly SkillDecision[] {
    this.gate()
    return [...this.options.domain.table('decisions').entries()].map(([, row]) => row)
      .filter(row => row.subjectId === subjectId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
      .map(row => structuredClone(row))
  }

  private gate(): void {
    if (this.closed) {
      throw new SkillPromotionError('closed', 'The skill promotion service is closed; load the plugin again.')
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    this.gate()
    const run = this.tail.then(() => {
      this.gate()
      return work()
    })
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private mint(): string {
    return this.options.ids()
  }

  private all(): SkillLine[] {
    return [...this.options.domain.table('lines').entries()].map(([, row]) => row)
  }

  private requireLine(id: SkillLineId): SkillLine {
    const found = this.options.domain.table('lines').get(id)
    if (found === undefined) throw new SkillPromotionError('not-found', `No skill line has id '${id}'.`)
    return found
  }

  private named(templateId: RoleTemplateId, name: string): SkillLine | undefined {
    return this.all().find(item => item.templateId === templateId && item.name === name)
  }

  private residentActor(line: SkillLine): MemberRef {
    return { kind: 'agent', resident: line.residentId }
  }

  private decision(
    subjectId: string, kind: SkillDecisionKind, actor: SkillActor, note: string, score?: number,
  ): SkillDecision {
    return {
      id: SkillDecisionId(this.mint()), subjectId, kind, at: this.now(), actor, note,
      ...score === undefined ? {} : { score },
    }
  }

  private async put(line: SkillLine, decision: SkillDecision): Promise<SkillLine> {
    await this.options.domain.transaction((tx) => {
      tx.table('lines').put(line.id, line)
      tx.table('decisions').put(decision.id, decision)
    })
    return structuredClone(line)
  }

  private async submitLine(input: SkillSubmission): Promise<SkillLine> {
    if (this.options.templates.get(input.templateId) === undefined) {
      throw new SkillPromotionError('template', `Role template '${input.templateId}' is missing; register it before submitting a skill.`)
    }
    const draft = parseSkillMarkdown(input.markdown, this.options.limits.maxDraftBytes)
    const markdown = canonicalSkillMarkdown(draft)
    const at = this.now()
    const existing = this.named(input.templateId, draft.name)
    if (existing === undefined && this.all().length >= this.options.limits.maxCandidates) {
      throw new SkillPromotionError('limit', 'The stored skill limit was reached; revoke an unused line before submitting another.')
    }
    if (existing !== undefined && (existing.status === 'shared' || existing.status === 'pending-promotion' || existing.status === 'applying')) {
      throw new SkillPromotionError('state', `Skill '${draft.name}' is ${existing.status}; demote it or settle the open approval before replacing the draft.`)
    }
    const line = existing === undefined
      ? nextLine({
        id: SkillLineId(this.mint()), templateId: input.templateId, residentId: input.residentId, circleId: input.circleId,
        origin: input.origin, name: draft.name, description: draft.description, tags: draft.tags, body: draft.body, markdown,
        draftRevision: 1, status: 'candidate', createdAt: at, updatedAt: at,
      }, 'candidate', at)
      : nextLine(existing, 'candidate', at, {
        origin: input.origin, description: draft.description, tags: draft.tags, body: draft.body, markdown,
        draftRevision: existing.draftRevision + 1, clearEvaluation: true, clearInbox: true, clearChange: true,
      })
    return this.put(line, this.decision(line.id, 'submitted', this.residentActor(line), `Stored draft revision ${String(line.draftRevision)}.`))
  }

  private async evaluateLine(id: SkillLineId): Promise<SkillLine> {
    const line = this.requireLine(id)
    if (line.status !== 'candidate' && line.status !== 'rejected' && line.status !== 'demoted') {
      throw new SkillPromotionError('state', `Skill '${line.name}' is ${line.status}; submit a draft or demote it before evaluating.`)
    }
    const template = this.options.templates.get(line.templateId)
    if (template === undefined) {
      throw new SkillPromotionError('template', `Role template '${line.templateId}' is missing; restore it before evaluating.`)
    }
    const tasks = tasksForSkill(this.options.tasks, template.evaluationSet.roleClass, template.evaluationSet.taskIds, line.tags)
    if (tasks.length === 0) {
      const at = this.now()
      const evaluation: SkillEvaluation = {
        status: 'inconclusive', mode: this.options.limits.mode, at, taskIds: [], taskId: line.name,
        attempts: [{ taskId: line.name, code: 'corpus', message: 'No evaluation task carries this skill\'s tags.' }],
      }
      await this.put(
        nextLine(line, line.status, at, { evaluation }),
        this.decision(line.id, 'evaluated', { kind: 'system' }, 'No evaluation task carries this skill\'s tags.'),
      )
      throw new SkillPromotionError('corpus', `No task in template '${line.templateId}' exercises '${line.name}'; tag a task or change the skill tags.`)
    }
    const suite = await this.runSuite(line, tasks, template.evaluationSet.roleClass)
    const at = this.now()
    const evaluation = evaluationFromSuite(suite, tasks, this.options.limits.mode, at)
    const note = evaluation.status === 'concluded'
      ? `Evaluated ${String(evaluation.taskIds.length)} tasks at score ${String(evaluation.score)}.`
      : `Evaluation of ${evaluation.taskId} was inconclusive.`
    const decision = evaluation.status === 'concluded'
      ? this.decision(line.id, 'evaluated', { kind: 'system' }, note, evaluation.score)
      : this.decision(line.id, 'evaluated', { kind: 'system' }, note)
    return this.put(nextLine(line, line.status, at, { evaluation }), decision)
  }

  private async runSuite(
    line: SkillLine, tasks: LoadedProbationTask[], roleClass: EvaluationRoleClass,
  ): Promise<Awaited<ReturnType<ProbationRunner['run']>>> {
    const record = shadowRecord(line)
    const runner = new ProbationRunner({
      limits: {
        temporaryRoot: this.options.limits.temporaryRoot,
        retainHomes: this.options.limits.retainHomes,
        mode: this.options.limits.mode,
      },
      tasks,
      execution: {
        run: request => this.options.execution.run({
          ...request,
          signal: AbortSignal.any([request.signal, this.cancellation.signal]),
        }),
      },
      workforce: { record: () => record, completeProbation: async () => record },
      evaluationSet: () => ({ roleClass, taskIds: tasks.map(item => item.task.id) }),
    })
    this.active = runner
    try {
      return await runner.run(line.residentId)
    } catch (error) {
      if (this.closed || this.cancellation.signal.aborted) {
        throw new SkillPromotionError('closed', 'Skill evaluation was cancelled; evaluate again after the plugin restarts.')
      }
      throw new SkillPromotionError('evaluation', 'Skill evaluation failed; fix the execution provider and evaluate again.', { cause: error })
    } finally {
      this.active = undefined
      if (!this.closed) await runner.close()
    }
  }

  private async requestPromotionLine(id: SkillLineId, by: MemberRef): Promise<SkillLine> {
    const line = this.requireLine(id)
    if (this.openChange(line.id) !== undefined) {
      throw new SkillPromotionError('state', `Skill '${line.name}' has an open revocation or demotion; settle it before promoting.`)
    }
    if (line.status === 'pending-promotion') {
      const item = line.inboxItemId === undefined ? undefined : this.options.inbox.get(InboxItemId(line.inboxItemId))
      if (item?.state === 'open') return structuredClone(line)
      throw new SkillPromotionError('state', `Skill '${line.name}' already has an approval; call settlePromotion before requesting another.`)
    }
    if (line.status === 'applying') {
      throw new SkillPromotionError('state', `Skill '${line.name}' is applying; call settlePromotion to finish it.`)
    }
    if (line.status !== 'candidate' && line.status !== 'rejected' && line.status !== 'demoted') {
      throw new SkillPromotionError('state', `Skill '${line.name}' is ${line.status}; demote a shared skill before promoting a new draft.`)
    }
    const evaluation = line.evaluation
    if (evaluation === undefined) {
      throw new SkillPromotionError('not-promotable', 'Evaluate the skill before requesting promotion.')
    }
    if (evaluation.status !== 'concluded') {
      throw new SkillPromotionError('not-promotable', 'The evaluation was inconclusive; correct the reported attempts and evaluate again.')
    }
    const refusal = promotionRefusal(evaluation, line.floorScore)
    if (refusal !== undefined) throw new SkillPromotionError('not-promotable', refusal)
    const { score } = evaluation
    const item = await this.options.inbox.post({
      kind: 'approval',
      to: [this.options.limits.ownerPrincipal],
      from: by,
      title: `Share skill ${line.name}`,
      body: `Share skill ${line.name} on template ${line.templateId}. Score ${String(score)}. Draft revision ${String(line.draftRevision)}.`,
      basis: { trigger: `workforce:skill-promotion:${line.id}:${String(line.draftRevision)}` },
      expiresAt: this.now() + this.options.limits.approvalDays * DAY_MS,
    })
    return this.put(
      nextLine(line, 'pending-promotion', this.now(), { inboxItemId: item.id }),
      this.decision(line.id, 'promotion-requested', by, `Asked the owner to share draft revision ${String(line.draftRevision)}.`, score),
    )
  }

  private async settlePromotionLine(id: SkillLineId): Promise<SkillLine> {
    const line = this.requireLine(id)
    if (line.status === 'shared') return structuredClone(line)
    if (line.status === 'applying' && line.intent?.kind === 'promote') return this.finish(line, 'promote')
    if (line.status !== 'pending-promotion' || line.inboxItemId === undefined) {
      throw new SkillPromotionError('state', `Skill '${line.name}' has no promotion approval to settle.`)
    }
    const outcome = this.ownerOutcome(line.inboxItemId)
    if (outcome.kind === 'expired') {
      await this.put(
        nextLine(line, 'candidate', this.now(), { clearInbox: true }),
        this.decision(line.id, 'promotion-expired', { kind: 'system' }, 'The promotion approval expired.'),
      )
      throw new SkillPromotionError('approval', 'The promotion approval expired; request promotion again.')
    }
    if (outcome.kind === 'rejected') {
      return this.put(
        nextLine(line, 'rejected', this.now(), { clearInbox: true }),
        this.decision(line.id, 'promotion-rejected', outcome.actor, outcome.note ?? 'The owner rejected promotion.'),
      )
    }
    return this.finish(line, 'promote', outcome.actor)
  }

  private async requestChangeLine(
    id: SkillLineId, kind: SkillChangeKind, reason: string, by: MemberRef,
  ): Promise<SkillChange> {
    const trimmed = reason.trim()
    if (trimmed.length === 0 || trimmed.length > MAX_REASON) {
      throw new SkillPromotionError('invalid-draft', `The ${kind} reason must be from 1 to ${String(MAX_REASON)} characters.`)
    }
    const line = this.requireLine(id)
    if (line.status !== 'shared') {
      throw new SkillPromotionError('state', `Skill '${line.name}' is ${line.status}; only a shared skill can be ${kind}d.`)
    }
    if (this.openChange(line.id) !== undefined) {
      throw new SkillPromotionError('state', `Skill '${line.name}' already has an open change; settle it first.`)
    }
    const verb = kind === 'revoke' ? 'Revoke' : 'Demote'
    const item = await this.options.inbox.post({
      kind: 'approval',
      to: [this.options.limits.ownerPrincipal],
      from: by,
      title: `${verb} skill ${line.name}`,
      body: `${verb} skill ${line.name} on template ${line.templateId}. ${trimmed}`,
      basis: { trigger: `workforce:skill-${kind}:${line.id}:${String(line.sharedVersion ?? 0)}` },
      expiresAt: this.now() + this.options.limits.approvalDays * DAY_MS,
    })
    const change: SkillChange = {
      id: SkillChangeId(this.mint()), lineId: line.id, templateId: line.templateId, name: line.name, kind,
      reason: trimmed, status: 'pending', inboxItemId: item.id, requestedBy: by, at: this.now(),
    }
    const decisionKind: SkillDecisionKind = kind === 'revoke' ? 'revocation-requested' : 'demotion-requested'
    const decision = this.decision(line.id, decisionKind, by, `${verb} requested: ${trimmed}`)
    const stored = nextLine(line, line.status, this.now(), { changeId: change.id })
    await this.options.domain.transaction((tx) => {
      tx.table('lines').put(stored.id, stored)
      tx.table('changes').put(change.id, change)
      tx.table('decisions').put(decision.id, decision)
    })
    return structuredClone(change)
  }

  private async settleChangeLine(id: SkillChangeId): Promise<SkillChange> {
    const change = this.options.domain.table('changes').get(id)
    if (change === undefined) throw new SkillPromotionError('not-found', `No skill change has id '${id}'.`)
    if (change.status === 'applied' || change.status === 'rejected') return structuredClone(change)
    const line = this.requireLine(change.lineId)
    if (change.status === 'applying' || line.status === 'applying') {
      const outcome = this.ownerOutcome(change.inboxItemId)
      if (outcome.kind !== 'approved') {
        await this.rejectChange(change, 'revocation-expired', 'demotion-expired', outcome.actor, 'The change is no longer approved.')
        throw new SkillPromotionError('approval', 'The change is no longer approved; request it again. The skill stays shared.')
      }
      return this.finishChange(change, line, outcome.actor)
    }
    const outcome = this.ownerOutcome(change.inboxItemId)
    if (outcome.kind === 'expired') {
      await this.rejectChange(change, 'revocation-expired', 'demotion-expired', { kind: 'system' }, 'The change approval expired.')
      throw new SkillPromotionError('approval', 'The change approval expired; request it again. The skill stays shared.')
    }
    if (outcome.kind === 'rejected') {
      return this.rejectChange(
        change,
        'revocation-rejected',
        'demotion-rejected',
        outcome.actor,
        outcome.note ?? 'The owner rejected the change.',
      )
    }
    const applying: SkillChange = { ...change, status: 'applying' }
    await this.options.domain.transaction((tx) => { tx.table('changes').put(applying.id, applying) })
    return this.finishChange(applying, line, outcome.actor)
  }

  private async rejectChange(
    change: SkillChange,
    revokeKind: SkillDecisionKind,
    demoteKind: SkillDecisionKind,
    actor: SkillActor,
    note: string,
  ): Promise<SkillChange> {
    const rejected: SkillChange = { ...change, status: 'rejected' }
    const line = this.requireLine(change.lineId)
    const decision = this.decision(line.id, change.kind === 'revoke' ? revokeKind : demoteKind, actor, note)
    await this.options.domain.transaction((tx) => {
      tx.table('changes').put(rejected.id, rejected)
      tx.table('lines').put(line.id, nextLine(line, line.status === 'applying' ? 'shared' : line.status, this.now(), { clearChange: true }))
      tx.table('decisions').put(decision.id, decision)
    })
    return structuredClone(rejected)
  }

  private async finishChange(change: SkillChange, line: SkillLine, actor: SkillActor): Promise<SkillChange> {
    const ready = line.changeId === change.id ? line : nextLine(line, line.status, this.now(), { changeId: change.id })
    await this.finish(ready, change.kind, actor)
    const stored = this.options.domain.table('changes').get(change.id)
    if (stored === undefined) {
      throw new SkillPromotionError('commit-unknown', 'The change disappeared during settlement; read the skill line before retrying.')
    }
    return structuredClone(stored)
  }

  private async finish(
    line: SkillLine,
    kind: 'promote' | SkillChangeKind,
    actor: SkillActor = { kind: 'system' },
  ): Promise<SkillLine> {
    const intent = line.intent?.kind === kind ? line.intent : this.plan(line.templateId, line.name, kind)
    const applying = nextLine(line, 'applying', this.now(), { intent })
    if (line.status !== 'applying' || line.intent?.kind !== kind) await this.saveLine(applying)
    try {
      await this.ensureTemplate(intent)
      return await this.commit(applying, kind, intent, actor)
    } catch (error) {
      if (error instanceof SkillPromotionError) throw error
      throw new SkillPromotionError('commit-unknown', 'Settlement did not finish; repeat it before requesting another change.', { cause: error })
    }
  }

  private plan(templateId: RoleTemplateId, name: string, kind: 'promote' | SkillChangeKind): SkillApplyIntent {
    const current = this.options.templates.get(templateId)
    if (current === undefined) {
      throw new SkillPromotionError('template', `Role template '${templateId}' is missing; restore it and repeat settlement.`)
    }
    const skills = kind === 'promote'
      ? current.skills.includes(name) ? [...current.skills] : [...current.skills, name]
      : current.skills.filter(skill => skill !== name)
    return { kind, templateId, templateVersion: current.version + 1, skills }
  }

  private async ensureTemplate(intent: SkillApplyIntent): Promise<void> {
    const current = this.options.templates.get(intent.templateId)
    if (current === undefined) {
      throw new SkillPromotionError('template', `Role template '${intent.templateId}' is missing; restore it and repeat settlement.`)
    }
    const existing = this.options.templates.get(intent.templateId, intent.templateVersion)
    if (existing !== undefined) {
      if (!sameSkills(existing.skills, intent.skills)) {
        throw new SkillPromotionError('commit-unknown', 'That role template version has different skills; compare the template before retrying settlement.')
      }
      return
    }
    if (current.version + 1 !== intent.templateVersion) {
      throw new SkillPromotionError('commit-unknown', 'The role template changed during settlement; read the template and repeat settlement.')
    }
    const next: RoleTemplate = { ...current, version: intent.templateVersion, skills: [...intent.skills] }
    try {
      await this.options.templates.register(next)
    } catch (error) {
      const stored = this.options.templates.get(intent.templateId, intent.templateVersion)
      if (stored !== undefined && sameSkills(stored.skills, intent.skills)) return
      throw error
    }
    const stored = this.options.templates.get(intent.templateId, intent.templateVersion)
    if (stored === undefined || !sameSkills(stored.skills, intent.skills)) {
      throw new SkillPromotionError('commit-unknown', 'The stored role template does not match this settlement; compare it before retrying.')
    }
  }

  private async commit(
    line: SkillLine, kind: 'promote' | SkillChangeKind, intent: SkillApplyIntent, actor: SkillActor,
  ): Promise<SkillLine> {
    const current = this.requireLine(line.id)
    if (kind === 'promote' && current.status === 'shared') return structuredClone(current)
    if (kind !== 'promote' && (current.status === 'revoked' || current.status === 'demoted')) return structuredClone(current)
    const at = this.now()
    const previous = current.floorScore
    const score = current.evaluation?.status === 'concluded' ? current.evaluation.score : undefined
    const version = kind === 'promote' ? (current.sharedVersion ?? 0) + 1 : current.sharedVersion ?? 0
    if (version < 1) throw new SkillPromotionError('state', `Skill '${current.name}' has no shared version to ${kind}.`)
    let recordedScore: number | undefined
    if (kind === 'promote') {
      if (score === undefined) {
        throw new SkillPromotionError('not-promotable', 'Promotion has no concluded score; evaluate again before settling.')
      }
      recordedScore = score
    }
    const status: SkillStatus = kind === 'promote' ? 'shared' : kind === 'revoke' ? 'revoked' : 'demoted'
    const changelogKind = kind === 'promote' ? 'promoted' : kind === 'revoke' ? 'revoked' : 'demoted'
    const decisionKind: SkillDecisionKind = changelogKind
    const verb = kind === 'promote' ? 'Promoted' : kind === 'revoke' ? 'Revoked' : 'Demoted'
    const note = recordedScore === undefined
      ? `${verb} version ${String(version)}.`
      : `${verb} version ${String(version)} at score ${String(recordedScore)}.`
    const next = nextLine(current, status, at, {
      clearChange: true,
      clearInbox: true,
      ...recordedScore === undefined ? {} : { floorScore: recordedScore, sharedVersion: version },
    })
    const decision = recordedScore === undefined
      ? this.decision(current.id, decisionKind, actor, note)
      : this.decision(current.id, decisionKind, actor, note, recordedScore)
    const entry: SkillChangelogEntry = {
      id: changelogKey(current.templateId, current.name, version, changelogKind),
      templateId: current.templateId, name: current.name, version, kind: changelogKind, at,
      templateVersion: intent.templateVersion, note,
      ...recordedScore === undefined ? {} : { score: recordedScore },
      ...recordedScore !== undefined && previous !== undefined ? { previousScore: previous } : {},
    }
    await this.options.domain.transaction((tx) => {
      tx.table('lines').put(next.id, next)
      tx.table('decisions').put(decision.id, decision)
      tx.table('changelog').put(entry.id, entry)
      if (current.changeId !== undefined) {
        const change = tx.table('changes').get(current.changeId)
        if (change !== undefined) tx.table('changes').put(change.id, { ...change, status: 'applied', intent })
      }
    })
    return structuredClone(next)
  }

  private async saveLine(line: SkillLine): Promise<void> {
    await this.options.domain.transaction((tx) => { tx.table('lines').put(line.id, line) })
  }

  private openChange(lineId: SkillLineId): SkillChange | undefined {
    return [...this.options.domain.table('changes').entries()].map(([, row]) => row)
      .find(change => change.lineId === lineId && (change.status === 'pending' || change.status === 'applying'))
  }

  private ownerOutcome(itemId: string): {
    kind: 'approved' | 'rejected' | 'expired'
    actor: SkillActor
    note?: string
  } {
    const id = InboxItemId(itemId)
    const item = this.options.inbox.get(id)
    if (item === undefined) {
      throw new SkillPromotionError('approval', 'The approval item is missing; request the decision again.')
    }
    if (item.state === 'open') {
      throw new SkillPromotionError('approval', 'The owner has not decided; decide the inbox item, then settle again.')
    }
    if (item.state === 'expired') return { kind: 'expired', actor: { kind: 'system' } }
    if (item.state !== 'approved' && item.state !== 'rejected') {
      throw new SkillPromotionError('approval', `The approval item is ${item.state}; request a new decision.`)
    }
    const settled = [...this.options.inbox.audit(id)].reverse().find(entry => entry.action === item.state)
    if (settled?.actor.kind !== 'human' || settled.actor.principal !== this.options.limits.ownerPrincipal) {
      throw new SkillPromotionError('approval', 'The inbox has no decision by the configured owner; the skill stays unchanged.')
    }
    return {
      kind: item.state, actor: settled.actor,
      ...settled.note === undefined ? {} : { note: settled.note },
    }
  }
}
