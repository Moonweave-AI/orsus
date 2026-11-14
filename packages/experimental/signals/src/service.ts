/**
 * Provider of `ctx.signals`. Feed, message, webhook, Space, and A2A drafts
 * are stored in domain `signal` and clustered into domain `signal_story`.
 * The two domains commit separately. `recover()` attaches a signal whose story
 * write did not finish.
 * @module @moonweaveai/dsh-experimental-signals/service
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { TriggerEventId, type DutyService } from '@moonweaveai/dsh-experimental-duty'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import {
  adaptA2a, adaptFeed, adaptMessage, adaptSpace, adaptWebhook, messageAllowed,
} from './adapt.ts'
import { selectStory } from './cluster.ts'
import type { ClusterConfig } from './cluster.ts'
import {
  SignalsAttachFailed, SignalsClosed, SignalsInvalid, SignalsNotFound, SignalsNotPermitted,
} from './errors.ts'
import { blendEmbeddings, frameUntrusted, normalizeEntities, weakerTrust } from './normalize.ts'
import type { NormalizeLimits } from './normalize.ts'
import { computeScore } from './score.ts'
import type { signalDomainSpec, storyDomainSpec } from './schema.ts'
import { dutyKey, scanSubscriptions, subscriptionMatches } from './subscribe.ts'
import { SignalId, StoryId } from './types.ts'
import type {
  A2aSignalInput, FeedSignalInput, IngestResult, MessageSignalInput, RouteFailure, RouteReceipt,
  RouteResult, ScoreContext, ScoreDescription, SignalDraft, SignalRecord, SignalsService, SignalStory,
  SpaceSignalInput, StoredScore, WebhookSignalInput,
} from './types.ts'

/** Domain the engine holds open for signals. The caller closes it after {@link SignalsEngine.close}. */
export type SignalDomain = Domain<typeof signalDomainSpec>

/** Domain the engine holds open for stories. The caller closes it after {@link SignalsEngine.close}. */
export type StoryDomain = Domain<typeof storyDomainSpec>

/** Clock, id source, duty and resident ports, and the validated tunables. */
export interface SignalsEngineOptions {
  readonly clock: Clock
  /** Mints raw id text. Blank text is rejected before a write. Values must be unique. */
  readonly ids: () => string
  readonly duties: Pick<DutyService, 'deliver'>
  readonly residents: Pick<ResidentService, 'list'>
  readonly limits: NormalizeLimits
  readonly storyWindowMs: number
  readonly noveltyWindowMs: number
  readonly relevanceThreshold: number
  readonly entityOverlapMin: number
  readonly embeddingSimilarityMin: number
  readonly maxSignalsPerStory: number
  /** Maximum records from one source in a story. */
  readonly maxSignalsPerSource: number
  /** Maximum retained stories; oldest stories are evicted with their signals. */
  readonly maxStories: number
  /** Maximum stored signals, including unattached records. */
  readonly maxSignals: number
  readonly defaultCredibility: number
  readonly sourceCredibility: readonly { readonly source: string; readonly weight: number }[]
  /**
   * Receives a subscription the pipeline will not use.
   * @param error - the reason that duty was skipped.
   */
  readonly report: (error: unknown) => void
}

/** Stores signals and stories, scores them, and delivers one trigger per watch duty. */
export class SignalsEngine implements SignalsService {
  private readonly deferredTimers = new Map<StoryId, { timer: TimerHandle; until: number }>()
  private closed = false
  private shutdown: Promise<void> | undefined
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * @param signalDomain - open signal domain.
   * @param storyDomain - open signal_story domain.
   * @param options - clock, ports, and tunables.
   */
  constructor(
    private readonly signalDomain: SignalDomain,
    private readonly storyDomain: StoryDomain,
    private readonly options: SignalsEngineOptions,
  ) {}

  /** @inheritDoc */
  ingestFeed(input: FeedSignalInput, context?: ScoreContext): Promise<IngestResult> {
    return this.enqueue(() => this.accept(adaptFeed(input, this.options.limits, this.now()), this.texts(context)))
  }

