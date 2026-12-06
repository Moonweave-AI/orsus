/**
 * The workspace domain engine: registries, authority, approval replay, activity, undo, and the change stream.
 * @module @moonweaveai/dsh-experimental-workspace-domain/service
 */

import { randomUUID } from 'node:crypto'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { HumanInboxService, InboxChange, InboxItemId, InboxToolCall, MemberRef } from '@moonweaveai/dsh-experimental-human-inbox/types'
import { ResidentId, type ActionClass, type AutonomyLevel, type ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { NativeCommandError, SpaceStateError, type default as SpaceRegistry, type UndoHandler } from '@moonweaveai/dsh-space'
import type { TeamActivity } from '@moonweaveai/dsh-space/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type {
  ActionDefinition, ActionPlan, ActOptions, ApplyOutcome, SettledApproval, WorkspaceApprovalRequirement, WorkspaceDomainService,
} from './definition.ts'
import { WorkspaceActionForbidden, WorkspaceActionInvalid, WorkspaceActivityLost, WorkspaceKindUnknown } from './errors.ts'
import { jsonInput, storedInverseSchema, type PendingAction, type StoredInverse, type Touched, type workspaceDomainSpec } from './schema.ts'
import {
  ActivityId, ApprovalItemId, EntityId,
  type ActFailure, type ActivityEntry, type ActivityFilter, type ActivityPage, type ActResult, type AuthKind,
  type EntityFilter, type EntityPage,
  type EntityPatch, type I18nText, type KindAdapter, type WorkspaceActor, type WorkspaceChange, type WorkspaceEntity,
} from './types.ts'

/** Autonomy level at which an agent counts as Full: sensitive actions run without asking. Below it the agent is Ask. */
export const FULL_AUTONOMY_LEVEL: AutonomyLevel = 3

/** Inbox section and trigger prefix that mark an approval the domain replays. */
export const WORKSPACE_ACTION_SECTION = 'workspace-action'
const TRIGGER_PREFIX = 'workspace-action:'

/** Name of the one undo operation the domain registers with the Space ledger. */
export const WORKSPACE_INVERSE_OPERATION = 'workspace.inverse'

/** Tunables of the engine, validated by the plugin `Config`. */
export interface WorkspaceDomainLimits {
  /** Minutes an unanswered approval stays open before the inbox expires it. */
  readonly approvalTtlMinutes: number
  /** Most activity rows one `activity` call returns. */
  readonly activityPageSize: number
  /** Most ledger rows one `activity` call reads while it looks for matching rows. */
  readonly activityScanLimit: number
}

/** Services the engine reads. The plugin wires them from the Context. */
export interface WorkspaceDomainPorts {
  readonly space: Pick<SpaceRegistry, 'recordActivity' | 'undoActivity' | 'teamActivity' | 'listMembers'>
  readonly inbox: Pick<HumanInboxService, 'post'> & Partial<Pick<HumanInboxService, 'get'>>
  readonly domain: Domain<typeof workspaceDomainSpec>
  /** Reads a resident, or undefined for an unknown id. */
  readonly resident: (id: ResidentId) => Pick<ResidentView, 'state' | 'charter'> | undefined
  /** Whether a persistent autonomy cap holds the resident at level 1. */
  readonly capped: (id: ResidentId) => boolean
  /** Optional check for whether the originating agent Session is explicitly in Full (`danger-full-access`) mode. */
  readonly isSessionFull?: ((sessionId: string) => boolean) | undefined
  /** Delivers one batch of patches to every observer. */
  readonly publish: (change: WorkspaceChange) => void
  /** Observes the batches `publish` delivers; returns the function that stops it. */
  readonly subscribe: (listener: (change: WorkspaceChange) => void) => () => void
  readonly now: () => number
  readonly logger: { error(message: string, error?: unknown): void }
  readonly limits: WorkspaceDomainLimits
  /** Optional callback to wake an idle originating agent session after an approved action has been applied. */
  readonly wakeApproved?: (info: {
    readonly itemId: string
    readonly action: string
    readonly actor: WorkspaceActor
    readonly sessionId?: string
  }) => Promise<void>
}

