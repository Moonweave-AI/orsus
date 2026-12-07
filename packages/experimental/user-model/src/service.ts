/**
 * The user model over `ctx.memory`: items are memory facts in the `user-model` scope, so trust levels, views, and
 * history are memory's own.
 * @module @moonweaveai/cantilune-experimental-user-model/service
 */

import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { conflictPart, type FactId, type MemoryActor, MemoryFact, MemoryService, MemorySource, ResidentId, Trust } from '@moonweaveai/cantilune-experimental-memory'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { assertRule, hoursMatch, normalizeTopic, topicMatches, topicMentioned } from './boundary.ts'
import { UserModelError } from './errors.ts'
import { SCOPE, assertNotSensitive, confirmedStatement, decode, encode, entityOf, inScope, type UserModelRecord } from './record.ts'
import { renderContext } from './render.ts'
import type {
  BoundaryItem, BoundaryMatch, BoundaryQuery, BoundaryRequest, ConfirmRequest, InjectReceipt, InjectRequest, InjectTarget,
  PreferenceItem, PreferenceRequest, RetractRequest, RoutineItem, RoutineRequest, UserModelActor, UserModelItem, UserModelKind,
  UserModelQuery, UserModelService,
} from './types.ts'

declare module '@moonweaveai/cantilune-llm' {
  interface MessageSourceMap {
    /**
     * Personalization context built from the owner's verified user model items and injected with `agent.inject()`.
     * The user model writes every field; readers keep an unknown kind.
     * @persistenceAttribution
     */
    user_model: {
      readonly kind: 'user_model'
      readonly stage: string
      readonly items: readonly FactId[]
    }
  }
}

/** Validated settings of the service. */
export interface UserModelSettings {
  /** Longest preference value, routine description, and boundary reason, in characters. */
  readonly maxTextChars: number
  /** Facts read per memory page. */
  readonly pageSize: number
  /** Lower-case terms that block an inferred routine. */
  readonly sensitiveTerms: readonly string[]
}

/** Collaborators of the service. */
export interface UserModelDeps {
  readonly memory: MemoryService
  readonly clock: Clock
  /** True while the caller runs inside an agent turn, where human-only actions are refused. */
  readonly inAgentTurn: () => boolean
  /** Called after a confirmation is durable. */
  readonly onConfirmed: (resident: ResidentId, item: UserModelItem, principal: string) => void
  /** Called when rereading a resident's boundaries after a durable write failed; the resident's mirror is then unloaded. */
  readonly onMirrorLost: (resident: ResidentId, error: unknown) => void
}

const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/u
const STAGE = /^[\w .-]{1,64}$/u
const KIND_ORDER: readonly UserModelKind[] = ['preference', 'routine', 'boundary']

interface Located {
  readonly fact: MemoryFact
  readonly item: UserModelItem
}

function invalid(message: string): UserModelError {
  return new UserModelError(`user model: ${message}`, 'USER_MODEL_INVALID_REQUEST')
}

function crossed(items: readonly BoundaryItem[], query: BoundaryQuery, at: Date): BoundaryMatch[] {
  const matches: BoundaryMatch[] = []
  for (const item of items) {
    const reason = item.reason === undefined ? {} : { reason: item.reason }
    if (item.rule.kind === 'topics') {
      const { topic, text } = query
      const named = topic !== undefined && topicMatches(item.rule.topics, topic)
      if (named || (text !== undefined && topicMentioned(item.rule.topics, text))) {
        matches.push({ id: item.id, key: item.key, matched: 'topic', ...reason })
      }
    } else if (hoursMatch(item.rule.windows, item.rule.timeZone, at)) {
      matches.push({ id: item.id, key: item.key, matched: 'hours', ...reason })
    }
  }
  return matches
}

/** Implementation of `ctx.userModel`. */
export class UserModelServiceImpl implements UserModelService {
  /** Text last queued per agent, with the count of surface replacements (compaction checkpoints) the Session had then. */
  private readonly lastInjected = new WeakMap<object, { readonly text: string; readonly replacements: number }>()
  private readonly mirror = new Map<ResidentId, readonly BoundaryItem[]>()
  /** Latest refresh per resident; an older read that finishes late does not overwrite a newer one. */
  private readonly tickets = new Map<ResidentId, number>()

  constructor(private readonly deps: UserModelDeps, private readonly settings: UserModelSettings) {}

  async setPreference(request: PreferenceRequest): Promise<PreferenceItem> {
    this.requireHumanOutsideTurn(request.statedBy)
    this.checkKey(request.key)
    this.checkText('preference value', request.value)
    const item = await this.store(request.resident, 'preference', request.key, { scope: SCOPE, kind: 'preference', key: request.key, value: request.value }, 'verified', request.source, request.at)
    return item as PreferenceItem
  }