  /** @inheritDoc */
  ingestMessage(input: MessageSignalInput, context?: ScoreContext): Promise<IngestResult> {
    return this.enqueue(() => {
      if (!messageAllowed(input, this.options.residents.list())) {
        throw new SignalsNotPermitted(input.accountId, input.conversationId)
      }
      return this.accept(adaptMessage(input, this.options.limits, this.now()), this.texts(context))
    })
  }

  /** @inheritDoc */
  ingestWebhook(input: WebhookSignalInput, context?: ScoreContext): Promise<IngestResult> {
    return this.enqueue(() => this.accept(adaptWebhook(input, this.options.limits, this.now()), this.texts(context)))
  }

  /** @inheritDoc */
  ingestSpace(input: SpaceSignalInput, context?: ScoreContext): Promise<IngestResult> {
    return this.enqueue(() => this.accept(adaptSpace(input, this.options.limits, this.now()), this.texts(context)))
  }

  /** @inheritDoc */
  ingestA2a(input: A2aSignalInput, context?: ScoreContext): Promise<IngestResult> {
    return this.enqueue(() => this.accept(adaptA2a(input, this.options.limits, this.now()), this.texts(context)))
  }

  /** @inheritDoc */
  signal(id: SignalId): SignalRecord | undefined {
    this.assertOpen()
    return this.signalDomain.table('records').get(id)
  }

  /** @inheritDoc */
  signals(): readonly SignalRecord[] {
    this.assertOpen()
    return [...this.signalDomain.table('records').entries()]
      .map(([, record]) => record)
      .sort((left, right) => left.publishedAt - right.publishedAt || left.id.localeCompare(right.id))
  }

  /** @inheritDoc */
  story(id: StoryId): SignalStory | undefined {
    this.assertOpen()
    return this.storyDomain.table('records').get(id)
  }

  /** @inheritDoc */
  stories(): readonly SignalStory[] {
    this.assertOpen()
    return this.storyList()
  }

  /** @inheritDoc */
  route(id: StoryId, descriptions: readonly ScoreDescription[] = []): Promise<RouteResult> {
    return this.enqueue(async () => {
      const texts = this.texts({ descriptions })
      const story = this.storyDomain.table('records').get(id)
      if (story === undefined) throw new SignalsNotFound(id)
      const routed = await this.routeStory(story, texts)
      return { story: routed.story, score: routed.score, routed: routed.routed, routeFailures: routed.routeFailures }
    })
  }

  /** @inheritDoc */
  recover(): Promise<number> {
    return this.enqueue(async () => {
      await this.prune()
      let attached = 0
      for (const [, signal] of [...this.signalDomain.table('records').entries()]) {
        if (this.storyContaining(signal.id) !== undefined) continue
        await this.attachExisting(signal, [])
        attached += 1
      }
      for (const story of this.storyList()) await this.routeStory(story, [], true)
      return attached
    })
  }

  /** @inheritDoc */
  close(): Promise<void> {
    if (this.shutdown !== undefined) return this.shutdown
    this.closed = true
    for (const { timer } of this.deferredTimers.values()) this.options.clock.clearTimeout(timer)
    this.deferredTimers.clear()
    this.shutdown = this.tail.then(() => undefined)
    return this.shutdown
  }

  private enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(() => {
      if (this.closed) throw new SignalsClosed()
      return work()
    })
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private assertOpen(): void {
    if (this.closed) throw new SignalsClosed()
  }

