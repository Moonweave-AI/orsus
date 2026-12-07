/**
 * The literature funnel service: watch polling, scoring, notification, digest, extraction, and indexing.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/service
 */

import { ContentHash, EvidenceActorId, type ClaimId, type EvidenceService, type SourceInput } from '@moonweaveai/cantilune-experimental-evidence'
import type { InterventionService } from '@moonweaveai/cantilune-experimental-intervention'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { UserModelService } from '@moonweaveai/cantilune-experimental-user-model'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { normalizeWatchSpec, watchIdFor, type LiteratureSpec } from './config.ts'
import type { LiteratureDatabase } from './database.ts'
import { LiteratureError, failureCode } from './errors.ts'
import { extractPaper, type ExtractionPorts } from './extract.ts'
import { rowKey, type LiteratureWatchId, type PaperKey } from './ids.ts'
import { pollWatch, type PollPorts } from './poll.ts'
import { scoreCandidate, takeawayOf, words, type ScoringTerm } from './score.ts'
import type { LiteratureDomain } from './schema.ts'
import type {
  Candidate, CampaignInterest, CampaignInterestSource, IndexState, LiteratureService, PaperAnalyzer, PaperFilter, PaperRecord,
  PollReport, ClaimOriginSource, WatchRecord, WatchRequest,
} from './types.ts'

const NOTIFY_TITLE_CHARS = 120
const NOTIFY_EVIDENCE_CHARS = 300
const DEFAULT_PAPER_LIMIT = 50

/** Everything the service needs, passed explicitly by the plugin or a test. */
export interface LiteratureServiceOptions extends Omit<PollPorts, 'scholar'>, Omit<ExtractionPorts, 'scholar'> {
  /** Scholarly sources, archives, and open-access lookups. */
  readonly scholar: PollPorts['scholar'] & ExtractionPorts['scholar']
  /** Validated settings. */
  readonly spec: LiteratureSpec
  /** Time source for poll spacing and timestamps. */
  readonly clock: Clock
  /** Opened `literature_watch` domain. */
  readonly domain: LiteratureDomain
  /** Claim ledger. */
  readonly evidence: Pick<EvidenceService, 'addSource' | 'addClaim'>
  /** Notification policy. */
  readonly intervention: Pick<InterventionService, 'notify'>
  /** Owner interests. */
  readonly userModel: Pick<UserModelService, 'list'>
  /** Space literature database writer. */
  readonly database: LiteratureDatabase
  /** Field and claim derivation. */
  readonly analyzer: PaperAnalyzer
  /** Session that claims cite. */
  readonly claimOrigin: ClaimOriginSource
}

/** Implementation of {@link LiteratureService}. */
export class LiteratureServiceImpl implements LiteratureService {
  private readonly campaignSources = new Set<CampaignInterestSource>()
  private readonly polling = new Map<string, Promise<PollReport>>()
  private readonly indexing = new Map<string, InFlightIndex>()
  private readonly activeIndexWork = new Set<Promise<unknown>>()
  private readonly disposal = new AbortController()
  private closed = false

  /** @param options - ports, settings, and storage. */
  constructor(private readonly options: LiteratureServiceOptions) {}

  registerCampaigns(source: CampaignInterestSource): () => void {
    this.campaignSources.add(source)
    return () => { this.campaignSources.delete(source) }
  }

  /**
   * Abort work in flight and refuse later calls.
   * @returns after every call in flight has settled.
   */
  async dispose(): Promise<void> {
    this.closed = true
    this.disposal.abort(new LiteratureError('the literature service was disposed', 'LITERATURE_CLOSED'))
    await Promise.allSettled([...this.polling.values(), ...this.activeIndexWork])
  }

  private assertOpen(): void {
    if (this.closed) throw new LiteratureError('the literature service was disposed', 'LITERATURE_CLOSED')
  }