interface Registered {
  readonly definition: ActionDefinition<unknown>
}

interface ExecuteOptions {
  readonly force: boolean
  /** Human who approved this run; the replay of an approval sets it. */
  readonly approvedBy?: string
  readonly itemId?: string
  /** Originating agent Session id when invoked from an agent tool call. */
  readonly sessionId?: string
  /** False while an undo runs an inverse: the Space ledger writes the undo row itself. */
  readonly record: boolean
}

const reason = (key: string, params?: Readonly<Record<string, string | number | boolean>>): I18nText =>
  params === undefined ? { key } : { key, params }

const failure = (status: 'refused' | 'invalid' | 'forbidden', text: I18nText): ActFailure => ({ ok: false, status, reason: text })

const AUTHORITY_ORDER: readonly AuthKind[] = ['routine', 'sensitive', 'never']

/** The stricter of an action's registered class and the class one plan asks for. */
function raised(registered: AuthKind, requested: AuthKind | undefined): AuthKind {
  return requested !== undefined && AUTHORITY_ORDER.indexOf(requested) > AUTHORITY_ORDER.indexOf(registered) ? requested : registered
}

const refPatch = (patch: EntityPatch): EntityPatch => ({ kind: patch.kind, id: patch.id, rev: patch.rev, op: patch.op })

/** The workspace domain engine behind `ctx.workspaceDomain`. */
export class WorkspaceDomain implements WorkspaceDomainService {
  private readonly kinds = new Map<string, KindAdapter>()
  private readonly actions = new Map<string, Registered>()
  private readonly sequences = new Map<string, number>()
  private readonly replays = new Set<Promise<void>>()
  private readonly settlements = new Map<string, Promise<ActResult | undefined>>()
  private readonly settledObservers = new Set<(settled: SettledApproval) => Promise<void>>()
  private readonly epoch = randomUUID()

  /** @param ports - services and limits the engine reads. */
  constructor(private readonly ports: WorkspaceDomainPorts) {}

  /** @inheritDoc */
  registerKind(kind: string, adapter: KindAdapter): () => void {
    if (this.kinds.has(kind)) throw new Error(`workspace kind '${kind}' is already registered`)
    this.kinds.set(kind, adapter)
    return () => {
      if (this.kinds.get(kind) === adapter) this.kinds.delete(kind)
    }
  }

  /** @inheritDoc */
  registerAction<I, R>(name: string, definition: ActionDefinition<I, R>): () => void {
    if (this.actions.has(name)) throw new Error(`workspace action '${name}' is already registered`)
    const entry: Registered = { definition: definition as ActionDefinition<unknown> }
    this.actions.set(name, entry)
    return () => {
      if (this.actions.get(name) === entry) this.actions.delete(name)
    }
  }

  /** @inheritDoc */
  act(name: string, input: unknown, actor: WorkspaceActor, options: ActOptions = {}): Promise<ActResult> {
    return this.execute(name, input, actor, {
      force: options.force === true,
      record: true,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
    })
  }