  private async accept(draft: SignalDraft, descriptions: readonly ScoreDescription[]): Promise<IngestResult> {
    await this.prune()
    draft = { ...draft, publishedAt: Math.max(0, this.now() - this.options.storyWindowMs, Math.min(this.now(), draft.publishedAt)) }
    const existing = this.signalDomain.table('dedupe').get(draft.dedupeKey)
    if (existing !== undefined) return this.finishExisting(existing.signalId, descriptions)
    await this.prune(this.options.maxStories, 1)
    const signalId = SignalId(this.mint('sig-'))
    if (this.signalDomain.table('records').get(signalId) !== undefined) {
      throw new SignalsInvalid(`id '${signalId}' is already a signal`)
    }
    const match = selectStory(draft, this.compatibleStories(draft), this.clusterConfig())
    if (match !== undefined && (match.signals.length >= this.options.maxSignalsPerStory
      || this.sourceCount(match, draft.source) >= this.options.maxSignalsPerSource)) {
      const story = await this.bumpOverflow(match.id)
      return { story, disposition: 'suppressed', score: story.score, routed: [], routeFailures: [] }
    }
    if (match === undefined) await this.prune(this.options.maxStories - 1)
    const storyId = this.storyIdFor(match)
    const record: SignalRecord = { ...draft, id: signalId, receivedAt: this.now() }
    await this.signalDomain.transaction((tx) => {
      tx.table('records').put(record.id, record)
      tx.table('dedupe').put(record.dedupeKey, { signalId: record.id })
    })
    try {
      return await this.attach(
        record, storyId, match !== undefined, descriptions, match === undefined ? 'created' : 'clustered',
      )
    } catch (error) {
      throw new SignalsAttachFailed(record.id, failureText(error), error instanceof Error ? error : undefined)
    }
  }

  private async finishExisting(signalId: SignalId, descriptions: readonly ScoreDescription[]): Promise<IngestResult> {
    const signal = this.signalDomain.table('records').get(signalId)
    if (signal === undefined) throw new SignalsInvalid(`dedupe entry '${signalId}' has no signal`)
    const story = this.storyContaining(signal.id)
    if (story !== undefined) {
      const result = await this.routeStory(story, descriptions, descriptions.length === 0)
      return { signal, ...result, disposition: 'duplicate' }
    }
    return this.attachExisting(signal, descriptions)
  }

  private async attachExisting(signal: SignalRecord, descriptions: readonly ScoreDescription[]): Promise<IngestResult> {
    const match = selectStory(signal, this.compatibleStories(signal), this.clusterConfig())
    if (match !== undefined && (match.signals.length >= this.options.maxSignalsPerStory
      || this.sourceCount(match, signal.source) >= this.options.maxSignalsPerSource)) {
      const story = await this.bumpOverflow(match.id)
      await this.signalDomain.transaction((tx) => {
        tx.table('records').delete(signal.id)
        tx.table('dedupe').delete(signal.dedupeKey)
      })
      return { story, disposition: 'suppressed', score: story.score, routed: [], routeFailures: [] }
    }
    if (match === undefined) await this.prune(this.options.maxStories - 1)
    return this.attach(signal, this.storyIdFor(match), match !== undefined, descriptions, 'clustered')
  }

  private storyIdFor(match: SignalStory | undefined): StoryId {
    if (match !== undefined) return match.id
    const storyId = StoryId(this.mint('story-'))
    if (this.storyDomain.table('records').get(storyId) !== undefined) {
      throw new SignalsInvalid(`id '${storyId}' is already a story`)
    }
    return storyId
  }

  private async attach(
    record: SignalRecord,
    storyId: StoryId,
    joined: boolean,
    descriptions: readonly ScoreDescription[],
    disposition: 'created' | 'clustered',
  ): Promise<IngestResult> {
    const current = joined ? this.storyDomain.table('records').get(storyId) : undefined
    /* v8 ignore next -- membership was chosen from stories read on this serial turn */
    if (joined && current === undefined) throw new SignalsInvalid(`story '${storyId}' is no longer stored`)
    const story = current === undefined
      ? this.createdStory(storyId, record, descriptions)
      : this.joinedStory(current, record, descriptions)
    const saved = await this.putStory(story)
    const routed = await this.routeStory(saved, descriptions)
    return {
      signal: record,
      story: routed.story,
      disposition,
      score: routed.score,
      routed: routed.routed,
      routeFailures: routed.routeFailures,
    }
  }