  async addWatch(request: WatchRequest): Promise<WatchRecord> {
    this.assertOpen()
    const { spec } = this.options
    const checked = this.checked(request)
    const id = watchIdFor({ campaign: request.campaign, spec: checked })
    const key = rowKey(request.resident, id)
    const table = this.options.domain.table('watches')
    const stored = table.get(key)
    if (stored !== undefined) return stored
    if (this.watches(request.resident).length >= spec.maxWatchesPerResident) {
      throw new LiteratureError(`a resident may hold at most ${spec.maxWatchesPerResident} watches`, 'LITERATURE_INPUT_INVALID')
    }
    const record: WatchRecord = {
      id, resident: request.resident, spec: checked, createdAt: this.options.clock.now().getTime(),
      ...request.campaign === undefined ? {} : { campaign: request.campaign },
    }
    await table.put(key, record)
    return record
  }

  private checked(request: WatchRequest) {
    try {
      return normalizeWatchSpec(request.spec, 'the watch')
    } catch (error: unknown) {
      /* v8 ignore next -- the normalizer only throws Error instances. */
      throw new LiteratureError(error instanceof Error ? error.message : 'the watch is invalid', 'LITERATURE_INPUT_INVALID', { cause: error })
    }
  }

  async removeWatch(resident: ResidentId, id: LiteratureWatchId): Promise<void> {
    this.assertOpen()
    const key = rowKey(resident, id)
    const table = this.options.domain.table('watches')
    if (table.get(key) === undefined) throw new LiteratureError('no watch has that id', 'LITERATURE_WATCH_NOT_FOUND')
    await table.delete(key)
  }