  /** @inheritDoc */
  async inspectApproval(
    name: string,
    input: unknown,
    actor: WorkspaceActor,
    options: ActOptions = {},
  ): Promise<WorkspaceApprovalRequirement | undefined> {
    if (actor.kind !== 'agent' || options.approvedBy !== undefined) return undefined
    const entry = this.actions.get(name)
    if (entry === undefined) return undefined
    const { definition } = entry
    const parsed = definition.input.safeParse(input)
    if (!parsed.success) return undefined
    let plan: ActionPlan
    try {
      plan = await definition.plan(parsed.data, actor)
    } catch (error: unknown) {
      if (error instanceof WorkspaceActionInvalid || error instanceof WorkspaceActionForbidden) return undefined
      throw error
    }
    if (this.barred(actor, plan.silent === true) !== undefined) return undefined
    if (plan.forbid !== undefined) return undefined
    const authority = raised(definition.authority, plan.authority)
    if (authority === 'never') return undefined
    const bindings = plan.bindings ?? []
    if (bindings.length > 0 && options.force !== true) return undefined
    const kind: AuthKind = bindings.length > 0 || plan.sensitive === true ? 'sensitive' : authority
    if (kind !== 'sensitive') return undefined
    const covered = await definition.preapproval?.(parsed.data, actor)
    if (covered !== undefined) return undefined
    const execOptions: ExecuteOptions = {
      force: options.force === true,
      record: true,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    }
    if (this.isFull(actor, definition, execOptions)) return undefined
    return {
      target: plan.target,
      ask: plan.ask ?? plan.text,
      ...(plan.consequence === undefined ? {} : { consequence: plan.consequence }),
      ...(plan.capability === undefined ? {} : { capability: plan.capability }),
    }
  }

  /** @inheritDoc */
  query(kind: string, filter: EntityFilter, actor: WorkspaceActor): EntityPage {
    return this.adapter(kind).list(filter, actor)
  }

  /** @inheritDoc */
  get(kind: string, id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
    return this.adapter(kind).get(id, actor)
  }

  /** @inheritDoc */
  announce(spaceId: string, patches: readonly EntityPatch[]): void {
    this.publish(spaceId, undefined, patches.map(refPatch))
  }

  /** @inheritDoc */
  onSettled(listener: (settled: SettledApproval) => Promise<void>): () => void {
    this.settledObservers.add(listener)
    return () => { this.settledObservers.delete(listener) }
  }

  /** @inheritDoc */
  watch(listener: (change: WorkspaceChange) => void): () => void {
    return this.ports.subscribe(listener)
  }

  /** @inheritDoc */
  async flush(): Promise<void> {
    while (this.replays.size > 0) await Promise.allSettled([...this.replays])
  }

  /** @inheritDoc */
  listKinds(): readonly string[] {
    return [...this.kinds.keys()].sort()
  }

  /** @inheritDoc */
  listActions(): readonly string[] {
    return [...this.actions.keys()].sort()
  }

  /**
   * Handler of the one undo operation this domain stores in activity rows. The plugin registers it with the Space ledger.
   * @returns the handler.
   */
  undoHandler(): UndoHandler {
    return {
      check: (command) => { this.verifyTouched(command.input, command.spaceId, command.actorId) },
      run: async (command) => {
        const stored = this.verifyTouched(command.input, command.spaceId, command.actorId)
        const actor: WorkspaceActor = { kind: 'human', id: command.actorId, spaceId: command.spaceId }
        const result = await this.execute(stored.action, stored.input, actor, { force: false, record: false })
        if (!result.ok) throw new SpaceStateError('page/forbidden', `${result.status}: ${result.reason.key}`)
      },
    }
  }

  /** @inheritDoc */
  async undo(activityId: string, actor: WorkspaceActor, requestId: string = randomUUID()): Promise<ActResult<null>> {
    try {
      const done = await this.ports.space.undoActivity({
        spaceId: actor.spaceId, actorId: actor.id, activityId, requestId, source: actor.kind === 'agent' ? 'agent' : 'ui',
      })
      return { ok: true, value: null, id: ActivityId(done.undoActivityId), patches: [] }
    } catch (caught) {
      // The domain refuses an inverse before it changes anything, and the ledger reports that refusal as an unknown outcome.
      const error = caught instanceof NativeCommandError ? caught.cause : caught
      if (!(error instanceof SpaceStateError)) throw caught
      switch (error.code) {
        case 'activity/changed-since': return failure('refused', reason('undo.changed-since'))
        case 'activity/not-undoable': return failure('invalid', reason('undo.not-undoable'))
        case 'page/not-found': return failure('invalid', reason('undo.not-found'))
        case 'space/not-member':
        case 'not-member':
        case 'forbidden': return failure('forbidden', reason('undo.forbidden'))
        default: return failure('refused', reason('undo.blocked', { detail: error.message }))
      }
    }
  }