  private createdStory(id: StoryId, record: SignalRecord, descriptions: readonly ScoreDescription[]): SignalStory {
    return {
      id,
      title: record.title,
      signals: [record.id],
      firstSeen: record.publishedAt,
      lastSeen: record.publishedAt,
      anchorEntities: record.entities,
      entities: record.entities,
      embedding: [...record.embedding],
      embeddingCount: 1,
      overflow: 0,
      trust: record.trust,
      sources: [record.source],
      score: this.scoreFor(id, record.embedding, [record.source], descriptions),
      routedDuties: [],
    }
  }

  private joinedStory(current: SignalStory, record: SignalRecord, descriptions: readonly ScoreDescription[]): SignalStory {
    const embedding = blendEmbeddings(current.embedding, current.embeddingCount, record.embedding)
    const sources = current.sources.includes(record.source) ? current.sources : [...current.sources, record.source]
    return {
      ...current,
      signals: [...current.signals, record.id],
      firstSeen: Math.min(current.firstSeen, record.publishedAt),
      lastSeen: Math.max(current.lastSeen, record.publishedAt),
      entities: normalizeEntities([...current.entities, ...record.entities], this.options.limits.maxEntities),
      embedding,
      embeddingCount: current.embeddingCount + 1,
      trust: weakerTrust(current.trust, record.trust),
      sources,
      score: this.scoreFor(current.id, embedding, sources, descriptions),
    }
  }

  private async routeStory(
    story: SignalStory, descriptions: readonly ScoreDescription[], preserveScore = false,
  ): Promise<RouteResult> {
    const score = preserveScore ? story.score : this.scoreFor(story.id, story.embedding, story.sources, descriptions)
    let saved = await this.putStory({ ...story, score })
    const scan = scanSubscriptions(this.options.residents.list())
    for (const item of scan.invalid) {
      this.options.report(new Error(
        `Signal subscription on duty '${item.dutyId}' for resident '${item.residentId}' was ignored: ${item.reason}.`,
      ))
    }
    if (score.relevance < this.options.relevanceThreshold) {
      return { story: saved, score, routed: [], routeFailures: [] }
    }
    const text = this.brief(saved)
    const selected = new Set<string>()
    const fresh = scan.subscriptions.filter((subscription) => {
      const key = dutyKey(subscription.residentId, subscription.dutyId)
      if (selected.has(key) || saved.routedDuties.includes(key)
        || !this.canReadStory(subscription.residentId, saved)
        || !subscriptionMatches(subscription, saved.entities, score.matchedDescriptionIds)) return false
      selected.add(key)
      return true
    })
    if (fresh.length === 0) return { story: saved, score, routed: [], routeFailures: [] }
    const routed: RouteReceipt[] = []
    const routeFailures: RouteFailure[] = []
    for (const subscription of fresh) {
      const eventId = this.mint('evt-')
      const key = dutyKey(subscription.residentId, subscription.dutyId)
      // Reserve before the external effect: an interrupted or rejected promise has an unknown delivery outcome.
      saved = await this.putStory({ ...saved, routedDuties: [...saved.routedDuties, key] })
      try {
        const decision = await this.options.duties.deliver({
          id: TriggerEventId(eventId),
          kind: 'signal',
          origin: { source: 'signals', ref: saved.id },
          trust: saved.trust,
          dedupeKey: `signal:${saved.id}:${dutyKey(subscription.residentId, subscription.dutyId)}`,
          occurredAt: new Date(saved.lastSeen),
          payload: [{ type: 'text', text }],
          targets: [subscription.residentId],
          targetDutyId: subscription.dutyId,
          topicHint: saved.id,
        }, { deferredRedelivery: 'caller' })
        if ((decision.decision !== 'activated' && decision.decision !== 'coalesced')
          || decision.residentId !== subscription.residentId || decision.dutyId !== subscription.dutyId) {
          saved = await this.putStory({ ...saved, routedDuties: saved.routedDuties.filter(item => item !== key) })
          if (decision.decision === 'deferred'
            && decision.residentId === subscription.residentId && decision.dutyId === subscription.dutyId) {
            this.scheduleDeferred(saved.id, decision.until)
          }
        }
        routed.push({
          residentId: subscription.residentId,
          dutyId: subscription.dutyId,
          eventId,
          decision: decision.decision,
        })
      } catch (error) {
        routeFailures.push({
          residentId: subscription.residentId,
          dutyId: subscription.dutyId,
          message: `Delivery outcome unknown; automatic retry suppressed: ${failureText(error)}`,
        })
      }
    }
    return { story: saved, score, routed, routeFailures }
  }