  async setBoundary(request: BoundaryRequest): Promise<BoundaryItem> {
    this.requireHumanOutsideTurn(request.statedBy)
    this.checkKey(request.key)
    assertRule(request.rule)
    if (request.reason !== undefined) this.checkText('boundary reason', request.reason)
    const record: UserModelRecord = {
      scope: SCOPE, kind: 'boundary', key: request.key, rule: request.rule, ...request.reason === undefined ? {} : { reason: request.reason },
    }
    const item = await this.store(request.resident, 'boundary', request.key, record, 'verified', request.source, request.at)
    await this.afterWrite(request.resident)
    return item as BoundaryItem
  }

  async inferRoutine(request: RoutineRequest): Promise<RoutineItem> {
    this.checkKey(request.key)
    this.checkText('routine description', request.description)
    assertNotSensitive([request.key, request.description], this.settings.sensitiveTerms)
    const record: UserModelRecord = {
      scope: SCOPE, kind: 'routine', key: request.key, category: request.category, origin: request.origin, description: request.description,
    }
    return await this.store(request.resident, 'routine', request.key, record, 'untrusted', request.source, request.at) as RoutineItem
  }

  async confirm(request: ConfirmRequest): Promise<UserModelItem> {
    const principal = this.requireHumanOutsideTurn(request.actor)
    const found = await this.locate(request.resident, request.item)
    if (found.item.trust === 'verified') return found.item
    if (found.fact.invalidAt !== undefined) {
      throw invalid(`item ${request.item} has a scheduled end, so it cannot be confirmed; let it expire or retract it`)
    }
    const at = this.instant(request.at)
    const effectiveAt = at.getTime() < found.fact.validFrom.getTime() ? found.fact.validFrom : at
    const statement = confirmedStatement(found.fact, principal)
    const source = request.confirmation ?? found.fact.source
    const id = await this.deps.memory.remember({
      resident: request.resident, statement, entities: found.fact.entities, entity: entityOf(found.item.kind), predicate: found.item.key,
      validFrom: effectiveAt, source, trust: 'verified', supersedes: found.fact.id,
    })
    const item = decode({ ...found.fact, id, statement, validFrom: effectiveAt, source, trust: 'verified' })
    await this.afterWrite(request.resident)
    this.deps.onConfirmed(request.resident, item, principal)
    return item
  }

  async retract(request: RetractRequest): Promise<void> {
    const found = await this.locate(request.resident, request.item)
    const memoryActor = this.retractActor(request, found.item.trust)
    await this.deps.memory.correctFact(request.resident, request.item, this.instant(request.at), request.reason, memoryActor)
    await this.afterWrite(request.resident)
  }

  async list(resident: ResidentId, query: UserModelQuery = {}): Promise<readonly UserModelItem[]> {
    const located = await this.scan(resident)
    return located.map(entry => entry.item).filter(item => query.kind === undefined || item.kind === query.kind)
  }

  async checkBoundaries(resident: ResidentId, query: BoundaryQuery): Promise<readonly BoundaryMatch[]> {
    const topic = query.topic
    if (topic !== undefined && normalizeTopic(topic) === '') throw invalid('the topic is blank')
    const at = this.instant(query.at)
    return crossed(await this.boundariesOf(resident), query, at)
  }

  /**
   * Reread a resident's boundaries into the synchronous mirror that {@link boundariesNow} answers from.
   * @param resident - whose boundaries.
   * @returns after the mirror holds the stored boundaries.
   * @throws {UserModelError} `USER_MODEL_CORRUPT` when a stored item does not parse; memory errors pass through. A failed
   * reread unloads the resident's mirror, so {@link boundariesNow} fails until a reread succeeds.
   */
  async refreshBoundaries(resident: ResidentId): Promise<void> {
    const ticket = (this.tickets.get(resident) ?? 0) + 1
    this.tickets.set(resident, ticket)
    let items: readonly BoundaryItem[]
    try {
      items = await this.boundariesOf(resident)
    } catch (error: unknown) {
      if (this.tickets.get(resident) === ticket) this.mirror.delete(resident)
      throw error
    }
    if (this.tickets.get(resident) === ticket) this.mirror.set(resident, items)
  }

  /**
   * Answer a boundary query from the mirror without reading memory, for callers that cannot wait.
   * @param resident - whose boundaries.
   * @param query - topic, text, and instant of the interruption.
   * @returns every crossed boundary.
   * @throws {UserModelError} `USER_MODEL_NOT_FOUND` when the resident's mirror is not loaded: never loaded, or unloaded by a failed reread.
   */
  boundariesNow(resident: ResidentId, query: BoundaryQuery): readonly BoundaryMatch[] {
    const items = this.mirror.get(resident)
    if (items === undefined) {
      throw new UserModelError(`user model: the boundaries of resident "${resident}" are not loaded`, 'USER_MODEL_NOT_FOUND')
    }
    return crossed(items, query, this.instant(query.at))
  }