  /** @inheritDoc */
  activity(filter: ActivityFilter, actor: WorkspaceActor): ActivityPage {
    const { activityPageSize, activityScanLimit } = this.ports.limits
    const limit = Math.min(Math.max(filter.limit ?? activityPageSize, 1), activityPageSize)
    let viewerActorId = actor.id
    if (actor.kind === 'agent'
      && !this.ports.space.listMembers(actor.spaceId).some(member => member.principalId === actor.id && member.status === 'active')) {
      const resident = this.ports.resident(ResidentId(actor.id))
      if (resident !== undefined && resident.state === 'active'
        && (resident.charter.personaPage.spaceId === actor.spaceId || this.approvers(actor.spaceId).length > 0)) {
        viewerActorId = this.approvers(actor.spaceId)[0] ?? 'owner'
      }
    }
    const items: ActivityEntry[] = []
    let cursor = filter.cursor ?? null
    let scanned = 0
    for (;;) {
      const page = this.ports.space.teamActivity({ spaceId: actor.spaceId, actorId: viewerActorId, limit: activityPageSize, cursor })
      for (const row of page.items) {
        scanned += 1
        if (row.entity !== undefined && matches(row, row.entity, filter)) items.push(entryOf(row, row.entity))
        if (items.length === limit || scanned >= activityScanLimit) {
          const last = row === page.items.at(-1) && page.nextCursor === null
          return { items, nextCursor: last ? null : row.id }
        }
      }
      if (page.nextCursor === null) return { items, nextCursor: null }
      cursor = page.nextCursor
    }
  }

  /**
   * Replay or close the approval an inbox settlement concerns. The plugin calls it for every inbox change; changes
   * that do not concern a workspace approval are ignored.
   * @param change - inbox change.
   */
  observeInbox(change: InboxChange): void {
    const { item } = change
    const requestId = item.basis.trigger?.startsWith(TRIGGER_PREFIX) === true ? item.basis.trigger.slice(TRIGGER_PREFIX.length) : undefined
    if (item.section !== WORKSPACE_ACTION_SECTION || requestId === undefined) return
    if (change.type !== 'decided' && change.type !== 'expired') return
    if (this.settlements.has(item.id)) return
    const settled = this.startSettle(requestId, item.id, item.state, item.decision?.by, item.decision?.scope)
    const replay = settled.then(() => undefined, (error: unknown) => {
      this.ports.logger.error(`workspace-domain: settling approval '${item.id}' failed`, error)
    }).finally(() => { this.replays.delete(replay) })
    this.replays.add(replay)
  }

  /** @inheritDoc */
  async settlePending(itemId: string, actor: WorkspaceActor): Promise<ActResult | undefined> {
    const existing = this.settlements.get(itemId)
    if (existing !== undefined) return await existing
    const item = this.ports.inbox.get?.(itemId as InboxItemId)
    if (item === undefined || item.section !== WORKSPACE_ACTION_SECTION) return undefined
    const requestId = item.basis.trigger?.startsWith(TRIGGER_PREFIX) === true ? item.basis.trigger.slice(TRIGGER_PREFIX.length) : undefined
    if (requestId === undefined) return undefined
    const state = item.state === 'open' ? 'approved' : item.state
    const decidedBy: MemberRef | undefined = item.decision?.by ?? (
      state === 'approved'
        ? (actor.kind === 'human' ? { kind: 'human', principal: actor.id } : { kind: 'agent', resident: ResidentId(actor.id) })
        : undefined
    )
    return await this.startSettle(requestId, item.id, state, decidedBy, item.decision?.scope)
  }