  private scheduleDeferred(id: StoryId, until: Date): void {
    if (this.closed) return
    const previous = this.deferredTimers.get(id)
    if (previous !== undefined) {
      if (previous.until <= until.getTime()) return
      this.options.clock.clearTimeout(previous.timer)
    }
    const timer = this.options.clock.setTimeout(() => {
      this.deferredTimers.delete(id)
      void this.enqueue(async () => {
        const story = this.storyDomain.table('records').get(id)
        if (story === undefined) return
        const result = await this.routeStory(story, [], true)
        for (const failure of result.routeFailures) this.options.report(new SignalsInvalid(failure.message))
      }).catch((error: unknown) => { this.options.report(error) })
    }, Math.max(0, until.getTime() - this.now()))
    this.deferredTimers.set(id, { timer, until: until.getTime() })
  }

  private brief(story: SignalStory): string {
    const primaryId = story.signals[0]
    if (primaryId === undefined) throw new SignalsInvalid(`story '${story.id}' has no signals`)
    const primary = this.signalDomain.table('records').get(primaryId)
    if (primary === undefined) throw new SignalsInvalid(`story '${story.id}' names missing signal '${primaryId}'`)
    return frameUntrusted(
      { source: primary.source, trust: story.trust, id: story.id },
      story.title,
      `${primary.body} entities: ${story.entities.join(', ')}`,
      this.options.limits.maxBodyChars,
    )
  }

  private scoreFor(
    selfId: StoryId,
    embedding: readonly number[],
    sources: readonly string[],
    descriptions: readonly ScoreDescription[],
  ): StoredScore {
    return computeScore({
      embedding,
      sources,
      selfId,
      neighbors: this.storyList().map(story => ({
        id: story.id, embedding: story.embedding, lastSeen: story.lastSeen,
      })),
      descriptions: descriptions.map(item => ({ id: item.id.trim(), text: item.text })),
      now: this.now(),
      noveltyWindowMs: this.options.noveltyWindowMs,
      dimensions: this.options.limits.embeddingDimensions,
      similarityMin: this.options.embeddingSimilarityMin,
      credibilityOf: source => this.credibility(source),
    })
  }

  private sourceCount(story: SignalStory, source: string): number {
    return story.signals.filter(id => this.signalDomain.table('records').get(id)?.source === source).length
  }

  private compatibleStories(signal: SignalDraft): SignalStory[] {
    return this.storyList().filter(story => story.signals.every((id) => {
      const member = this.signalDomain.table('records').get(id)
      return member !== undefined && JSON.stringify(member.messageScope) === JSON.stringify(signal.messageScope)
        && member.source.startsWith('messages:') === signal.source.startsWith('messages:')
    }))
  }

  private canReadStory(residentId: string, story: SignalStory): boolean {
    return story.signals.every((id) => {
      const signal = this.signalDomain.table('records').get(id)
      if (signal === undefined) return false
      if (!signal.source.startsWith('messages:')) return true
      if (signal.messageScope === undefined) return false
      return messageAllowed(signal.messageScope, this.options.residents.list().filter(item => item.id === residentId))
    })
  }