  watches(resident: ResidentId): readonly WatchRecord[] {
    return valuesOf(this.options.domain.table('watches')).filter(watch => watch.resident === resident)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  papers(resident: ResidentId, filter: PaperFilter = {}): readonly PaperRecord[] {
    return valuesOf(this.options.domain.table('papers'))
      .filter(paper => paper.resident === resident && (filter.triage === undefined || paper.triage === filter.triage))
      .sort((a, b) => b.firstSeenAt - a.firstSeenAt || a.key.localeCompare(b.key))
      .slice(0, filter.limit ?? DEFAULT_PAPER_LIMIT)
  }

  digest(resident: ResidentId): readonly PaperRecord[] {
    return [...this.papers(resident, { triage: 'digest', limit: Number.MAX_SAFE_INTEGER })]
      .sort(compareRanked)
  }

  async takeDigest(resident: ResidentId): Promise<readonly PaperRecord[]> {
    this.assertOpen()
    const { spec, clock, domain } = this.options
    const now = clock.now().getTime()
    const waiting = this.digest(resident)
    const last = domain.table('digests').get(rowKey(resident, 'digest'))
    if (waiting.length < spec.digestMinPapers) return []
    if (last !== undefined && now - last.at < spec.digestIntervalHours * 3_600_000) return []
    const taken = waiting.slice(0, spec.digestMaxPapers).map((paper): PaperRecord => ({ ...paper, triage: 'digested', digestedAt: now }))
    await domain.transaction((tx) => {
      for (const paper of taken) tx.table('papers').put(rowKey(resident, paper.key), paper)
      tx.table('digests').put(rowKey(resident, 'digest'), { at: now })
    })
    return taken
  }

  poll(resident: ResidentId, signal?: AbortSignal): Promise<PollReport> {
    this.assertOpen()
    const running = this.polling.get(resident)
    if (running !== undefined) return running
    const work = this.runPoll(resident, signal === undefined ? this.disposal.signal : AbortSignal.any([signal, this.disposal.signal]))
      .finally(() => { this.polling.delete(resident) })
    this.polling.set(resident, work)
    return work
  }

  private async activeCampaigns(resident: ResidentId): Promise<readonly CampaignInterest[]> {
    const lists = await Promise.all([...this.campaignSources].map(source => Promise.resolve(source.active(resident))))
    return lists.flat()
  }

  private async interestTerms(resident: ResidentId): Promise<readonly ScoringTerm[]> {
    const { spec, userModel } = this.options
    const items = await userModel.list(resident, { kind: 'preference' })
    return items.flatMap(item => item.kind === 'preference' && item.key.startsWith(spec.interestKeyPrefix)
      ? [{ label: `interest:${item.key}`, words: words(item.value), weight: spec.interestWeight }]
      : [])
  }

  private campaignTerm(campaign: CampaignInterest): ScoringTerm {
    return { label: `campaign:${campaign.title}`, words: words([campaign.title, ...campaign.keywords].join(' ')), weight: this.options.spec.campaignWeight }
  }

  private async runPoll(resident: ResidentId, signal: AbortSignal): Promise<PollReport> {
    const { spec, clock, domain } = this.options
    const now = clock.now().getTime()
    const interval = spec.pollIntervalMinutes * 60_000
    const due = this.watches(resident).filter(watch => now - Math.max(watch.lastPolledAt ?? 0, watch.lastFailure?.at ?? 0) >= interval)
    const campaigns = await this.activeCampaigns(resident)
    const interests = await this.interestTerms(resident)
    const failures: { watch: LiteratureWatchId; code: string }[] = []
    const paperFailures: { paper: PaperKey; stage: 'notify' | 'index'; code: string }[] = []
    const fresh = new Map<PaperKey, Fresh>()
    for (const watch of due) {
      const wanted = watch.campaign === undefined ? campaigns : campaigns.filter(campaign => campaign.id === watch.campaign)
      const terms = [...wanted.map(campaign => this.campaignTerm(campaign)), ...interests]
      try {
        if (watch.campaign !== undefined && wanted.length === 0) {
          throw new LiteratureError('the watch names a campaign that is not active', 'LITERATURE_CAMPAIGN_INACTIVE')
        }
        const found = await pollWatch(this.options, watch, spec.maxPapersPerPoll, signal)
        await domain.table('watches').put(rowKey(resident, watch.id), { ...omitFailure(watch), lastPolledAt: now })
        for (const candidate of found) {
          if (fresh.has(candidate.key) || domain.table('papers').get(rowKey(resident, candidate.key)) !== undefined) continue
          fresh.set(candidate.key, { candidate, watch, terms })
        }
      } catch (error: unknown) {
        if (signal.aborted) throw error
        const code = failureCode(error)
        failures.push({ watch: watch.id, code })
        await domain.table('watches').put(rowKey(resident, watch.id), { ...watch, lastFailure: { code, at: now } })
      }
    }
    const scored = [...fresh.values()].map(entry => ({ ...entry, ...scoreCandidate(entry.candidate, entry.terms) }))
      .sort(compareRanked)
      .slice(0, spec.maxPapersPerPoll)
    let notified = 0
    let digest = 0
    const toIndex: PaperKey[] = []
    for (const entry of scored) {
      const takeaway = takeawayOf(entry.candidate, entry.matches, spec.takeawayChars)
      const base = {
        key: entry.candidate.key, resident, watch: entry.watch.id, candidate: entry.candidate, score: entry.score,
        matches: entry.matches, takeaway, firstSeenAt: now,
      }
      let record: PaperRecord
      if (entry.score >= spec.notifyThreshold && notified < spec.maxNotifiesPerPoll) {
        try {
          const result = await this.notify(resident, entry.candidate, entry.score, takeaway)
          record = { ...base, triage: 'notified', notification: result }
          notified += 1
          toIndex.push(entry.candidate.key)
        } catch (error: unknown) {
          if (signal.aborted) throw error
          paperFailures.push({ paper: entry.candidate.key, stage: 'notify', code: failureCode(error) })
          record = { ...base, triage: 'digest' }
          digest += 1
        }
      } else if (entry.score >= spec.digestMinScore) {
        record = { ...base, triage: 'digest' }
        digest += 1
      } else {
        record = { ...base, triage: 'ignored' }
      }
      await domain.table('papers').put(rowKey(resident, entry.candidate.key), record)
    }
    let indexed = 0
    if (spec.indexNotified) {
      for (const key of toIndex.slice(0, spec.maxIndexPerPoll)) {
        try {
          await this.index(resident, key, signal)
          indexed += 1
        } catch (error: unknown) {
          if (signal.aborted) throw error
          paperFailures.push({ paper: key, stage: 'index', code: failureCode(error) })
        }
      }
    }
    return { polled: due.length, fresh: scored.length, notified, digest, indexed, failures, paperFailures }
  }

  private async notify(resident: ResidentId, candidate: Candidate, score: number, takeaway: string) {
    const { spec, intervention } = this.options
    try {
      const result = await intervention.notify({
        resident, human: spec.owner, audience: 'owner', agendaClass: 'learn',
        title: candidate.title.slice(0, NOTIFY_TITLE_CHARS), body: takeaway,
        value: score, urgency: spec.notifyUrgency, confidence: spec.notifyConfidence,
        ...candidate.url !== undefined && candidate.url.length <= NOTIFY_EVIDENCE_CHARS ? { evidence: [candidate.url] } : {},
      })
      return { id: result.id, outcome: result.outcome }
    } catch (error: unknown) {
      throw new LiteratureError(`the intervention service refused the notification with ${failureCode(error)}`, 'LITERATURE_NOTIFY_FAILED', { cause: error })
    }
  }

  index(resident: ResidentId, key: PaperKey, signal?: AbortSignal): Promise<IndexState> {
    this.assertOpen()
    if (signal?.aborted === true) return Promise.reject(abortReason(signal))
    const slot = rowKey(resident, key)
    const existing = this.indexing.get(slot)
    const controller = existing?.controller ?? new AbortController()
    const counter = existing?.counter ?? { waiters: 0 }
    counter.waiters += 1
    let current: InFlightIndex | undefined = existing
    // Attach caller abort before starting `runIndex` so synchronous aborts inside an adapter immediately cancel `combined`.
    const cancel = signal === undefined ? undefined : attachCancel(signal, () => {
      counter.waiters -= 1
      if (counter.waiters === 0) {
        if (current !== undefined && this.indexing.get(slot) === current) this.indexing.delete(slot)
        controller.abort(abortReason(signal))
      }
    })
    if (current === undefined) {
      const combined = AbortSignal.any([controller.signal, this.disposal.signal])
      const work = this.runIndex(resident, key, combined).finally(() => {
        if (this.indexing.get(slot) === created) this.indexing.delete(slot)
        this.activeIndexWork.delete(work)
      })
      const created: InFlightIndex = { controller, counter, work }
      current = created
      // Detached work after every caller aborts must not surface as an unhandled rejection.
      void work.catch(() => undefined)
      if (counter.waiters > 0) this.indexing.set(slot, created)
      this.activeIndexWork.add(work)
    }
    return cancel === undefined ? current.work : settleWithCancel(current.work, cancel)
  }

  private async runIndex(resident: ResidentId, key: PaperKey, signal: AbortSignal): Promise<IndexState> {
    const { spec, clock, domain, evidence, analyzer, database, claimOrigin } = this.options
    const table = domain.table('papers')
    const slot = rowKey(resident, key)
    const record = table.get(slot)
    if (record === undefined) throw new LiteratureError('no paper has that key', 'LITERATURE_PAPER_NOT_FOUND')
    if (record.index?.state === 'indexed') return record.index
    const origin = claimOrigin.origin(resident)
    if (origin === undefined) throw new LiteratureError('the resident has no Session whose log the claims can cite', 'LITERATURE_CLAIM_ORIGIN_UNAVAILABLE')
    const { candidate } = record
    const locator = sourceOf(candidate)
    if (locator === undefined) throw new LiteratureError('the paper has no identifier or URL a claim can cite', 'LITERATURE_INPUT_INVALID')
    const store = async (index: IndexState): Promise<IndexState> => {
      const latest = table.get(slot)
      /* v8 ignore next -- papers are never deleted while indexing runs. */
      await table.put(slot, { ...latest ?? record, index })
      return index
    }
    try {
      const { route, paper } = await extractPaper(this.options, spec, candidate, signal)
      if (signal.aborted) throw abortReason(signal)
      const analysis = analyzer.analyze(paper, candidate)
      const claims: ClaimId[] = []
      for (const claim of analysis.claims) {
        const source = await evidence.addSource({
          ...locator, contentHash: ContentHash(paper.contentHash), excerpt: claim.text,
          ...claim.locator.page === undefined ? {} : { page: claim.locator.page },
          ...claim.locator.section === undefined ? {} : { section: claim.locator.section },
          ...claim.locator.figure === undefined ? {} : { figure: claim.locator.figure },
        })
        const stored = await evidence.addClaim({
          text: claim.text, kind: 'fact', confidence: spec.claimConfidence,
          createdBy: { kind: 'resident', id: EvidenceActorId(resident) }, session: origin.session, seq: origin.seq,
          sources: [{ sourceId: source.id, relation: 'supports' }],
        })
        claims.push(stored.id)
      }
      const rowId = await database.upsert(resident, candidate, analysis, { score: record.score, route })
      return await store({ state: 'indexed', rowId, route, claims, at: clock.now().getTime() })
    } catch (error: unknown) {
      if (signal.aborted) throw error
      await store({ state: 'failed', code: failureCode(error), at: clock.now().getTime() })
      throw error
    }
  }
}

interface InFlightIndex {
  readonly controller: AbortController
  readonly counter: { waiters: number }
  readonly work: Promise<IndexState>
}

interface Fresh {
  readonly candidate: Candidate
  readonly watch: WatchRecord
  readonly terms: readonly ScoringTerm[]
}

function publishedTime(publishedAt: string | undefined): number {
  if (publishedAt === undefined) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(publishedAt)
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed
}

function compareRanked(
  a: { readonly score: number; readonly candidate: Candidate },
  b: { readonly score: number; readonly candidate: Candidate },
): number {
  if (a.score !== b.score) return b.score - a.score
  const aTime = publishedTime(a.candidate.publishedAt)
  const bTime = publishedTime(b.candidate.publishedAt)
  if (aTime !== bTime) return bTime > aTime ? 1 : -1
  return a.candidate.key.localeCompare(b.candidate.key)
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason))
}