  async inject(agent: InjectTarget, request: InjectRequest): Promise<InjectReceipt> {
    if (!STAGE.test(request.stage)) throw invalid(`stage '${request.stage}' must be 1 to 64 word characters, spaces, dots, or hyphens`)
    const verified = (await this.list(request.resident)).filter(item => item.trust === 'verified')
    const text = renderContext(verified, request.stage)
    if (text === undefined) return { injected: false, skipped: 'empty', items: [] }
    const items = verified.map(item => item.id)
    const replacements = agent.session.surface.replaceGeneration
    const last = this.lastInjected.get(agent)
    if (last?.text === text && last.replacements === replacements) return { injected: false, skipped: 'unchanged', items }
    agent.inject(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'user_model', stage: request.stage, items },
    }))
    this.lastInjected.set(agent, { text, replacements })
    return { injected: true, items, text }
  }

  /** Refresh the mirror after a durable write; a failed reread must not report the stored write as failed. */
  private async afterWrite(resident: ResidentId): Promise<void> {
    try {
      await this.refreshBoundaries(resident)
    } catch (error: unknown) {
      this.deps.onMirrorLost(resident, error)
    }
  }

  private async boundariesOf(resident: ResidentId): Promise<readonly BoundaryItem[]> {
    return (await this.list(resident, { kind: 'boundary' })).filter((item): item is BoundaryItem => item.kind === 'boundary')
  }

  private checkKey(key: string): void {
    if (!KEY.test(key)) throw invalid(`key '${key}' must match ${KEY.source}`)
  }

  private checkText(label: string, text: string): void {
    if (text.trim() === '' || text.length > this.settings.maxTextChars) {
      throw invalid(`the ${label} must hold 1 to ${this.settings.maxTextChars} characters`)
    }
  }

  private instant(at: Date | undefined): Date {
    const value = at ?? this.deps.clock.now()
    if (Number.isNaN(value.getTime())) throw invalid('the time is an invalid date')
    return value
  }

  private requireHumanOutsideTurn(actor: UserModelActor): string {
    if (actor.kind !== 'human' || actor.principal.trim() === '') {
      throw new UserModelError('user model: only a human principal may state, confirm, or retract items', 'USER_MODEL_HUMAN_ONLY')
    }
    if (this.deps.inAgentTurn()) {
      throw new UserModelError('user model: a call made inside an agent turn cannot act as a human', 'USER_MODEL_HUMAN_ONLY')
    }
    return actor.principal
  }

  private retractActor(request: RetractRequest, trust: Trust): MemoryActor {
    if (request.actor.kind === 'agent' && request.actor.resident === request.resident && trust === 'untrusted') {
      return { kind: 'agent', resident: request.resident }
    }
    return { kind: 'human', principal: this.requireHumanOutsideTurn(request.actor) }
  }

  private async store(
    resident: ResidentId, kind: UserModelKind, key: string, record: UserModelRecord, trust: Trust,
    source: MemorySource, at: Date | undefined,
  ): Promise<UserModelItem> {
    const validFrom = this.instant(at)
    const statement = encode(record)
    const same = (await this.scan(resident)).find(({ fact }) => fact.entity === entityOf(kind) && fact.predicate === key
      && fact.trust === trust && conflictPart(fact.statement) === conflictPart(statement))
    if (same !== undefined) return same.item
    const entities = [SCOPE, entityOf(kind)]
    const id = await this.deps.memory.remember({
      resident, statement, entities, entity: entityOf(kind), predicate: key, validFrom, source, trust,
    })
    return decode({ id, statement, entities, entity: entityOf(kind), predicate: key, validFrom, source, trust })
  }

  private async locate(resident: ResidentId, id: FactId): Promise<Located> {
    const found = (await this.scan(resident)).find(entry => entry.fact.id === id)
    if (found === undefined) {
      throw new UserModelError(`user model: item ${id} for resident "${resident}" is missing, belongs to another resident, or is no longer current`, 'USER_MODEL_NOT_FOUND')
    }
    return found
  }

  private async scan(resident: ResidentId): Promise<readonly Located[]> {
    const found: Located[] = []
    let after: FactId | undefined
    for (;;) {
      const page = await this.deps.memory.listCurrent(resident, { limit: this.settings.pageSize, ...after === undefined ? {} : { after } })
      for (const fact of page.items) {
        if (inScope(fact)) found.push({ fact, item: decode(fact) })
      }
      if (page.next === undefined) break
      after = page.next
    }
    return found.sort((left, right) => KIND_ORDER.indexOf(left.item.kind) - KIND_ORDER.indexOf(right.item.kind)
      || left.item.key.localeCompare(right.item.key) || left.item.id.localeCompare(right.item.id))
  }
}