  private async prune(cap = this.options.maxStories, reserveSignals = 0): Promise<void> {
    const cutoff = this.now() - Math.max(this.options.storyWindowMs, this.options.noveltyWindowMs)
    const stories = this.storyList()
    const keep = stories.filter(story => story.lastSeen >= cutoff).slice(-Math.max(1, cap))
    const retained = cap === 0 ? [] : keep
    let memberCount = retained.reduce((count, story) => count + story.signals.length, 0)
    let evicted = 0
    for (const story of retained) {
      if (memberCount + reserveSignals <= this.options.maxSignals) break
      memberCount -= story.signals.length
      evicted += 1
    }
    retained.splice(0, evicted)
    const ids = new Set(retained.map(story => story.id))
    const removedSignals = new Set<SignalId>()
    if (stories.some(story => !ids.has(story.id))) await this.storyDomain.transaction((tx) => {
      for (const story of stories) {
        if (ids.has(story.id)) continue
        tx.table('records').delete(story.id)
        for (const id of story.signals) removedSignals.add(id)
      }
    })
    const records = [...this.signalDomain.table('records').entries()]
    const attached = new Set(retained.flatMap(story => story.signals))
    const orphans = records.filter(([id]) => !attached.has(id) && !removedSignals.has(id))
    const orphanCap = Math.min(this.options.maxStories, this.options.maxSignals - memberCount - reserveSignals)
    const excess = new Set(orphans.slice(0, Math.max(0, orphans.length - orphanCap)).map(([id]) => id))
    if (removedSignals.size > 0 || excess.size > 0
      || orphans.some(([, signal]) => signal.receivedAt < cutoff)) await this.signalDomain.transaction((tx) => {
      for (const [id, signal] of records) {
        if (attached.has(id) || (!removedSignals.has(id) && !excess.has(id) && signal.receivedAt >= cutoff)) continue
        tx.table('records').delete(id)
        tx.table('dedupe').delete(signal.dedupeKey)
      }
    })
  }

  private credibility(source: string): number {
    const row = this.options.sourceCredibility.find(item => item.source === source)
    return row === undefined ? this.options.defaultCredibility : row.weight
  }

  private putStory(story: SignalStory): Promise<SignalStory> {
    return this.storyDomain.transaction((tx) => {
      tx.table('records').put(story.id, story)
      return story
    })
  }

  private bumpOverflow(id: StoryId): Promise<SignalStory> {
    return this.storyDomain.transaction((tx) => {
      const current = tx.table('records').get(id)
      /* v8 ignore next -- the story was selected on this serial turn */
      if (current === undefined) throw new SignalsNotFound(id)
      const next = { ...current, overflow: current.overflow + 1 }
      tx.table('records').put(id, next)
      return next
    })
  }

  private storyContaining(signalId: SignalId): SignalStory | undefined {
    for (const [, story] of this.storyDomain.table('records').entries()) {
      if (story.signals.includes(signalId)) return story
    }
    return undefined
  }

  private storyList(): SignalStory[] {
    return [...this.storyDomain.table('records').entries()]
      .map(([, story]) => story)
      .sort((left, right) => left.firstSeen - right.firstSeen || left.id.localeCompare(right.id))
  }

  private clusterConfig(): ClusterConfig {
    return {
      windowMs: this.options.storyWindowMs,
      entityOverlapMin: this.options.entityOverlapMin,
      embeddingSimilarityMin: this.options.embeddingSimilarityMin,
    }
  }

  private texts(context: ScoreContext | undefined): ScoreDescription[] {
    const descriptions = context?.descriptions ?? []
    for (const item of descriptions) {
      if (item.id.trim() === '') throw new SignalsInvalid('a score description id is blank')
      if (item.text.trim() === '') throw new SignalsInvalid('a score description text is blank')
    }
    return [...descriptions]
  }

  private now(): number {
    const time = this.options.clock.now().getTime()
    if (!Number.isSafeInteger(time) || time < 0) throw new SignalsInvalid('clock returned a time the pipeline cannot store')
    return time
  }

  private mint(prefix: string): string {
    const raw = this.options.ids().trim()
    if (raw.length === 0) throw new SignalsInvalid('id source returned a blank id')
    return `${prefix}${raw}`
  }
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : 'story write failed'
}