interface CancelHandle {
  reason: Error | undefined
  readonly aborted: Promise<never>
  detach(): void
}

function attachCancel(signal: AbortSignal, onCancel: () => void): CancelHandle {
  const deferred = Promise.withResolvers<never>()
  // Avoid unhandled rejection if `work` settles before the race observes `aborted`.
  void deferred.promise.catch(() => undefined)
  const handle: CancelHandle = {
    reason: undefined,
    aborted: deferred.promise,
    detach: () => { signal.removeEventListener('abort', onAbort) },
  }
  const onAbort = (): void => {
    const reason = abortReason(signal)
    handle.reason = reason
    onCancel()
    deferred.reject(reason)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return handle
}

async function settleWithCancel<T>(work: Promise<T>, handle: CancelHandle): Promise<T> {
  if (handle.reason !== undefined) throw handle.reason
  try {
    return await Promise.race([work, handle.aborted])
  } finally {
    handle.detach()
  }
}

function valuesOf<V>(table: { entries(): IterableIterator<[unknown, V]> }): V[] {
  return [...table.entries()].map(([, value]) => value)
}

function omitFailure(watch: WatchRecord): WatchRecord {
  const { lastFailure: _failure, ...rest } = watch
  return rest
}

function sourceOf(candidate: Candidate): Pick<SourceInput, 'kind' | 'locator'> | undefined {
  if (candidate.arxivId !== undefined) return { kind: 'arxiv', locator: candidate.arxivId }
  if (candidate.doi !== undefined) return { kind: 'doi', locator: candidate.doi }
  if (candidate.url !== undefined) return { kind: 'url', locator: candidate.url }
  return undefined
}
