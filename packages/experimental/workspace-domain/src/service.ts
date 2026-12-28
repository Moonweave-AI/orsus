/**
 * The workspace domain engine: registries, authority, approval replay, activity, undo, and the change stream.
 * @module @moonweaveai/orsus-experimental-workspace-domain/service
 */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { formatEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import type { ActivityQuoteRule } from '@moonweaveai/orsus-space/types'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { HumanInboxItem, HumanInboxService, InboxChange, InboxItemId, InboxToolCall, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { ResidentId, type ActionClass, type AutonomyLevel, type ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import { NativeCommandError, SpaceStateError, type default as SpaceRegistry, type UndoHandler } from '@moonweaveai/orsus-space'
import type { TeamActivity } from '@moonweaveai/orsus-space/types'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/orsus-util-values'
import type { EntityBacklinkGraph } from './backlinks.ts'
import { executeWorkspaceBatch, storedBatchInverseSchema, WORKSPACE_BATCH_INVERSE_OPERATION, type StoredBatchInverse } from './batch.ts'
import type {
  ActionDefinition, ActionPlan, ActOptions, ApplyOutcome, SettledApproval, WorkspaceApprovalRequirement, WorkspaceDomainService,
} from './definition.ts'
import { WorkspaceActionForbidden, WorkspaceActionInvalid, WorkspaceActivityLost, WorkspaceKindUnknown } from './errors.ts'
import { KeyedEntityMutex } from './mutex.ts'
import { digestActionInput, type ActionReceiptStore } from './receipts.ts'
import { jsonInput, storedInverseSchema, type PendingAction, type StoredInverse, type Touched, type workspaceDomainSpec } from './schema.ts'
import { isSemanticObjectValidator, schemaKit, type SchemaKit } from './schema-kit.ts'
import {
  ActivityId, ApprovalItemId, EntityId,
  type ActFailure, type ActionRemediation, type ActionSchemaInfo, type ActivityEntry, type ActivityFilter, type ActivityPage,
  type ActResult, type AuthKind, type BacklinkEntry, type BatchActResult, type BatchOperationInput, type EntityFilter,
  type EntityPage, type EntityPatch, type EntityRefResolution, type EntitySummary, type I18nText, type KindAdapter,
  type KindSchemaInfo, type WorkspaceActor, type WorkspaceChange, type WorkspaceEntity,
} from './types.ts'

/** Autonomy level at which an agent counts as Full: sensitive actions run without asking. Below it the agent is Ask. */
export const FULL_AUTONOMY_LEVEL: AutonomyLevel = 3

const DESTRUCTIVE_ACTION_PATTERN = /(?:^|[._-])(?:delete|drop|remove|purge|destroy|wipe|reset|revoke|archive|terminate|nuke)(?:$|[._-])/iu
const AUTO_ESCALATED_CLASSES: ReadonlySet<ActionClass> = new Set(['external-send', 'merge-deploy', 'spend', 'workforce'])

type DomainAutonomyMode = 'ask' | 'auto' | 'full' | 'custom'

/** Derive the effective 3-mode workspace-domain stance from a resident's autonomy matrix. */
function resolveDomainAutonomyMode(autonomy: Partial<Readonly<Record<ActionClass, AutonomyLevel>>>): DomainAutonomyMode {
  const externalSend = autonomy['external-send']
  const mergeDeploy = autonomy['merge-deploy']
  if (externalSend === undefined || mergeDeploy === undefined) return 'custom'
  if (externalSend >= 4 && mergeDeploy >= 4 && (autonomy['write-domain'] ?? 0) >= 4 && (autonomy['workforce'] ?? 0) >= 3) {
    return 'full'
  }
  return (autonomy['write-domain'] ?? 0) >= FULL_AUTONOMY_LEVEL ? 'auto' : 'ask'
}

/** Inbox section and trigger prefix that mark an approval the domain replays. */
export const WORKSPACE_ACTION_SECTION = 'workspace-action'
const TRIGGER_PREFIX = 'workspace-action:'
/** Prefix of a pending request id that only a Space owner or admin may decide. */
const MANAGER_REQUEST_PREFIX = 'manager:'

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
  /** The person whose own prompts are all that a Session's open turn works on, or undefined for any other turn. */
  readonly turnPrompter?: ((sessionId: string, spaceId: string) => string | undefined) | undefined
  /** Delivers one batch of patches to every observer. */
  readonly publish: (change: WorkspaceChange) => void
  /** Observes the batches `publish` delivers; returns the function that stops it. */
  readonly subscribe: (listener: (change: WorkspaceChange) => void) => () => void
  readonly now: () => number
  readonly logger: { error(message: string, error?: unknown): void }
  readonly limits: WorkspaceDomainLimits
  /** Optional durable receipt store for idempotent retries when `ActOptions.requestId` is passed. */
  readonly receipts?: ActionReceiptStore
  /** Optional cross-entity backlink graph store. */
  readonly backlinks?: EntityBacklinkGraph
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
  /** True strictly when invoked by `undoHandler()` for a stored inverse. */
  readonly isUndo?: boolean
  /** True only when the caller already holds the union of action lock keys (for composite batch undo). */
  readonly skipLocks?: boolean
  /** Optional check executed after acquiring `lockKeys` and before `definition.plan()`. */
  readonly beforePlan?: () => void
  /** Optional idempotency key for deduplicating retried calls. */
  readonly requestId?: string
  /** False while an undo or batch step runs: the caller writes the ledger row itself. */
  readonly record: boolean
}

const reason = (key: string, params?: Readonly<Record<string, string | number | boolean>>): I18nText =>
  params === undefined ? { key } : { key, params }

const failure = (
  status: 'refused' | 'invalid' | 'forbidden',
  text: I18nText,
  remediation?: ActionRemediation,
): ActFailure => remediation === undefined
  ? { ok: false, status, reason: text }
  : { ok: false, status, reason: text, remediation }

/** A stored inverse the domain refused, carried through the ledger so `undo` returns its status and reason. */
class InverseRefused extends SpaceStateError {
  constructor(readonly failure: ActFailure) {
    super('page/forbidden', `${failure.status}: ${failure.reason.key}`)
  }
}

/** Run one step of taking back a partial batch undo; a step that fails leaves the others to run. */
async function reapplied(run: () => Promise<{ readonly result: ActResult }>): Promise<boolean> {
  try {
    return (await run()).result.ok
  } catch (_failedStep: unknown) {
    // The caller counts the step as lost and reports it.
    return false
  }
}

function suggestActionsFor(query: string, names: readonly string[]): string[] {
  const lower = query.toLowerCase()
  const direct = names.filter(name => name.toLowerCase().includes(lower) || lower.includes(name.toLowerCase()))
  if (direct.length > 0) return direct.slice(0, 5)
  const tokens = lower.split(/[._\-\s]+/u).filter(t => t.length >= 2)
  if (tokens.length === 0) return names.slice(0, 5)
  return names
    .map(name => ({
      name,
      score: tokens.reduce((acc, tok) => acc + (name.toLowerCase().includes(tok) ? 1 : 0), 0),
    }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map(item => item.name)
}

function defaultSummarizeEntity(kind: string, entity: WorkspaceEntity): EntitySummary {
  const titleCandidate = [entity['title'], entity['name'], entity['label'], entity['subject']]
    .find((val): val is string => typeof val === 'string' && val.trim() !== '')
  return {
    title: titleCandidate?.trim() ?? `${kind} ${String(entity.id).slice(0, 8)}`,
    icon: kind,
    href: formatEntityUri({ kind, id: String(entity.id) }),
  }
}

const AUTHORITY_ORDER: readonly AuthKind[] = ['routine', 'sensitive', 'never']

/** The stricter of an action's registered class and the class one plan asks for. */
function raised(registered: AuthKind, requested: AuthKind | undefined): AuthKind {
  return requested !== undefined && AUTHORITY_ORDER.indexOf(requested) > AUTHORITY_ORDER.indexOf(registered) ? requested : registered
}

const refPatch = (patch: EntityPatch): EntityPatch => ({
  kind: patch.kind, id: patch.id, rev: patch.rev, op: patch.op, ...patch.access === true ? { access: true as const } : {},
})

/** The workspace domain engine behind `ctx.workspaceDomain`. */
export class WorkspaceDomain implements WorkspaceDomainService {
  readonly schemaKit: SchemaKit = schemaKit
  private readonly kinds = new Map<string, KindAdapter>()
  private readonly actions = new Map<string, Registered>()
  private readonly actionAliases = new Map<string, string>()
  private readonly mutex = new KeyedEntityMutex()
  private readonly sequences = new Map<string, number>()
  private readonly replays = new Set<Promise<void>>()
  private readonly settlements = new Map<string, Promise<ActResult | undefined>>()
  private readonly settledObservers = new Set<(settled: SettledApproval) => Promise<void>>()
  private readonly epoch = randomUUID()
  /** Full inputs of waiting requests whose stored input lacks its secret values, by request id. */
  private readonly heldInputs = new Map<string, unknown>()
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
    const registeredAliases: string[] = []
    for (const alias of definition.aliases ?? []) {
      const clean = alias.trim()
      if (clean === '' || clean === name || this.actions.has(clean) || this.actionAliases.has(clean)) continue
      this.actionAliases.set(clean, name)
      registeredAliases.push(clean)
    }
    return () => {
      if (this.actions.get(name) === entry) this.actions.delete(name)
      for (const alias of registeredAliases) {
        if (this.actionAliases.get(alias) === name) this.actionAliases.delete(alias)
      }
    }
  }

  private resolveActionEntry(name: string): { readonly canonical: string; readonly entry: Registered } | undefined {
    const direct = this.actions.get(name)
    if (direct !== undefined) return { canonical: name, entry: direct }
    const canonical = this.actionAliases.get(name)
    if (canonical === undefined) return undefined
    const aliased = this.actions.get(canonical)
    return aliased === undefined ? undefined : { canonical, entry: aliased }
  }

  /** @inheritDoc */
  act(name: string, input: unknown, actor: WorkspaceActor, options: ActOptions = {}): Promise<ActResult> {
    return this.execute(name, input, actor, {
      force: options.force === true,
      record: true,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
      ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
    }).then(step => step.result)
  }

  /** @inheritDoc */
  async inspectApproval(
    name: string,
    input: unknown,
    actor: WorkspaceActor,
    options: ActOptions = {},
  ): Promise<WorkspaceApprovalRequirement | undefined> {
    if (actor.kind !== 'agent' || options.approvedBy !== undefined) return undefined
    const resolved = this.resolveActionEntry(name)
    if (resolved === undefined) return undefined
    const { definition } = resolved.entry
    // A Session prompt may reach a member who is not a manager, so these go to the Inbox.
    if (definition.managerDecides === true) return undefined
    const parsed = definition.input.safeParse(input)
    if (!parsed.success) return undefined
    let plan: ActionPlan
    try {
      plan = await definition.plan(parsed.data, actor)
    } catch (error: unknown) {
      if (error instanceof WorkspaceActionInvalid || error instanceof WorkspaceActionForbidden) return undefined
      throw error
    }
    if (this.barred(actor, plan.silent === true || plan.viewerGrant === true) !== undefined) return undefined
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
    if (this.isFull(actor, definition, execOptions, resolved.canonical, plan)) return undefined
    return {
      target: plan.target,
      ask: plan.ask ?? plan.text,
      ...(plan.consequence === undefined ? {} : { consequence: plan.consequence }),
      ...(plan.capability === undefined ? {} : { capability: plan.capability }),
    }
  }

  /** @inheritDoc */
  describeAction(name: string): ActionSchemaInfo | undefined {
    const resolved = this.resolveActionEntry(name)
    if (resolved === undefined) return undefined
    const { canonical, entry: { definition } } = resolved
    const aliases = [...this.actionAliases.entries()]
      .filter(([, target]) => target === canonical)
      .map(([alias]) => alias)
      .sort()
    const input = isSemanticObjectValidator(definition.input) ? definition.input.describe() : undefined
    return {
      name: canonical,
      authority: definition.authority,
      aliases,
      ...(definition.summary === undefined ? {} : { summary: definition.summary }),
      ...(definition.area === undefined ? {} : { area: definition.area }),
      ...(definition.kind === undefined ? {} : { kind: definition.kind }),
      ...(input === undefined ? {} : { input }),
    }
  }

  /** @inheritDoc */
  describeKind(kind: string): KindSchemaInfo | undefined {
    const adapter = this.kinds.get(kind)
    if (adapter === undefined) return undefined
    const actions = [...this.actions.entries()]
      .filter(([, entry]) => entry.definition.kind === kind)
      .map(([actionName]) => actionName)
      .sort()
    return {
      kind,
      ...(adapter.descriptor?.summary === undefined ? {} : { summary: adapter.descriptor.summary }),
      searchableFields: adapter.descriptor?.searchableFields ?? ['title', 'name'],
      actions,
    }
  }

  /** @inheritDoc */
  summarizeEntity(kind: string, id: EntityId, actor: WorkspaceActor): EntitySummary | undefined {
    const adapter = this.kinds.get(kind)
    if (adapter === undefined) return undefined
    const entity = adapter.get(id, actor)
    if (entity === undefined) return undefined
    return adapter.descriptor !== undefined
      ? adapter.descriptor.summarize(entity)
      : defaultSummarizeEntity(kind, entity)
  }

  /** @inheritDoc */
  resolveEntityRef(kind: string, query: string, actor: WorkspaceActor): EntityRefResolution {
    const adapter = this.kinds.get(kind)
    if (adapter === undefined) return { status: 'none' }
    const trimmed = query.trim()
    if (trimmed === '') return { status: 'none' }
    if (adapter.descriptor?.resolveRef !== undefined) {
      return adapter.descriptor.resolveRef(trimmed, actor)
    }
    const direct = adapter.get(EntityId(trimmed), actor)
    if (direct !== undefined) {
      const summary = adapter.descriptor !== undefined
        ? adapter.descriptor.summarize(direct)
        : defaultSummarizeEntity(kind, direct)
      return { status: 'exact', id: direct.id, summary }
    }
    const lower = trimmed.toLowerCase()
    const candidates = adapter.list({ limit: 200 }, actor).items
      .map(entity => ({
        id: entity.id,
        summary: adapter.descriptor !== undefined
          ? adapter.descriptor.summarize(entity)
          : defaultSummarizeEntity(kind, entity),
      }))
      .filter(item => item.summary.title.toLowerCase() === lower
        || item.summary.badge?.toLowerCase() === lower
        || item.summary.title.toLowerCase().includes(lower))
    if (candidates.length === 1 && candidates[0] !== undefined) {
      return { status: 'exact', id: candidates[0].id, summary: candidates[0].summary }
    }
    if (candidates.length > 1) {
      const exactTitle = candidates.filter(c => c.summary.title.toLowerCase() === lower)
      if (exactTitle.length === 1 && exactTitle[0] !== undefined) {
        return { status: 'exact', id: exactTitle[0].id, summary: exactTitle[0].summary }
      }
      return { status: 'ambiguous', candidates: candidates.slice(0, 8) }
    }
    return { status: 'none' }
  }

  /** @inheritDoc */
  withEntityLock<T>(keys: string | readonly string[], fn: () => Promise<T>): Promise<T> {
    return typeof keys === 'string' ? this.mutex.withLock(keys, fn) : this.mutex.withLocks(keys, fn)
  }

  /** @inheritDoc */
  async indexEntityRefs(
    spaceId: string,
    from: { readonly kind: string; readonly id: string; readonly title?: string },
    texts: readonly string[],
  ): Promise<void> {
    if (this.ports.backlinks === undefined) return
    await this.ports.backlinks.index(spaceId, from, texts, this.ports.now())
  }

  /** @inheritDoc */
  backlinksOf(target: { readonly kind: string; readonly id: EntityId }, actor: WorkspaceActor): readonly BacklinkEntry[] {
    if (this.ports.backlinks === undefined) return []
    const entries = this.ports.backlinks.backlinksOf(actor.spaceId, { kind: target.kind, id: String(target.id) })
    return entries.filter((entry) => {
      const adapter = this.kinds.get(entry.fromKind)
      if (adapter === undefined) return true
      return adapter.get(entry.fromId, actor) !== undefined
    })
  }

  /** @inheritDoc */
  actBatch(operations: readonly BatchOperationInput[], actor: WorkspaceActor, options: ActOptions = {}): Promise<BatchActResult> {
    return executeWorkspaceBatch(
      {
        hasAction: action => this.resolveActionEntry(action) !== undefined,
        runStep: (action, input, stepActor, stepOpts) => this.execute(action, input, stepActor, stepOpts),
        recordBatchActivity: async (batchActor, count, firstTarget, inverses) => {
          const inversePayload: StoredBatchInverse | undefined = inverses.length > 0 ? { steps: [...inverses] } : undefined
          const id = await this.ports.space.recordActivity({
            spaceId: batchActor.spaceId,
            actorId: batchActor.id,
            action: 'workspace_batch',
            pageId: null,
            detail: 'batch.applied',
            ...batchActor.forMember === undefined ? {} : { forMember: batchActor.forMember },
            kind: 'routine',
            result: 'applied',
            source: batchActor.kind === 'agent' || batchActor.agentAuthored === true ? 'agent' : 'ui',
            entity: { kind: firstTarget.kind, id: firstTarget.id },
            text: reason('batch.applied', { count }),
            ...(inversePayload === undefined ? {} : {
              inverse: { operation: WORKSPACE_BATCH_INVERSE_OPERATION, input: inversePayload },
            }),
          })
          return ActivityId(id)
        },
      },
      operations,
      actor,
      options,
    )
  }

  /**
   * Handler of the composite batch undo operation (`workspace.batch-inverse`).
   * @returns Space ledger undo handler.
   */
  batchUndoHandler(): UndoHandler {
    return {
      check: (command) => {
        const parsed = storedBatchInverseSchema.safeParse(command.input)
        if (!parsed.success) throw new SpaceStateError('activity/not-undoable', 'the stored inverse is not a workspace batch inverse')
        for (const step of atEndOfBatch(parsed.data.steps)) {
          this.verifyTouched(step, command.spaceId, command.actorId)
        }
      },
      run: async (command, restate) => {
        const parsed = storedBatchInverseSchema.safeParse(command.input)
        if (!parsed.success) throw new SpaceStateError('activity/not-undoable', 'the stored inverse is not a workspace batch inverse')
        const actor: WorkspaceActor = { kind: 'human', id: command.actorId, spaceId: command.spaceId }
        const allLockKeys = new Set<string>()
        for (const step of parsed.data.steps) {
          const resolved = this.resolveActionEntry(step.action)
          if (resolved === undefined) throw new SpaceStateError('activity/not-undoable', `unknown inverse action '${step.action}'`)
          const stepInput = resolved.entry.definition.input.safeParse(step.input)
          if (!stepInput.success) throw new SpaceStateError('activity/not-undoable', `invalid inverse input for '${step.action}'`)
          for (const key of resolved.entry.definition.lockKeys?.(stepInput.data, actor) ?? []) allLockKeys.add(key)
        }
        const runInverseSteps = async (): Promise<void> => {
          // Verify every touched entity inside the lock union before reversing any step so concurrent edits cannot be overwritten.
          for (const step of atEndOfBatch(parsed.data.steps)) {
            this.verifyTouched(step, command.spaceId, command.actorId)
          }
          /** The state the steps run here left each entity in. */
          const left = new Map<string, Touched>()
          const runStep = async (step: StoredInverse) => {
            const done = await this.execute(step.action, step.input, actor, {
              force: true,
              record: false,
              isUndo: true,
              skipLocks: allLockKeys.size > 0,
            })
            if (done.result.ok) for (const patch of done.result.patches) left.set(touchKey(patch), touchedOf(patch))
            return done
          }
          /** For every step already reversed, the action that applies it again; undefined when it has none. */
          const reversed: (StoredInverse | undefined)[] = []
          try {
            for (const step of [...parsed.data.steps].reverse()) {
              const { result, inverse } = await runStep(step)
              if (!result.ok) throw new InverseRefused(result)
              reversed.push(inverse)
            }
          } catch (error) {
            let lost = 0
            for (const again of reversed.reverse()) {
              if (again === undefined || !await reapplied(() => runStep(again))) lost += 1
            }
            if (lost > 0) throw new SpaceStateError('page/forbidden', `${lost} of ${reversed.length} reversed steps stayed reversed`, { cause: error })
            // Reversing and applying again both raise revisions. The row takes the ones these steps left, not the ones read
            // now, so another writer's later change still refuses.
            await restate({ steps: withTouched(parsed.data.steps, left) })
            throw error
          }
        }
        const lockKeys = [...allLockKeys]
        if (lockKeys.length > 0) await this.mutex.withLocks(lockKeys, runInverseSteps)
        else await runInverseSteps()
      },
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
    return [...this.kinds].filter(([, adapter]) => adapter.internal !== true).map(([kind]) => kind).sort()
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
        const result = (await this.execute(stored.action, stored.input, actor, {
          force: true,
          record: false,
          isUndo: true,
          beforePlan: () => { this.verifyTouched(command.input, command.spaceId, command.actorId) },
        })).result
        if (!result.ok) throw new InverseRefused(result)
      },
    }
  }

  /** @inheritDoc */
  async undo(activityId: string, actor: WorkspaceActor, requestId: string = randomUUID()): Promise<ActResult<null>> {
    try {
      const done = await this.ports.space.undoActivity({
        spaceId: actor.spaceId, actorId: actor.id, activityId, requestId, source: actor.kind === 'agent' || actor.agentAuthored === true ? 'agent' : 'ui',
      })
      return { ok: true, value: null, id: ActivityId(done.undoActivityId), patches: [] }
    } catch (caught) {
      // The domain refuses an inverse before it changes anything, and the ledger reports that refusal as an unknown outcome.
      const error = caught instanceof NativeCommandError ? caught.cause : caught
      if (!(error instanceof SpaceStateError)) throw caught
      if (error instanceof InverseRefused) return error.failure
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

  /**
   * The Space registry rule that keeps activity rows from quoting an entity its kind currently withholds, so the
   * team page and `activity` follow one rule.
   * @returns the rule to register with `registerActivityQuoteRule`.
   */
  quoteRule(): ActivityQuoteRule {
    return (entity, viewer) => {
      const kind = this.ports.resident(ResidentId(viewer.actorId)) === undefined ? 'human' : 'agent'
      return this.kinds.get(entity.kind)?.withholds?.(EntityId(entity.id), { kind, id: viewer.actorId, spaceId: viewer.spaceId }) === true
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
        && (resident.charter.personaPage.spaceId === actor.spaceId
          || (resident.charter.personaPage.spaceId === '$local' && this.approvers(actor.spaceId).length > 0))) {
        viewerActorId = this.approvers(actor.spaceId)[0] ?? 'owner'
      }
    }
    const items: ActivityEntry[] = []
    let cursor = filter.cursor ?? null
    let scanned = 0
    for (;;) {
      const page = this.ports.space.teamActivity({
        spaceId: actor.spaceId, actorId: viewerActorId, readerId: actor.id, limit: activityPageSize, cursor,
      })
      for (const row of page.items) {
        scanned += 1
        if (row.entity !== undefined && matches(row, row.entity, filter)) {
          items.push(entryOf(row, row.entity, id => this.ports.space.listMembers(actor.spaceId).some(member => member.principalId === id)))
        }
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
   * Whether `principal` may decide an inbox item. Items other than a manager-only workspace approval are not restricted here.
   * @param item - inbox item being decided.
   * @param principal - human deciding it.
   * @returns false for a manager-only approval decided by anyone but an owner or admin of its Space.
   */
  mayDecide(item: Pick<HumanInboxItem, 'section' | 'basis'>, principal: string): boolean {
    const trigger = item.basis.trigger
    if (item.section !== WORKSPACE_ACTION_SECTION || trigger?.startsWith(TRIGGER_PREFIX + MANAGER_REQUEST_PREFIX) !== true) return true
    const record = this.ports.domain.table('pending').get(trigger.slice(TRIGGER_PREFIX.length))
    return record === undefined || this.approvers(record.spaceId).includes(principal)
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

  private async execute(
    name: string,
    input: unknown,
    actor: WorkspaceActor,
    options: ExecuteOptions,
  ): Promise<{ readonly result: ActResult; readonly inverse?: StoredInverse }> {
    const resolved = this.resolveActionEntry(name)
    if (resolved === undefined) {
      const suggestions = suggestActionsFor(name, this.listActions())
      return {
        result: failure('invalid', reason('act.unknown-action', { action: name }), {
          hint: suggestions.length > 0
            ? `Unknown action '${name}'. Did you mean: ${suggestions.join(', ')}? Call workspace_schema to inspect exact fields.`
            : `Unknown action '${name}'. Call workspace_schema to list available actions.`,
          suggestedActions: suggestions,
        }),
      }
    }
    const { canonical, entry: { definition } } = resolved
    const receiptDigest = options.requestId !== undefined && this.ports.receipts !== undefined
      ? digestActionInput(canonical, input)
      : undefined
    if (options.requestId !== undefined && receiptDigest !== undefined && this.ports.receipts !== undefined) {
      const cached = this.ports.receipts.find(actor.spaceId, options.requestId, canonical, receiptDigest)
      if (cached !== undefined) return { result: cached }
    }

    let parsedData: unknown
    if (isSemanticObjectValidator(definition.input)) {
      const detailed = definition.input.safeParseDetailed(input)
      if (!detailed.success) {
        return {
          result: failure('invalid', reason('act.invalid-input', { detail: detailed.error.message }), detailed.error.remediation),
        }
      }
      parsedData = detailed.data
    } else {
      const parsed = definition.input.safeParse(input)
      if (!parsed.success) {
        return {
          result: failure('invalid', reason('act.invalid-input', { detail: parsed.error.message })),
        }
      }
      parsedData = parsed.data
    }

    const lockKeys = options.skipLocks === true ? [] : (definition.lockKeys?.(parsedData, actor) ?? [])
    const runBody = async (): Promise<{ readonly result: ActResult; readonly inverse?: StoredInverse }> => {
      options.beforePlan?.()
      let plan: ActionPlan
      try {
        plan = await definition.plan(parsedData, actor, options.isUndo === true ? { isUndo: true } : undefined)
      } catch (error) {
        if (error instanceof WorkspaceActionInvalid) return { result: failure('invalid', error.reason) }
        if (error instanceof WorkspaceActionForbidden) {
          await this.log(canonical, actor, error, { kind: 'never', result: 'refused', text: error.text }, options)
          return { result: failure('forbidden', error.reason) }
        }
        throw error
      }
      const barred = this.barred(actor, plan.silent === true || plan.viewerGrant === true)
      if (barred !== undefined) {
        if (barred.status === 'invalid') return { result: barred }
        await this.log(canonical, actor, plan, { kind: 'never', result: 'refused', text: reason(barred.reason.key, { action: canonical }) }, options)
        return { result: barred }
      }
      if (plan.forbid !== undefined) {
        await this.log(canonical, actor, plan, { kind: 'never', result: 'refused', text: plan.forbid }, options)
        return { result: failure('forbidden', plan.forbid) }
      }
      const authority = raised(definition.authority, plan.authority)
      if (authority === 'never') {
        await this.log(canonical, actor, plan, { kind: 'never', result: 'refused', text: reason('act.never', { action: canonical }) }, options)
        return { result: failure('forbidden', reason('act.never', { action: canonical })) }
      }
      const bindings = plan.bindings ?? []
      if (bindings.length > 0 && !options.force) {
        return { result: { ok: false, status: 'in-use', reason: reason('act.in-use', { count: bindings.length }), bindings } }
      }
      const kind: AuthKind = actor.kind === 'agent' && (bindings.length > 0 || plan.sensitive === true) ? 'sensitive' : authority
      let allowedBy = options.approvedBy
      const pend = (managerOnly = false): Promise<ActResult> => {
        const storable = definition.withoutSecrets?.(parsedData)
        const withheld = storable !== undefined && !isDeepStrictEqual(storable, parsedData)
        const stored = withheld ? JSON.parse(JSON.stringify(storable)) as JsonValue : undefined
        return this.pend(canonical, input, stored, actor, plan, options, managerOnly)
      }
      let managerSession = false
      if (actor.kind === 'agent' && definition.managerDecides === true) {
        if (allowedBy === undefined) {
          allowedBy = this.managerPromptingFullSession(actor, options.sessionId)
          if (allowedBy === undefined) return { result: await pend(true) }
          managerSession = true
        }
        if (!this.approvers(actor.spaceId).includes(allowedBy)) return { result: failure('forbidden', reason('act.manager-decides')) }
      } else if (actor.kind === 'agent' && kind === 'sensitive' && allowedBy === undefined) {
        const covered = await definition.preapproval?.(parsedData, actor)
        if (covered !== undefined) allowedBy = covered
        else if (this.isFull(actor, definition, options, canonical, plan)) allowedBy = actor.id
        else return { result: await pend() }
      }
      const outcome = await this.applyPlan(plan)
      if (outcome instanceof WorkspaceActionInvalid) return { result: failure('invalid', outcome.reason) }
      const patches = outcome.patches.map(refPatch)
      const published = [...patches, ...(outcome.effects ?? []).map(refPatch)]
      const inverse = plan.silent === true ? undefined : plan.inverse?.(outcome)
      const storedInverse: StoredInverse | undefined = inverse === undefined
        ? undefined
        : { ...inverse, touched: patches.map(touchedOf) }
      let activityId: ActivityId | undefined
      if (options.record && plan.silent !== true) {
        try {
          activityId = await this.log(canonical, actor, outcome.target === undefined ? plan : { target: outcome.target }, {
            kind, result: 'applied', allowedBy,
            text: managerSession ? { key: plan.text.key, params: { ...plan.text.params, allowedReason: 'manager-full-session' } } : plan.text,
            inverse: storedInverse,
          }, options)
        } catch (error) {
          this.publish(actor.spaceId, undefined, published)
          throw new WorkspaceActivityLost(canonical, error)
        }
      }
      this.publish(actor.spaceId, activityId, published)
      const value = outcome.value
      let finalResult: ActResult
      if (activityId === undefined) {
        finalResult = { ok: true, value, id: ActivityId(''), patches: published }
      } else {
        const undo = inverse === undefined ? undefined : { id: activityId, label: plan.text }
        finalResult = undo === undefined
          ? { ok: true, value, id: activityId, patches: published }
          : { ok: true, value, id: activityId, undo, patches: published }
      }
      if (plan.reads !== true && options.requestId !== undefined && receiptDigest !== undefined && this.ports.receipts !== undefined) {
        try {
          const snapshot = snapshotJsonValue(finalResult)
          await this.ports.receipts.record({
            spaceId: actor.spaceId,
            requestId: options.requestId,
            action: canonical,
            inputDigest: receiptDigest,
            result: (snapshot === undefined ? null : snapshot) as JsonValue,
            createdAt: this.ports.now(),
          })
        } catch (_receiptError: unknown) {
          // Receipt persistence failure does not undo an already committed action.
        }
      }
      return storedInverse === undefined ? { result: finalResult } : { result: finalResult, inverse: storedInverse }
    }

    return lockKeys.length > 0 ? this.mutex.withLocks(lockKeys, runBody) : runBody()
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
  private barred(actor: WorkspaceActor, viewerMay: boolean): ActFailure | undefined {
    if (actor.kind === 'agent') {
      const resident = this.ports.resident(ResidentId(actor.id))
      if (resident === undefined) return failure('invalid', reason('act.unknown-actor'))
      const homeSpace = resident.charter.personaPage.spaceId
      const spaceMatches = homeSpace === actor.spaceId
        || (homeSpace === '$local' && this.approvers(actor.spaceId).length > 0)
        || this.ports.space.listMembers(actor.spaceId).some(row => row.principalId === actor.id && row.status === 'active')
      if (!spaceMatches) return failure('invalid', reason('act.unknown-actor'))
      return resident.state === 'active' ? undefined : failure('forbidden', reason('act.frozen'))
    }
    const member = this.ports.space.listMembers(actor.spaceId).find(row => row.principalId === actor.id && row.status === 'active')
    if (member === undefined) return failure('invalid', reason('act.unknown-actor'))
    return member.role === 'guest' && !viewerMay ? failure('forbidden', reason('act.viewer')) : undefined
  }

  /**
   * Whether the agent may run a sensitive workspace action without asking.
   * `full` (or an explicit Full session) runs without prompting; `ask` always prompts;
   * `auto` approves reversible non-destructive workspace/task/message actions while escalating
   * destructive deletes, binding overrides, workforce mutations, external sends, merges, and spend.
   */
  private isFull(
    actor: WorkspaceActor,
    definition: ActionDefinition<unknown>,
    options?: ExecuteOptions,
    canonicalName?: string,
    plan?: ActionPlan,
  ): boolean {
    const id = ResidentId(actor.id)
    if (this.ports.capped(id)) return false
    if (options?.sessionId !== undefined && this.ports.isSessionFull?.(options.sessionId) === true) return true
    const autonomy = this.ports.resident(id)?.charter.autonomy
    if (autonomy === undefined) return false
    const actionClass: ActionClass = definition.actionClass ?? 'write-domain'
    const mode = resolveDomainAutonomyMode(autonomy)
    if (mode === 'full') return true
    if (mode === 'ask') return false
    if (mode === 'auto') {
      if (AUTO_ESCALATED_CLASSES.has(actionClass)) return false
      if (!(autonomy[actionClass] >= FULL_AUTONOMY_LEVEL)) return false
      if (plan?.sensitive === true || (plan?.bindings?.length ?? 0) > 0) return false
      if (canonicalName !== undefined && DESTRUCTIVE_ACTION_PATTERN.test(canonicalName)) return false
      if (plan !== undefined && plan.inverse === undefined && plan.consequence !== undefined) return false
      return true
    }
    return autonomy[actionClass] >= FULL_AUTONOMY_LEVEL
  }

  /**
   * The manager whose own prompt an agent is working on in a Full Session: that person could run a manager-only action
   * themself, so the agent does not wait. Undefined for any other turn, and for a capped agent.
   */
  private managerPromptingFullSession(actor: WorkspaceActor, sessionId: string | undefined): string | undefined {
    if (sessionId === undefined || this.ports.capped(ResidentId(actor.id))
      || this.ports.isSessionFull?.(sessionId) !== true) return undefined
    const prompter = this.ports.turnPrompter?.(sessionId, actor.spaceId)
    return prompter !== undefined && this.approvers(actor.spaceId).includes(prompter) ? prompter : undefined
  }

  /** Approvers of a Space: its active owners and admins. */
  private approvers(spaceId: string): string[] {
    return this.ports.space.listMembers(spaceId)
      .filter(row => row.status === 'active' && (row.role === 'owner' || row.role === 'admin')).map(row => row.principalId)
  }

  /** English title of a waiting request, for records and for the agent; pages word it from `request` instead. */
  private requestTitle(name: string, plan: ActionPlan, ask: I18nText): string {
    const summary = this.actions.get(name)?.definition.summary?.replace(/\.$/u, '') ?? ask.key
    return `Approval requested: ${summary}${plan.target.label === undefined ? '' : ` (${plan.target.label})`}`
  }

  /** Store a waiting request and post its approval. `storable` replaces an input that holds secret values. */
  private async pend(
    name: string, input: unknown, storable: JsonValue | undefined, actor: WorkspaceActor,
    plan: ActionPlan, options: ExecuteOptions, managerOnly = false,
  ): Promise<ActResult> {
    const to = this.approvers(actor.spaceId)
    if (to.length === 0) return failure('refused', reason('act.no-approver'))
    const ask = plan.ask ?? plan.text
    const requestId = `${managerOnly ? MANAGER_REQUEST_PREFIX : ''}${randomUUID()}`
    const now = this.ports.now()
    const json = jsonInput.safeParse(storable ?? input)
    if (!json.success) return failure('invalid', reason('act.invalid-input', { detail: json.error.message }))
    const record: PendingAction = {
      requestId, spaceId: actor.spaceId, action: name, input: json.data, actor, ask, target: plan.target, force: options.force, at: now,
      ...plan.capability === undefined ? {} : { capability: plan.capability },
      ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
      ...storable === undefined ? {} : { secretsWithheld: true },
    }
    await this.ports.domain.transaction((tx) => { tx.table('pending').put(requestId, record) })
    if (storable !== undefined) this.heldInputs.set(requestId, input)
    let itemId: ApprovalItemId
    try {
      const item = await this.ports.inbox.post({
        kind: 'approval', to, from: { kind: 'agent', resident: ResidentId(actor.id) }, title: this.requestTitle(name, plan, ask),
        body: [ask.key, ...Object.entries(ask.params ?? {}).map(([key, value]) => `${key}: ${String(value)}`),
          ...plan.consequence === undefined ? [] : [plan.consequence.key]].join('\n'),
        basis: { trigger: `${TRIGGER_PREFIX}${requestId}` }, section: WORKSPACE_ACTION_SECTION,
        request: { action: name, text: ask, ...plan.consequence === undefined ? {} : { consequence: plan.consequence } },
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
      this.heldInputs.delete(requestId)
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
    const held = this.heldInputs.get(requestId)
    this.heldInputs.delete(requestId)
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
    if (record.secretsWithheld === true && held === undefined) {
      const text = reason('act.secrets-lost', { action: record.action })
      await this.log(record.action, record.actor, plan, { kind: 'sensitive', result: 'refused', text, itemId }, options)
      return failure('refused', text)
    }
    const input = record.secretsWithheld === true ? held : record.input
    const result = (await this.execute(record.action, input, record.actor, { ...options, approvedBy: decidedBy.principal })).result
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
      if (!unchanged) throw new SpaceStateError('activity/changed-since', `${touch.kind} '${touch.id}' changed since the operation`)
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
      kind: row.kind, result: row.result, source: actor.kind === 'agent' || actor.agentAuthored === true ? 'agent' : 'ui',
      entity: plan.target.label === undefined ? { kind: plan.target.kind, id: plan.target.id } : { ...plan.target },
      text: row.text,
      ...actor.forMember === undefined ? {} : { forMember: actor.forMember },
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

function touchKey(entity: { readonly kind: string; readonly id: string }): string {
  return JSON.stringify([entity.kind, entity.id])
}

/** The steps with each touched entity in its given state; an entity without one keeps the state the step recorded. */
function withTouched(steps: readonly StoredInverse[], states: ReadonlyMap<string, Touched>): StoredInverse[] {
  return steps.map(step => ({ ...step, touched: step.touched.map(touch => states.get(touchKey(touch)) ?? touch) }))
}

/** The steps of a batch with each touched entity as the last of them left it: a step records the state right after itself. */
function atEndOfBatch(steps: readonly StoredInverse[]): StoredInverse[] {
  return withTouched(steps, new Map(steps.flatMap(step => step.touched.map(touch => [touchKey(touch), touch] as const))))
}

function matches(row: TeamActivity, entity: { readonly kind: string; readonly id: string }, filter: ActivityFilter): boolean {
  return (filter.op === undefined || row.action === filter.op)
    && (filter.entityKind === undefined || entity.kind === filter.entityKind)
    && (filter.entityId === undefined || entity.id === filter.entityId)
    && (filter.result === undefined || row.result === filter.result)
    && (filter.actorId === undefined || row.actorId === filter.actorId)
}

function entryOf(
  row: TeamActivity,
  entity: { readonly kind: string; readonly id: string; readonly label?: string },
  isMember: (id: string) => boolean,
): ActivityEntry {
  const source = row.source
  const actorKind = source === 'agent' ? 'agent' : source === 'system' ? 'system' : 'human'
  // `allowedBy` can also name an allowance, so it counts only when it is a member.
  const forMember = actorKind === 'agent'
    ? row.forMember ?? (row.allowedBy !== undefined && isMember(row.allowedBy) ? row.allowedBy : undefined)
    : undefined
  return {
    id: ActivityId(row.id),
    at: Date.parse(row.at),
    actor: {
      kind: actorKind,
      id: row.actorId,
      ...(forMember === undefined ? {} : { forMember }),
    },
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