  private startSettle(
    requestId: string, itemId: string, state: string, decidedBy: MemberRef | undefined, scope: string | undefined,
  ): Promise<ActResult | undefined> {
    if (this.settlements.size >= 256) {
      const oldest = this.settlements.keys().next().value
      if (oldest !== undefined) this.settlements.delete(oldest)
    }
    const promise = this.settle(requestId, itemId, state, decidedBy, scope)
    this.settlements.set(itemId, promise)
    return promise
  }

  private adapter(kind: string): KindAdapter {
    const adapter = this.kinds.get(kind)
    if (adapter === undefined) throw new WorkspaceKindUnknown(kind)
    return adapter
  }

  private async execute(name: string, input: unknown, actor: WorkspaceActor, options: ExecuteOptions): Promise<ActResult> {
    const entry = this.actions.get(name)
    if (entry === undefined) return failure('invalid', reason('act.unknown-action', { action: name }))
    const { definition } = entry
    const parsed = definition.input.safeParse(input)
    if (!parsed.success) return failure('invalid', reason('act.invalid-input', { detail: parsed.error.message }))
    let plan: ActionPlan
    try {
      plan = await definition.plan(parsed.data, actor)
    } catch (error) {
      if (error instanceof WorkspaceActionInvalid) return failure('invalid', error.reason)
      if (error instanceof WorkspaceActionForbidden) {
        await this.log(name, actor, error, { kind: 'never', result: 'refused', text: error.text }, options)
        return failure('forbidden', error.reason)
      }
      throw error
    }
    const barred = this.barred(actor, plan.silent === true)
    if (barred !== undefined) {
      if (barred.status === 'invalid') return barred
      await this.log(name, actor, plan, { kind: 'never', result: 'refused', text: reason(barred.reason.key, { action: name }) }, options)
      return barred
    }
    if (plan.forbid !== undefined) {
      await this.log(name, actor, plan, { kind: 'never', result: 'refused', text: plan.forbid }, options)
      return failure('forbidden', plan.forbid)
    }
    const authority = raised(definition.authority, plan.authority)
    if (authority === 'never') {
      await this.log(name, actor, plan, { kind: 'never', result: 'refused', text: reason('act.never', { action: name }) }, options)
      return failure('forbidden', reason('act.never', { action: name }))
    }
    const bindings = plan.bindings ?? []
    if (bindings.length > 0 && !options.force) {
      return { ok: false, status: 'in-use', reason: reason('act.in-use', { count: bindings.length }), bindings }
    }
    const kind: AuthKind = actor.kind === 'agent' && (bindings.length > 0 || plan.sensitive === true) ? 'sensitive' : authority
    let allowedBy = options.approvedBy
    if (actor.kind === 'agent' && kind === 'sensitive' && allowedBy === undefined) {
      const covered = await definition.preapproval?.(parsed.data, actor)
      if (covered !== undefined) allowedBy = covered
      else if (this.isFull(actor, definition, options)) allowedBy = actor.id
      else return this.pend(name, input, actor, plan, options)
    }
    const outcome = await this.applyPlan(plan)
    if (outcome instanceof WorkspaceActionInvalid) return failure('invalid', outcome.reason)
    const patches = outcome.patches.map(refPatch)
    const published = [...patches, ...(outcome.effects ?? []).map(refPatch)]
    const inverse = plan.silent === true ? undefined : plan.inverse?.(outcome)
    let activityId: ActivityId | undefined
    if (options.record && plan.silent !== true) {
      try {
        activityId = await this.log(name, actor, plan, {
          kind, result: 'applied', text: plan.text, allowedBy,
          inverse: inverse === undefined ? undefined : { ...inverse, touched: patches.map(touchedOf) },
        }, options)
      } catch (error) {
        this.publish(actor.spaceId, undefined, published)
        throw new WorkspaceActivityLost(name, error)
      }
    }
    this.publish(actor.spaceId, activityId, published)
    const value = outcome.value
    if (activityId === undefined) return { ok: true, value, id: ActivityId(''), patches: published }
    const undo = inverse === undefined ? undefined : { id: activityId, label: plan.text }
    return undo === undefined
      ? { ok: true, value, id: activityId, patches: published }
      : { ok: true, value, id: activityId, undo, patches: published }
  }

