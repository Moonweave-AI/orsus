/**
 * Provider of `ctx.objectives`: stores objectives and key results, enforces the tree
 * and authority rules, and recomputes bound key results from registered resolvers.
 * @module @moonweaveai/orsus-experimental-objectives/service
 */

import type { Domain, DomainTransaction } from '@moonweaveai/orsus-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import {
  BindingResolveFailed, CheckInNotFound, KeyResultBound, KeyResultNotFound, ObjectiveCycle, ObjectiveDepthExceeded, ObjectiveNotFound,
  ObjectivesAuthorityDenied, ObjectivesClosed, ObjectivesError, ObjectivesInvalid, ObjectivesLimitExceeded, ObjectivesNoResolver,
} from './errors.ts'
import { appendHistory, applyReading, keyResultProgress, weightedProgress } from './progress.ts'
import { bindingSchema, targetSchema } from './schema.ts'
import type { objectiveDomainSpec } from './schema.ts'
import {
  CheckInId, KeyResultId, MAX_CHECK_IN_NOTE_CHARS, MAX_DESCRIPTION_CHARS, MAX_MAGNITUDE, MAX_TITLE_CHARS, MAX_WEIGHT,
  OBJECTIVE_CONFIDENCES, ObjectiveId,
} from './types.ts'
import type {
  BindingChange, BindingReading, CheckInOptions, KeyResult, KeyResultBinding, KeyResultChange, KeyResultPatch, KeyResultTarget,
  KeyResultView, LinkedProjectId, MemberRef, NewKeyResult, NewObjective, NewObjectiveCheckIn, Objective, ObjectiveBindingResolver,
  ObjectiveChange, ObjectiveChangeListener, ObjectiveCheckIn, ObjectiveNode, ObjectiveOwner, ObjectivePatch, ObjectivePeriod,
  ObjectivesService, ObjectiveWriteCheck, RefreshOutcome, ResolvableBinding, ResolvableBindingKind,
} from './types.ts'

/** Domain the service holds open. The caller closes it after {@link ObjectivesEngine.close}. */
export type ObjectiveDomain = Domain<typeof objectiveDomainSpec>

/** Tunables and dependencies of one service. */
export interface ObjectivesEngineOptions {
  readonly clock: Clock
  /** Mints the raw text of a new id. Blank text is rejected. */
  readonly ids: () => string
  /** Minutes between refreshes of every bound key result. */
  readonly refreshMinutes: number
  /** Most bound key results resolved at the same time. */
  readonly refreshConcurrency: number
  /** Seconds a resolver may take before its read is aborted. */
  readonly resolveTimeoutSeconds: number
  /** Most levels of the objective tree. */
  readonly maxDepth: number
  /** Most objectives the workspace may hold. */
  readonly maxObjectives: number
  /** Most key results one objective may hold. */
  readonly maxKeyResultsPerObjective: number
  /** Most history points kept per key result. */
  readonly maxHistory: number
  /** Most check-ins one objective may hold, drafts included. */
  readonly maxCheckInsPerObjective: number
  /** Most participants one objective may list. */
  readonly maxParticipantsPerObjective: number
  /** Most linked projects one objective may list. */
  readonly maxProjectsPerObjective: number
  /**
   * Receives a failure that happens outside a caller's request, such as a timer refresh.
   * @param error - the failure.
   */
  readonly report: (error: unknown) => void
}

const MINUTE_MS = 60_000
const SECOND_MS = 1000

/** Binding kinds each target kind may use. `manual` fits every target. */
const BINDABLE_TARGETS: Readonly<Record<ResolvableBindingKind, readonly KeyResultTarget['kind'][]>> = {
  'task-rate': ['task-rate'],
  'record-aggregate': ['number', 'currency'],
}

function text(value: string, field: string, max: number): string {
  if (value.trim().length === 0) throw new ObjectivesInvalid(`${field} is blank`)
  if (value.length > max) throw new ObjectivesInvalid(`${field} is longer than ${String(max)} characters`)
  return value
}

function checkPeriod(period: ObjectivePeriod): ObjectivePeriod {
  const { startsAt, endsAt } = period
  if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) || startsAt < 0 || endsAt <= startsAt) {
    throw new ObjectivesInvalid('period must be epoch milliseconds with startsAt before endsAt')
  }
  return period
}

function checkWeight(weight: number): number {
  if (!Number.isFinite(weight) || weight <= 0 || weight > MAX_WEIGHT) {
    throw new ObjectivesInvalid(`weight must be above 0 and at most ${String(MAX_WEIGHT)}`)
  }
  return weight
}

function checkValue(target: KeyResultTarget, value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_MAGNITUDE) {
    throw new ObjectivesInvalid(`value must be a finite number of at most ${String(MAX_MAGNITUDE)} in magnitude`)
  }
  if (target.kind === 'boolean' && value !== 0 && value !== 1) throw new ObjectivesInvalid('a boolean key result takes 0 or 1')
  return value
}

function checkFit(target: KeyResultTarget, binding: KeyResultBinding): void {
  if (binding.kind !== 'manual' && !BINDABLE_TARGETS[binding.kind].includes(target.kind)) {
    throw new ObjectivesInvalid(`a ${target.kind} target cannot follow a ${binding.kind} binding`)
  }
}