  private async applyPlan(plan: ActionPlan): Promise<ApplyOutcome<JsonValue> | WorkspaceActionInvalid> {
    try {
      return await plan.apply()
    } catch (error) {
      if (error instanceof WorkspaceActionInvalid) return error
      throw error
    }
  }

  /** The reason an actor may not act at all, or undefined. A viewer or frozen agent is refused and logged; an unknown actor is invalid. */
  private barred(actor: WorkspaceActor, silent: boolean): ActFailure | undefined {
    if (actor.kind === 'agent') {
      const resident = this.ports.resident(ResidentId(actor.id))
      if (resident === undefined || resident.charter.personaPage.spaceId !== actor.spaceId) return failure('invalid', reason('act.unknown-actor'))
      return resident.state === 'active' ? undefined : failure('forbidden', reason('act.frozen'))
    }
    const member = this.ports.space.listMembers(actor.spaceId).find(row => row.principalId === actor.id && row.status === 'active')
    if (member === undefined) return failure('invalid', reason('act.unknown-actor'))
    return member.role === 'guest' && !silent ? failure('forbidden', reason('act.viewer')) : undefined
  }

  /** Whether the agent acts without asking: its class or Session level is Full and no cap holds it at level 1. */
  private isFull(actor: WorkspaceActor, definition: ActionDefinition<unknown>, options?: ExecuteOptions): boolean {
    const id = ResidentId(actor.id)
    if (this.ports.capped(id)) return false
    if (options?.sessionId !== undefined && this.ports.isSessionFull?.(options.sessionId) === true) return true
    const actionClass: ActionClass = definition.actionClass ?? 'write-domain'
    return (this.ports.resident(id)?.charter.autonomy[actionClass] ?? 0) >= FULL_AUTONOMY_LEVEL
  }

  /** Approvers of a Space: its active owners and admins. */
  private approvers(spaceId: string): string[] {
    return this.ports.space.listMembers(spaceId)
      .filter(row => row.status === 'active' && (row.role === 'owner' || row.role === 'admin')).map(row => row.principalId)
  }

  private async pend(
    name: string, input: unknown, actor: WorkspaceActor, plan: ActionPlan, options: ExecuteOptions,
  ): Promise<ActResult> {
    const to = this.approvers(actor.spaceId)
    if (to.length === 0) return failure('refused', reason('act.no-approver'))
    const ask = plan.ask ?? plan.text
    const requestId = randomUUID()
    const now = this.ports.now()
    const json = jsonInput.safeParse(input)
    if (!json.success) return failure('invalid', reason('act.invalid-input', { detail: json.error.message }))
    const record: PendingAction = {
      requestId, spaceId: actor.spaceId, action: name, input: json.data, actor, ask, target: plan.target, force: options.force, at: now,
      ...plan.capability === undefined ? {} : { capability: plan.capability },
      ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
    }
    await this.ports.domain.transaction((tx) => { tx.table('pending').put(requestId, record) })
    let itemId: ApprovalItemId
    try {
      const item = await this.ports.inbox.post({
        kind: 'approval', to, from: { kind: 'agent', resident: ResidentId(actor.id) }, title: `Approval requested: ${ask.key}`,
        body: [ask.key, ...Object.entries(ask.params ?? {}).map(([key, value]) => `${key}: ${String(value)}`),
          ...plan.consequence === undefined ? [] : [plan.consequence.key]].join('\n'),
        basis: { trigger: `${TRIGGER_PREFIX}${requestId}` }, section: WORKSPACE_ACTION_SECTION,
        expiresAt: now + this.ports.limits.approvalTtlMinutes * 60_000,
        ...plan.consequence === undefined ? {} : {
          risk: { level: 'medium' as const, sandboxMode: 'workspace-write' as const, note: plan.consequence.key },
        },
        toolCall: {
          sessionId: (options.sessionId ?? requestId) as InboxToolCall['sessionId'],
          callId: requestId as NonNullable<InboxToolCall['callId']>,
          toolName: plan.capability ?? 'workspace_act',
          arguments: JSON.stringify(json.data),
        },
      })
      itemId = ApprovalItemId(item.id)
    } catch (error) {
      await this.ports.domain.transaction((tx) => { tx.table('pending').delete(requestId) })
      throw error
    }
    try {
      await this.log(name, actor, plan, { kind: 'sensitive', result: 'pending', text: ask, itemId }, options)
    } catch (error) {
      throw new WorkspaceActivityLost(name, error)
    }
    return { ok: false, status: 'pending', reason: reason('act.pending', { action: name }), itemId }
  }

  /** Close the pending record of a settled approval: replay the action when a human approved it, record the denial otherwise. */
  private async settle(
    requestId: string, itemId: string, state: string, decidedBy: MemberRef | undefined, scope: string | undefined,
  ): Promise<ActResult | undefined> {
    const record = await this.ports.domain.transaction((tx) => {
      const stored = tx.table('pending').get(requestId)
      tx.table('pending').delete(requestId)
      return stored
    })
    if (record === undefined) return undefined
    const plan: Pick<ActionPlan, 'target'> = {
      target: {
        kind: record.target.kind,
        id: EntityId(record.target.id),
        ...record.target.label === undefined ? {} : { label: record.target.label },
      },
    }
    const options: ExecuteOptions = { force: record.force, itemId, record: true }
    const approved = state === 'approved' && decidedBy?.kind === 'human'
    for (const observer of this.settledObservers) {
      try {
        await observer({
          action: record.action, actor: record.actor, itemId, approved,
          ...record.capability === undefined ? {} : { capability: record.capability },
          ...approved ? { decidedBy: decidedBy.principal } : {},
          ...scope === undefined ? {} : { scope },
        })
      } catch (error) {
        this.ports.logger.error(`workspace-domain: settlement observer for '${itemId}' failed`, error)
      }
    }
    if (state !== 'approved' || decidedBy === undefined) {
      await this.log(record.action, record.actor, plan, { kind: 'sensitive', result: 'denied', text: reason('act.denied', { action: record.action }), itemId }, options)
      return undefined
    }
    if (decidedBy.kind !== 'human') {
      const text = reason('act.approve-own', { action: record.action })
      await this.log(record.action, record.actor, plan, { kind: 'never', result: 'refused', text, itemId }, options)
      return failure('forbidden', text)
    }
    const result = await this.execute(record.action, record.input, record.actor, { ...options, approvedBy: decidedBy.principal })
    if (!result.ok) {
      const text = reason('act.replay-failed', { action: record.action, detail: result.reason.key })
      await this.log(record.action, record.actor, plan, { kind: 'sensitive', result: 'refused', text, itemId }, options)
    } else if (record.actor.kind === 'agent' && this.ports.wakeApproved !== undefined) {
      try {
        await this.ports.wakeApproved({
          itemId,
          action: record.action,
          actor: record.actor,
          ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        })
      } catch (error) {
        this.ports.logger.error(`workspace-domain: waking idle session for approved '${itemId}' failed`, error)
      }
    }
    return result
  }