function issues(error: { readonly issues: readonly { readonly message: string }[] }): string {
  return error.issues.map(issue => issue.message).join('; ')
}

function parseTarget(value: KeyResultTarget): KeyResultTarget {
  const parsed = targetSchema.safeParse(value)
  if (!parsed.success) throw new ObjectivesInvalid(`target: ${issues(parsed.error)}`)
  return parsed.data
}

function parseBinding(value: KeyResultBinding): KeyResultBinding {
  const parsed = bindingSchema.safeParse(value)
  if (!parsed.success) throw new ObjectivesInvalid(`binding: ${issues(parsed.error)}`)
  return parsed.data
}

function startOf(target: KeyResultTarget): number {
  return target.kind === 'number' || target.kind === 'currency' ? target.start : 0
}

/** An agent never overwrites what a human set. A human may overwrite an agent. */
function guard(setBy: MemberRef, actor: MemberRef, field: string, target: string): void {
  if (setBy.kind === 'human' && actor.kind === 'agent') throw new ObjectivesAuthorityDenied(field, target)
}

function memberIdentity(member: MemberRef): string {
  return member.kind === 'human' ? `human:${member.principal}` : `agent:${member.resident}`
}

/** Keeps the first mention of each member and drops the owner. A circle or null owner excludes nobody. */
function contributors(members: readonly MemberRef[], owner: ObjectiveOwner | null): readonly MemberRef[] {
  const seen = new Set(owner === null || owner.kind === 'circle' ? [] : [memberIdentity(owner)])
  return members.filter((member) => {
    const key = memberIdentity(member)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function distinctProjects(projects: readonly LinkedProjectId[]): readonly LinkedProjectId[] {
  return [...new Set(projects)]
}

function byCreation<T extends { readonly createdAt: number; readonly id: string }>(a: T, b: T): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/** Order of the key results of one objective: positioned rows first by position, then the rest by creation. */
function byPosition(a: KeyResult, b: KeyResult): number {
  return (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) || byCreation(a, b)
}

/** Blank text is not stored; longer text is rejected. */
function description_(value: string | null | undefined): string | undefined {
  if (value == null || value.trim() === '') return undefined
  return text(value, 'description', MAX_DESCRIPTION_CHARS).trim()
}

/** The newest value point when it is not older than the last definition edit, otherwise the edit by `setBy`. */
function lastChange(keyResult: KeyResult): KeyResultChange {
  const point = keyResult.history.at(-1)
  if (point !== undefined && point.at >= keyResult.updatedAt) return { at: point.at, by: point.by }
  return { at: keyResult.updatedAt, by: keyResult.setBy }
}

function sameBinding(a: KeyResultBinding, b: KeyResultBinding): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

interface RefreshLane {
  /** Settles, never rejecting, when the run in progress ends. */
  readonly running: Promise<void>
  /** The coalesced follow-up that starts after `running`. */
  queued?: Promise<RefreshOutcome>
}

interface MutableNode {
  readonly objective: Objective
  readonly progress: number
  readonly keyResults: readonly KeyResultView[]
  readonly children: MutableNode[]
}

/** Stores objectives and key results, and keeps bound key results current. */
export class ObjectivesEngine implements ObjectivesService {
  private closed = false
  private ticking = false
  /** Start order of refreshes. Seeded from the clock so a restarted service orders after sequence numbers it stored earlier. */
  private refreshSeq: number
  private timer: TimerHandle | undefined
  private readonly resolvers = new Map<ResolvableBindingKind, ObjectiveBindingResolver>()
  private readonly inflight = new Set<Promise<unknown>>()
  private readonly controllers = new Set<AbortController>()
  /** One lane per key result id: the run in progress and at most one coalesced follow-up. Removed when idle. */
  private readonly lanes = new Map<KeyResultId, RefreshLane>()
  private readonly changeListeners = new Set<ObjectiveChangeListener>()

  /**
   * @param domain - open objective domain.
   * @param options - clock, ids, tunables, and failure sink.
   */
  constructor(private readonly domain: ObjectiveDomain, private readonly options: ObjectivesEngineOptions) {
    this.refreshSeq = options.clock.now().getTime()
  }

  /** Start the refresh interval. Call it once before the service is provided. A refresh never delays the clock tick. */
  arm(): void {
    this.timer = this.options.clock.setInterval(() => { void this.tick() }, this.options.refreshMinutes * MINUTE_MS)
  }

  /** @inheritDoc */
  objective(id: ObjectiveId): Objective | undefined {
    this.assertOpen()
    return this.domain.table('objectives').get(id)
  }

  /** @inheritDoc */
  objectives(spaceId?: string): readonly Objective[] {
    this.assertOpen()
    const rows = [...this.domain.table('objectives').entries()].map(([, row]) => row)
    const filtered = spaceId === undefined ? rows : rows.filter(row => row.spaceId === spaceId)
    return filtered.sort(byCreation)
  }

  /** @inheritDoc */
  async createObjective(input: NewObjective): Promise<Objective> {
    this.assertOpen()
    const title = text(input.title, 'title', MAX_TITLE_CHARS)
    const period = checkPeriod(input.period)
    if (input.confidence !== undefined && !OBJECTIVE_CONFIDENCES.includes(input.confidence)) throw new ObjectivesInvalid('unknown objective confidence')
    const id = this.mintObjective()
    const now = this.now()
    const description = description_(input.description)
    const participants = this.checkParticipants(contributors(input.participants ?? [], input.owner))
    const projects = this.checkProjects(distinctProjects(input.projects ?? []))
    const next: Objective = {
      id, parent: input.parent, title, owner: input.owner, period, state: input.state ?? 'draft', createdAt: now, updatedAt: now,
      ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
      ...(description === undefined ? {} : { description }),
      ...(participants.length === 0 ? {} : { participants }),
      ...(projects.length === 0 ? {} : { projects }),
      ...(input.confidence === undefined ? {} : { confidence: input.confidence }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
      ...(input.agentAuthored === true ? { agentAuthored: true as const } : {}),
      ...(input.forMember === undefined || input.forMember.trim() === '' ? {} : { forMember: input.forMember.trim() }),
    }
    const requested = input.keyResults ?? []
    if (requested.length > this.options.maxKeyResultsPerObjective) {
      throw new ObjectivesLimitExceeded('key results of one objective', this.options.maxKeyResultsPerObjective)
    }
    const results = requested.map((result, position): KeyResult => {
      if (input.createdBy === undefined) throw new ObjectivesInvalid('key results created with an objective need `createdBy`')
      return { ...this.newKeyResult({ ...result, objectiveId: id }, input.createdBy), position }
    })
    await this.domain.transaction((tx) => {
      const table = tx.table('objectives')
      if (table.get(id) !== undefined) throw new ObjectivesInvalid(`objective id '${id}' already exists`)
      if (table.size >= this.options.maxObjectives) throw new ObjectivesLimitExceeded('objectives', this.options.maxObjectives)
      this.checkPlacement(table, id, input.parent)
      table.put(id, next)
      for (const result of results) tx.table('key_results').put(result.id, result)
    })
    this.emitChange({ type: 'created', objective: next })
    return next
  }

  /** @inheritDoc */
  async updateObjective(id: ObjectiveId, patch: ObjectivePatch, authorize?: ObjectiveWriteCheck): Promise<Objective> {
    this.assertOpen()
    const title = patch.title === undefined ? undefined : text(patch.title, 'title', MAX_TITLE_CHARS)
    const period = patch.period === undefined ? undefined : checkPeriod(patch.period)
    if (patch.confidence != null && !OBJECTIVE_CONFIDENCES.includes(patch.confidence)) throw new ObjectivesInvalid('unknown objective confidence')
    const now = this.now()
    const { before, after } = await this.domain.transaction((tx) => {
      const table = tx.table('objectives')
      const current = table.get(id)
      if (current === undefined) throw new ObjectiveNotFound(id)
      authorize?.(current)
      const {
        confidence: previousConfidence, archived: wasArchived, description: previousDescription, trashedAt: previousTrashedAt,
        participants: previousParticipants, projects: previousProjects, ...existing
      } = current
      const owner = patch.owner === undefined ? current.owner : patch.owner
      const participants = contributors(patch.participants ?? previousParticipants ?? [], owner)
      // A lowered limit must not block unrelated edits of an objective that already exceeds it.
      if (patch.participants !== undefined) this.checkParticipants(participants)
      const projects = distinctProjects(patch.projects ?? previousProjects ?? [])
      if (patch.projects !== undefined) this.checkProjects(projects)
      const confidence = patch.confidence === undefined ? previousConfidence : patch.confidence
      const archived = patch.archived ?? wasArchived
      const trashedAt = patch.trashed === undefined ? previousTrashedAt : patch.trashed ? now : undefined
      const description = patch.description === undefined ? previousDescription : description_(patch.description)
      if (archived === true && [...table.entries()].some(([, row]) => row.parent === id && row.archived !== true)) {
        throw new ObjectivesInvalid('an objective with visible children cannot be archived')
      }
      if (patch.trashed === true && [...table.entries()].some(([, row]) => row.parent === id && row.trashedAt === undefined)) {
        throw new ObjectivesInvalid('an objective with children cannot be trashed')
      }
      if (patch.archived === false && current.parent !== undefined && table.get(current.parent)?.archived === true) {
        throw new ObjectivesInvalid('restore the parent objective first')
      }
      const parent = patch.parent === undefined ? current.parent : patch.parent ?? undefined
      if (patch.parent !== undefined) this.checkPlacement(table, id, parent)
      const next: Objective = {
        ...existing, parent, title: title ?? current.title, owner,
        ...(description === undefined ? {} : { description }),
        ...(participants.length === 0 ? {} : { participants }),
        ...(projects.length === 0 ? {} : { projects }),
        period: period ?? current.period, state: patch.state ?? current.state, updatedAt: now,
        ...(confidence == null ? {} : { confidence }),
        ...(archived === true ? { archived: true as const } : {}),
        ...(trashedAt === undefined ? {} : { trashedAt }),
      }
      table.put(id, next)
      return { before: current, after: next }
    })
    this.emitChange({ type: 'updated', before, after })
    return after
  }

  /** @inheritDoc */
  async linkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective> {
    return await this.rewriteProjects(id, authorize, previous => this.checkProjects(distinctProjects([...previous, projectId])))
  }

  /** @inheritDoc */
  async unlinkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective> {
    return await this.rewriteProjects(id, authorize, previous => previous.filter(entry => entry !== projectId))
  }

  /** Store a new linked-project list; an unchanged list writes nothing and emits no change. */
  private async rewriteProjects(
    id: ObjectiveId,
    authorize: ObjectiveWriteCheck | undefined,
    next: (previous: readonly LinkedProjectId[]) => readonly LinkedProjectId[],
  ): Promise<Objective> {
    this.assertOpen()
    const now = this.now()
    const { before, after, changed } = await this.domain.transaction((tx) => {
      const table = tx.table('objectives')
      const current = table.get(id)
      if (current === undefined) throw new ObjectiveNotFound(id)
      authorize?.(current)
      const previousProjects = current.projects ?? []
      const projects = next(previousProjects)
      const same = projects.length === previousProjects.length
        && projects.every((entry, idx) => entry === previousProjects[idx])
      if (same) return { before: current, after: current, changed: false }
      const { projects: _previous, ...rest } = current
      const updated: Objective = { ...rest, ...(projects.length === 0 ? {} : { projects: [...projects] }), updatedAt: now }
      table.put(id, updated)
      return { before: current, after: updated, changed: true }
    })
    if (changed) this.emitChange({ type: 'updated', before, after })
    return after
  }

  /** @inheritDoc */
  async removeObjective(id: ObjectiveId, authorize?: ObjectiveWriteCheck): Promise<void> {
    this.assertOpen()
    const removed = await this.domain.transaction((tx) => {
      const table = tx.table('objectives')
      const current = table.get(id)
      if (current === undefined) throw new ObjectiveNotFound(id)
      authorize?.(current)
      for (const [, other] of table.entries()) {
        if (other.parent === id) throw new ObjectivesInvalid(`objective '${id}' still has child objectives`)
      }
      for (const [, keyResult] of tx.table('key_results').entries()) {
        if (keyResult.objectiveId === id) throw new ObjectivesInvalid(`objective '${id}' still has key results`)
      }
      const checkIns = tx.table('check_ins')
      for (const [checkInId, row] of [...checkIns.entries()]) if (row.objectiveId === id) checkIns.delete(checkInId)
      table.delete(id)
      return current
    })
    this.emitChange({ type: 'removed', objective: removed })
  }

  /** @inheritDoc */
  checkIn(id: CheckInId): ObjectiveCheckIn | undefined {
    this.assertOpen()
    return this.domain.table('check_ins').get(id)
  }

  /** @inheritDoc */
  checkIns(objectiveId: ObjectiveId): readonly ObjectiveCheckIn[] {
    this.assertOpen()
    if (this.domain.table('objectives').get(objectiveId) === undefined) throw new ObjectiveNotFound(objectiveId)
    return [...this.domain.table('check_ins').entries()]
      .map(([, row]) => row)
      .filter(row => row.objectiveId === objectiveId)
      .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))
  }

  /** @inheritDoc */
  async postCheckIn(input: NewObjectiveCheckIn, author: MemberRef, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn> {
    this.assertOpen()
    const message = text(input.text, 'check-in text', MAX_CHECK_IN_NOTE_CHARS).trim()
    if (!OBJECTIVE_CONFIDENCES.includes(input.confidence)) throw new ObjectivesInvalid('unknown objective confidence')
    const id = CheckInId(this.mint())
    const now = this.now()
    const next: ObjectiveCheckIn = {
      id, objectiveId: input.objectiveId, author, text: message, confidence: input.confidence, at: now,
      ...(input.agentAuthored === true ? { agentAuthored: true } : {}),
      ...(input.forMember === undefined || input.forMember.trim() === '' ? {} : { forMember: input.forMember.trim() }),
      ...(input.draft === true ? { draft: true as const } : {}),
    }
    await this.domain.transaction((tx) => {
      const objectives = tx.table('objectives')
      const objective = objectives.get(input.objectiveId)
      if (objective === undefined) throw new ObjectiveNotFound(input.objectiveId)
      authorize?.(objective)
      const table = tx.table('check_ins')
      if (table.get(id) !== undefined) throw new ObjectivesInvalid(`check-in id '${id}' already exists`)
      let held = 0
      for (const [, row] of table.entries()) if (row.objectiveId === input.objectiveId) held++
      if (held >= this.options.maxCheckInsPerObjective) {
        throw new ObjectivesLimitExceeded('check-ins of one objective', this.options.maxCheckInsPerObjective)
      }
      table.put(id, next)
      if (next.draft !== true) objectives.put(objective.id, { ...objective, confidence: next.confidence, updatedAt: now })
    })
    return next
  }

  /** @inheritDoc */
  async publishCheckIn(id: CheckInId, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn> {
    this.assertOpen()
    const now = this.now()
    return await this.domain.transaction((tx) => {
      const table = tx.table('check_ins')
      const current = table.get(id)
      if (current === undefined) throw new CheckInNotFound(id)
      const objectives = tx.table('objectives')
      const objective = objectives.get(current.objectiveId)
      if (objective === undefined) throw new ObjectiveNotFound(current.objectiveId)
      authorize?.(objective)
      if (current.draft !== true) throw new ObjectivesInvalid(`check-in '${id}' is already published`)
      const { draft: _draft, ...published } = current
      table.put(id, published)
      objectives.put(objective.id, { ...objective, confidence: current.confidence, updatedAt: now })
      return published
    })
  }

  /** @inheritDoc */
  async removeCheckIn(id: CheckInId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void> {
    this.assertOpen()
    await this.domain.transaction((tx) => {
      const table = tx.table('check_ins')
      const current = table.get(id)
      if (current === undefined) throw new CheckInNotFound(id)
      const objective = tx.table('objectives').get(current.objectiveId)
      if (objective === undefined) throw new ObjectiveNotFound(current.objectiveId)
      authorize?.(objective)
      guard(current.author, actor, 'check-in', id)
      table.delete(id)
    })
  }

  /** @inheritDoc */
  keyResult(id: KeyResultId): KeyResultView | undefined {
    this.assertOpen()
    const found = this.domain.table('key_results').get(id)
    return found === undefined ? undefined : this.view(found)
  }

  /** @inheritDoc */
  keyResults(objectiveId: ObjectiveId): readonly KeyResultView[] {
    this.assertOpen()
    if (this.domain.table('objectives').get(objectiveId) === undefined) throw new ObjectiveNotFound(objectiveId)
    return this.rowsOf(objectiveId)
  }

  /** @inheritDoc */
  async createKeyResult(input: NewKeyResult, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<KeyResultView> {
    this.assertOpen()
    const next = this.newKeyResult(input, actor)
    const { id } = next
    await this.domain.transaction((tx) => {
      const objective = tx.table('objectives').get(input.objectiveId)
      if (objective === undefined) throw new ObjectiveNotFound(input.objectiveId)
      authorize?.(objective)
      const table = tx.table('key_results')
      if (table.get(id) !== undefined) throw new ObjectivesInvalid(`key result id '${id}' already exists`)
      let held = 0
      for (const [, row] of table.entries()) if (row.objectiveId === input.objectiveId) held++
      if (held >= this.options.maxKeyResultsPerObjective) {
        throw new ObjectivesLimitExceeded('key results of one objective', this.options.maxKeyResultsPerObjective)
      }
      table.put(id, next)
    })
    return this.view(next)
  }

  /** @inheritDoc */
  async updateKeyResult(id: KeyResultId, patch: KeyResultPatch, actor: MemberRef): Promise<KeyResultView> {
    this.assertOpen()
    const title = patch.title === undefined ? undefined : text(patch.title, 'title', MAX_TITLE_CHARS)
    const target = patch.target === undefined ? undefined : parseTarget(patch.target)
    const binding = patch.binding === undefined ? undefined : parseBinding(patch.binding)
    const weight = patch.weight === undefined ? undefined : checkWeight(patch.weight)
    const definition = target !== undefined || binding !== undefined || weight !== undefined
    const now = this.now()
    const stored = await this.domain.transaction((tx) => {
      const table = tx.table('key_results')
      const current = table.get(id)
      if (current === undefined) throw new KeyResultNotFound(id)
      if (definition) guard(current.setBy, actor, 'target, weight, or binding', id)
      if (target !== undefined && target.kind !== current.target.kind) throw new ObjectivesInvalid('the target kind cannot change')
      const nextTarget = target ?? current.target
      const nextBinding = binding ?? current.binding
      checkFit(nextTarget, nextBinding)
      const rebound = !sameBinding(nextBinding, current.binding)
      const sampling = rebound ? { lastSampledAt: undefined, lastRefreshStartedAt: undefined, lastRefreshSeq: undefined } : {}
      const next: KeyResult = {
        ...current,
        ...sampling,
        title: title ?? current.title,
        target: nextTarget,
        weight: weight ?? current.weight,
        binding: nextBinding,
        state: rebound ? (nextBinding.kind === 'manual' ? 'ok' : 'no-data') : current.state,
        setBy: definition ? actor : current.setBy,
        updatedAt: now,
      }
      table.put(id, next)
      return next
    })
    return this.view(stored)
  }

  /** @inheritDoc */
  async recordValue(id: KeyResultId, value: number, actor: MemberRef, options?: CheckInOptions): Promise<KeyResultView> {
    this.assertOpen()
    const message = options?.note === undefined ? undefined : text(options.note, 'check-in note', MAX_CHECK_IN_NOTE_CHARS).trim()
    const now = this.now()
    const stored = await this.domain.transaction((tx) => {
      const table = tx.table('key_results')
      const current = this.writableKeyResult(tx, id, options?.authorize)
      if (current.binding.kind !== 'manual') throw new KeyResultBound(id)
      checkValue(current.target, value)
      if (current.current === value && message === undefined) return current
      const next: KeyResult = {
        ...current,
        current: value,
        history: appendHistory(current.history, { at: now, value, state: 'ok', by: actor,
          ...(options?.agentAuthored === true ? { agentAuthored: true } : {}),
          ...(options?.forMember === undefined || options.forMember.trim() === '' ? {} : { forMember: options.forMember.trim() }),
          ...(message === undefined ? {} : { note: message }) }, this.options.maxHistory),
        updatedAt: now,
      }
      table.put(id, next)
      const objectives = tx.table('objectives')
      const objective = objectives.get(current.objectiveId)
      if (objective !== undefined) objectives.put(objective.id, { ...objective, updatedAt: now })
      return next
    })
    return this.view(stored)
  }

  /** @inheritDoc */
  async moveKeyResult(id: KeyResultId, direction: 'up' | 'down', authorize?: ObjectiveWriteCheck): Promise<readonly KeyResultView[]> {
    this.assertOpen()
    const stored = await this.domain.transaction((tx) => {
      const table = tx.table('key_results')
      const moved = this.writableKeyResult(tx, id, authorize)
      const siblings = [...table.entries()].map(([, row]) => row).filter(row => row.objectiveId === moved.objectiveId).sort(byPosition)
      const from = siblings.findIndex(row => row.id === id)
      const to = direction === 'up' ? from - 1 : from + 1
      if (to < 0 || to >= siblings.length) return siblings
      const before = new Map(siblings.map(row => [row.id, row.position]))
      siblings.splice(to, 0, ...siblings.splice(from, 1))
      const placed = siblings.map((row, position) => ({ ...row, position }))
      for (const row of placed) if (before.get(row.id) !== row.position) table.put(row.id, row)
      return placed
    })
    return stored.map(row => this.view(row))
  }

  /** @inheritDoc */
  async removeKeyResult(id: KeyResultId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void> {
    this.assertOpen()
    await this.domain.transaction((tx) => {
      const table = tx.table('key_results')
      const current = this.writableKeyResult(tx, id, authorize)
      guard(current.setBy, actor, 'key result', id)
      table.delete(id)
    })
  }

  /** Read a key result inside a transaction after `authorize` accepts its objective. */
  private writableKeyResult(
    tx: DomainTransaction<typeof objectiveDomainSpec>, id: KeyResultId, authorize: ObjectiveWriteCheck | undefined,
  ): KeyResult {
    const current = tx.table('key_results').get(id)
    if (current === undefined) throw new KeyResultNotFound(id)
    const objective = tx.table('objectives').get(current.objectiveId)
    if (objective === undefined) throw new ObjectiveNotFound(current.objectiveId)
    authorize?.(objective)
    return current
  }

  /** @inheritDoc */
  progress(id: ObjectiveId): number {
    this.assertOpen()
    if (this.domain.table('objectives').get(id) === undefined) throw new ObjectiveNotFound(id)
    return weightedProgress(this.rowsOf(id))
  }

  /** @inheritDoc */
  tree(spaceId?: string): readonly ObjectiveNode[] {
    this.assertOpen()
    const objectives = this.objectives(spaceId)
    const known = new Set(objectives.map(objective => objective.id))
    const childrenOf = new Map<ObjectiveId, Objective[]>()
    const roots: Objective[] = []
    for (const objective of objectives) {
      if (objective.parent === undefined || !known.has(objective.parent)) {
        roots.push(objective)
        continue
      }
      childrenOf.set(objective.parent, [...childrenOf.get(objective.parent) ?? [], objective])
    }
    const keyResults = new Map<ObjectiveId, KeyResultView[]>()
    for (const row of [...this.domain.table('key_results').entries()].map(([, value]) => value).sort(byPosition)) {
      keyResults.set(row.objectiveId, [...keyResults.get(row.objectiveId) ?? [], this.view(row)])
    }
    const result: MutableNode[] = []
    const queue = roots.map(objective => ({ objective, into: result }))
    for (const { objective, into } of queue) {
      if (objective.archived === true || objective.trashedAt !== undefined) continue
      const own = keyResults.get(objective.id) ?? []
      const node: MutableNode = { objective, progress: weightedProgress(own), keyResults: own, children: [] }
      into.push(node)
      for (const child of childrenOf.get(objective.id) ?? []) queue.push({ objective: child, into: node.children })
    }
    return result
  }

  /** @inheritDoc */
  registerResolver(kind: ResolvableBindingKind, resolver: ObjectiveBindingResolver): () => void {
    if (this.resolvers.has(kind)) throw new ObjectivesInvalid(`a resolver for '${kind}' bindings is already registered`)
    this.resolvers.set(kind, resolver)
    return () => {
      if (this.resolvers.get(kind) === resolver) this.resolvers.delete(kind)
    }
  }

  /** @inheritDoc */
  refresh(id: KeyResultId): Promise<RefreshOutcome> {
    this.assertOpen()
    const found = this.domain.table('key_results').get(id)
    if (found === undefined) return Promise.reject(new KeyResultNotFound(id))
    return this.refreshOne(found)
  }

  /** @inheritDoc */
  refreshAll(): Promise<readonly RefreshOutcome[]> {
    this.assertOpen()
    return this.refreshMany(binding => binding.kind !== 'manual')
  }

  /** @inheritDoc */
  notifyChanged(change: BindingChange): Promise<readonly RefreshOutcome[]> {
    this.assertOpen()
    return this.refreshMany(binding => change.kind === 'source'
      ? binding.kind === 'record-aggregate' && binding.source === change.source
      : binding.kind === 'task-rate' && binding.scope.kind === change.scope.kind && binding.scope.id === change.scope.id)
  }

  /** @inheritDoc */
  onChange(listener: ObjectiveChangeListener): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  /**
   * Recompute bound `task-rate` key results, optionally limited to objectives in `spaceId`.
   * Reuses the per-key-result coalescing lanes so rapid task updates never race.
   * @param spaceId - optional Space id filter.
   * @returns one outcome per matching `task-rate` key result.
   * @throws ObjectivesClosed.
   */
  refreshTaskRates(spaceId?: string): Promise<readonly RefreshOutcome[]> {
    this.assertOpen()
    return this.refreshMany((binding, row) => {
      if (binding.kind !== 'task-rate') return false
      if (spaceId === undefined) return true
      const objective = this.domain.table('objectives').get(row.objectiveId)
      return objective !== undefined && objective.spaceId === spaceId
    })
  }

  /** Stop the refresh interval, abort resolver reads, and wait for the refreshes in progress. */
  async close(): Promise<void> {
    this.closed = true
    this.changeListeners.clear()
    if (this.timer !== undefined) this.options.clock.clearInterval(this.timer)
    this.timer = undefined
    for (const controller of this.controllers) controller.abort()
    await Promise.allSettled([...this.inflight])
  }

  private emitChange(change: ObjectiveChange): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(change)
      } catch (error: unknown) {
        this.options.report(error)
      }
    }
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private assertOpen(): void {
    if (this.closed) throw new ObjectivesClosed()
  }

  private mint(): string {
    const raw = this.options.ids()
    if (raw.trim().length === 0) throw new ObjectivesInvalid('the id source returned blank text')
    return raw
  }

  private mintObjective(): ObjectiveId {
    return ObjectiveId(this.mint())
  }

  /** Validate the fields of a new key result and build its row; nothing is stored. */
  private newKeyResult(input: NewKeyResult, actor: MemberRef): KeyResult {
    const title = text(input.title, 'title', MAX_TITLE_CHARS)
    const target = parseTarget(input.target)
    const binding = parseBinding(input.binding ?? { kind: 'manual' })
    const weight = checkWeight(input.weight ?? 1)
    checkFit(target, binding)
    const bound = binding.kind !== 'manual'
    if (bound && input.current !== undefined) throw new ObjectivesInvalid('a bound key result takes no initial value')
    const initial = startOf(target)
    const current = checkValue(target, input.current ?? initial)
    const id = KeyResultId(this.mint())
    const now = this.now()
    const history = !bound && input.current !== undefined && current !== initial
      ? [{
        at: now,
        value: current,
        state: 'ok' as const,
        by: actor,
        ...(input.agentAuthored === true ? { agentAuthored: true as const } : {}),
        ...(input.forMember === undefined || input.forMember.trim() === '' ? {} : { forMember: input.forMember.trim() }),
      }]
      : []
    return {
      id, objectiveId: input.objectiveId, title, target, weight, binding, current, state: bound ? 'no-data' : 'ok',
      setBy: actor, history, createdAt: now, updatedAt: now,
    }
  }

  private checkParticipants(participants: readonly MemberRef[]): readonly MemberRef[] {
    if (participants.length > this.options.maxParticipantsPerObjective) {
      throw new ObjectivesLimitExceeded('participants of one objective', this.options.maxParticipantsPerObjective)
    }
    return participants
  }

  private checkProjects(projects: readonly LinkedProjectId[]): readonly LinkedProjectId[] {
    if (projects.length > this.options.maxProjectsPerObjective) {
      throw new ObjectivesLimitExceeded('linked projects of one objective', this.options.maxProjectsPerObjective)
    }
    return projects
  }

  private view(keyResult: KeyResult): KeyResultView {
    return { ...keyResult, progress: keyResultProgress(keyResult), lastChange: lastChange(keyResult) }
  }

  private rowsOf(objectiveId: ObjectiveId): KeyResultView[] {
    return [...this.domain.table('key_results').entries()]
      .map(([, row]) => row)
      .filter(row => row.objectiveId === objectiveId)
      .sort(byPosition)
      .map(row => this.view(row))
  }

  /**
   * Check that `id` may sit under `parent`: the chain above must exist and not contain `id`,
   * and the chain, `id`, and the subtree below `id` must fit the depth limit.
   */
  private checkPlacement(
    table: { get(id: ObjectiveId): Objective | undefined; entries(): IterableIterator<[ObjectiveId, Objective]> },
    id: ObjectiveId,
    parent: ObjectiveId | undefined,
  ): void {
    const seen = new Set<ObjectiveId>()
    let above = 0
    for (let cursor = parent; cursor !== undefined;) {
      if (cursor === id || seen.has(cursor)) throw new ObjectiveCycle(id, cursor)
      const node = table.get(cursor)
      if (node === undefined) throw new ObjectiveNotFound(cursor)
      seen.add(cursor)
      above++
      cursor = node.parent
    }
    const children = new Map<ObjectiveId, ObjectiveId[]>()
    for (const [, node] of table.entries()) {
      if (node.parent !== undefined) children.set(node.parent, [...children.get(node.parent) ?? [], node.id])
    }
    let below = 0
    for (let level = [id];;) {
      const next = level.flatMap(member => children.get(member) ?? [])
      if (next.length === 0 || below >= this.options.maxDepth) break
      below++
      level = next
    }
    if (above + 1 + below > this.options.maxDepth) throw new ObjectiveDepthExceeded(id, this.options.maxDepth)
  }

  private async refreshMany(select: (binding: KeyResultBinding, row: KeyResult) => boolean): Promise<readonly RefreshOutcome[]> {
    const rows = [...this.domain.table('key_results').entries()]
      .map(([, row]) => row)
      .filter(row => select(row.binding, row))
      .sort(byCreation)
    const outcomes = new Array<RefreshOutcome>(rows.length)
    const pending = rows.entries()
    const worker = async (): Promise<void> => {
      for (const [index, row] of pending) outcomes[index] = await this.refreshOne(row)
    }
    await Promise.all(Array.from({ length: Math.min(this.options.refreshConcurrency, rows.length) }, worker))
    return outcomes
  }

  private refreshOne(row: KeyResult): Promise<RefreshOutcome> {
    const lane = this.lanes.get(row.id)
    if (lane === undefined) return this.startRun(row)
    lane.queued ??= lane.running.then(() => this.runQueued(row.id))
    this.track(lane.queued)
    return lane.queued
  }

  private startRun(row: KeyResult): Promise<RefreshOutcome> {
    const work = this.refreshRow(row)
    const lane: RefreshLane = { running: work.then(() => undefined, () => undefined) }
    this.lanes.set(row.id, lane)
    const release = (): void => { if (this.lanes.get(row.id) === lane && lane.queued === undefined) this.lanes.delete(row.id) }
    void lane.running.then(release)
    this.track(work)
    return work
  }

  /** Runs the coalesced follow-up on the key result as stored when the previous run ended. */
  private runQueued(id: KeyResultId): Promise<RefreshOutcome> {
    this.assertOpen()
    const live = this.domain.table('key_results').get(id)
    this.lanes.delete(id)
    if (live === undefined) return Promise.resolve({ id, status: 'superseded' })
    return this.startRun(live)
  }

  private track(work: Promise<unknown>): void {
    this.inflight.add(work)
    const done = (): void => { this.inflight.delete(work) }
    work.then(done, done)
  }

  private async refreshRow(row: KeyResult): Promise<RefreshOutcome> {
    this.assertOpen()
    const { binding } = row
    if (binding.kind === 'manual') return { id: row.id, status: 'unchanged' }
    try {
      const startedAt = this.now()
      const startedSeq = ++this.refreshSeq
      const reading = await this.resolve(row, binding)
      this.assertOpen()
      const now = this.now()
      const status = await this.domain.transaction((tx): RefreshOutcome['status'] => {
        const table = tx.table('key_results')
        const live = table.get(row.id)
        if (live === undefined || live.binding !== binding) return 'superseded'
        const applied = applyReading(live, reading, { now, startedAt, startedSeq, maxHistory: this.options.maxHistory })
        if (applied === undefined) return 'superseded'
        table.put(row.id, applied.next)
        return applied.changed ? 'changed' : 'unchanged'
      })
      return { id: row.id, status }
    } catch (error) {
      if (!(error instanceof ObjectivesError) || error instanceof ObjectivesClosed) throw error
      return { id: row.id, status: 'failed', error }
    }
  }

  private async resolve(row: KeyResult, binding: ResolvableBinding): Promise<BindingReading> {
    const resolver = this.resolvers.get(binding.kind)
    if (resolver === undefined) throw new ObjectivesNoResolver(binding.kind)
    const controller = new AbortController()
    this.controllers.add(controller)
    let fail!: (error: Error) => void
    const timeout = new Promise<never>((_, reject) => { fail = reject })
    const timer = this.options.clock.setTimeout(() => {
      controller.abort()
      fail(new Error(`the resolver did not answer within ${String(this.options.resolveTimeoutSeconds)} seconds`))
    }, this.options.resolveTimeoutSeconds * SECOND_MS)
    try {
      return await Promise.race([resolver.resolve(binding, { signal: controller.signal }), timeout])
    } catch (error) {
      throw new BindingResolveFailed(row.id, error)
    } finally {
      this.options.clock.clearTimeout(timer)
      this.controllers.delete(controller)
    }
  }

  /**
   * Run one scheduled pass: refresh every bound key result and report failures to the failure sink.
   * Does nothing after close or while the previous pass is still running. The interval calls it.
   * @returns after the pass ends.
   */
  async tick(): Promise<void> {
    if (this.closed || this.ticking) return
    this.ticking = true
    try {
      for (const outcome of await this.refreshAll()) {
        if (outcome.error !== undefined) this.options.report(outcome.error)
      }
    } catch (error) {
      if (!(error instanceof ObjectivesClosed)) this.options.report(error)
    } finally {
      this.ticking = false
    }
  }
}