  /** Check that every entity an inverse touches still has the revision the action left it with. */
  private verifyTouched(stored: JsonValue, spaceId: string, actorId: string): StoredInverse {
    const parsed = storedInverseSchema.safeParse(stored)
    if (!parsed.success) throw new SpaceStateError('activity/not-undoable', 'the stored inverse is not a workspace inverse')
    const inverse = parsed.data
    const viewer: WorkspaceActor = { kind: 'human', id: actorId, spaceId }
    for (const touch of inverse.touched) {
      const adapter = this.kinds.get(touch.kind)
      if (adapter === undefined) throw new SpaceStateError('activity/not-undoable', `no owner serves the kind '${touch.kind}'`)
      const current = adapter.get(EntityId(touch.id), viewer)?.rev
      const unchanged = touch.op === 'drop' ? current === undefined || current === touch.rev : current === touch.rev
      if (!unchanged) throw new SpaceStateError('page/revision-conflict', `${touch.kind} '${touch.id}' changed since the operation`)
    }
    return inverse
  }

  /** Write one activity row and return its id. */
  private async log(
    name: string, actor: WorkspaceActor, plan: Pick<ActionPlan, 'target'>,
    row: {
      readonly kind: AuthKind
      readonly result: ActivityEntry['result']
      readonly text: I18nText
      readonly allowedBy?: string | undefined
      readonly itemId?: string | undefined
      readonly inverse?: StoredInverse | undefined
    },
    options: ExecuteOptions,
  ): Promise<ActivityId> {
    const itemId = row.itemId ?? options.itemId
    const id = await this.ports.space.recordActivity({
      spaceId: actor.spaceId, actorId: actor.id, action: name, pageId: null, detail: row.text.key,
      kind: row.kind, result: row.result, source: actor.kind === 'agent' ? 'agent' : 'ui',
      entity: plan.target.label === undefined ? { kind: plan.target.kind, id: plan.target.id } : { ...plan.target },
      text: row.text,
      ...row.allowedBy === undefined ? {} : { allowedBy: row.allowedBy },
      ...itemId === undefined ? {} : { itemId },
      ...row.inverse === undefined ? {} : {
        inverse: { operation: WORKSPACE_INVERSE_OPERATION, input: row.inverse },
      },
    })
    return ActivityId(id)
  }

  private publish(spaceId: string, activityId: ActivityId | undefined, patches: readonly EntityPatch[]): void {
    if (patches.length === 0) return
    const seq = (this.sequences.get(spaceId) ?? 0) + 1
    this.sequences.set(spaceId, seq)
    const change: WorkspaceChange = {
      spaceId, epoch: this.epoch, seq, patches, ...activityId === undefined ? {} : { activityId },
    }
    this.ports.publish(change)
  }
}

function touchedOf(patch: EntityPatch): Touched {
  return { kind: patch.kind, id: patch.id, rev: patch.rev, op: patch.op }
}

function matches(row: TeamActivity, entity: { readonly kind: string; readonly id: string }, filter: ActivityFilter): boolean {
  return (filter.op === undefined || row.action === filter.op)
    && (filter.entityKind === undefined || entity.kind === filter.entityKind)
    && (filter.entityId === undefined || entity.id === filter.entityId)
    && (filter.result === undefined || row.result === filter.result)
    && (filter.actorId === undefined || row.actorId === filter.actorId)
}

function entryOf(row: TeamActivity, entity: { readonly kind: string; readonly id: string; readonly label?: string }): ActivityEntry {
  const source = row.source
  return {
    id: ActivityId(row.id),
    at: Date.parse(row.at),
    actor: { kind: source === 'agent' ? 'agent' : source === 'system' ? 'system' : 'human', id: row.actorId },
    op: row.action,
    kind: row.kind ?? 'routine',
    result: row.result,
    target: { kind: entity.kind, id: EntityId(entity.id), ...entity.label === undefined ? {} : { label: entity.label } },
    text: row.text ?? { key: row.detail },
    ...row.allowedBy === undefined ? {} : { allowedBy: row.allowedBy },
    undoable: row.undoable,
    ...row.itemId === undefined ? {} : { item: ApprovalItemId(row.itemId) },
  }
}
