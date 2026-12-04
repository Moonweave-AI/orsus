/** Minimal in-memory provider that applies the Service Definition helpers, for contract tests. */
import type { Context } from '@moonweaveai/cordis'
import {
  EpisodeId, FactId, MemoryError, MemoryService, compareListedFacts, conflictingGroups, formatActor, isCurrentAt, isTrustAtLeast,
  packBundle,
  resolveCompile, resolveRecallQuery, scoreFact, selectEpisodes, selectRecall,
  type CompileOptions, type CompileQuery, type ConsolidationReport, type ConsolidationWindow, type MemoryActor, type MemoryBundle,
  type MemoryEpisode, type MemoryEpisodeItem, type MemoryFact, type MemoryItem, type MemoryPage, type MemoryPageRequest, type MemoryWrite,
  type RecallQuery, type ResidentId,
} from '@moonweaveai/dsh-experimental-memory'

interface Row { fact: MemoryFact; resident: ResidentId; invalidatedBy?: string; reason?: string }

/** Provider whose relevance is the number of query words found in the statement. */
export class InMemoryMemory extends MemoryService {
  readonly rows = new Map<FactId, Row>()
  readonly episodes: MemoryEpisode[] = []
  private readonly recordedAt: Date[] = []
  private next = 1
  private readonly now: () => Date
  private readonly untrustedWeight: number
  private readonly charsPerToken: number

  constructor(ctx: Context, now: () => Date, untrustedWeight = 0.3, charsPerToken = 4) {
    super(ctx)
    this.now = now
    this.untrustedWeight = untrustedWeight
    this.charsPerToken = charsPerToken
  }

  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    const { query: spec, tokenBudget } = resolveCompile(query, options, this.now())
    const facts = await this.recall({ ...spec, recordUse: false })
    const words = spec.text.toLowerCase().split(/\s+/).filter(Boolean)
    const episodes: MemoryEpisodeItem[] = this.episodes.flatMap((episode, index): MemoryEpisodeItem[] => {
      const recorded = this.recordedAt[index]
      const trust = episode.trust ?? 'internal'
      const hits = words.filter(word => episode.summary.toLowerCase().includes(word)).length
      if (recorded === undefined || episode.resident !== spec.resident || recorded.getTime() > spec.asOf.getTime() || hits === 0) return []
      return [{
        id: EpisodeId(`episode-${index + 1}`), session: episode.session, fromSeq: episode.fromSeq, toSeq: episode.toSeq,
        summary: episode.summary, trust, recordedAt: recorded,
        score: trust === 'untrusted' ? hits * this.untrustedWeight : hits, untrustedMarker: trust === 'untrusted',
      }]
    })
    const current = [...this.rows.values()].filter(row => row.resident === spec.resident && isCurrentAt(row.fact, spec.asOf)
      && isTrustAtLeast(row.fact.trust, spec.minTrust)).map(row => row.fact)
    const keys = new Set(facts.map(fact => `${fact.entity ?? ''}\u0000${fact.predicate ?? ''}`))
    const related = current.filter(fact => keys.has(`${fact.entity ?? ''}\u0000${fact.predicate ?? ''}`))
    return packBundle({
      facts, groups: conflictingGroups(related),
      episodes: selectEpisodes(episodes, spec.minTrust, spec.limit),
      tokenBudget, charsPerToken: this.charsPerToken, untrustedWeight: this.untrustedWeight,
    })
  }

  async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    const spec = resolveRecallQuery(query, this.now())
    const words = spec.text.toLowerCase().split(/\s+/).filter(Boolean)
    const candidates = [...this.rows.values()].filter(row => row.resident === spec.resident).map(({ fact }) => {
      const hits = words.filter(word => fact.statement.toLowerCase().includes(word)).length
      const known = fact.entities.map(entity => entity.toLowerCase())
      const entityHits = spec.entities.filter(entity => known.includes(entity.toLowerCase())).length
      return scoreFact(fact, hits + entityHits, this.untrustedWeight)
    }).filter(item => item.score > 0)
    return selectRecall(candidates, spec)
  }

  async remember(write: MemoryWrite): Promise<FactId> {
    if (write.supersedes !== undefined) {
      const replaced = this.rows.get(write.supersedes)
      if (replaced !== undefined && replaced.resident !== write.resident) {
        throw new MemoryError('foreign fact', 'MEMORY_FORBIDDEN', { fact: write.supersedes })
      }
      await this.invalidate(write.supersedes, write.validFrom, 'superseded', { kind: 'system', job: 'supersession' })
    }
    const id = FactId(`fact-${this.next++}`)
    this.rows.set(id, { resident: write.resident, fact: {
      ...(write.entity === undefined ? {} : { entity: write.entity }),
      ...(write.predicate === undefined ? {} : { predicate: write.predicate }),
      id, statement: write.statement, entities: write.entities, validFrom: write.validFrom, source: write.source, trust: write.trust,
    } })
    return id
  }

  async invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    const row = this.rows.get(id)
    if (row === undefined) throw new MemoryError(`unknown fact ${id}`, 'MEMORY_FACT_NOT_FOUND', { fact: id })
    if (actor.kind === 'agent' && actor.resident !== row.resident) throw new MemoryError('foreign fact', 'MEMORY_FORBIDDEN', { fact: id })
    if (row.fact.invalidAt !== undefined) throw new MemoryError('already invalid', 'MEMORY_FACT_ALREADY_INVALID', { fact: id })
    if (at.getTime() < row.fact.validFrom.getTime()) throw new MemoryError('before validFrom', 'MEMORY_INVALID_INTERVAL', { fact: id })
    this.rows.set(id, { ...row, fact: { ...row.fact, invalidAt: at }, invalidatedBy: formatActor(actor), reason })
  }

  async correctFact(resident: ResidentId, fact: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    const row = this.rows.get(fact)
    if (row === undefined || row.resident !== resident) {
      throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`, 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    const now = at.getTime()
    if (now < row.fact.validFrom.getTime() || (row.fact.invalidAt !== undefined && row.fact.invalidAt.getTime() <= now)) {
      throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`, 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    this.rows.set(fact, { ...row, fact: { ...row.fact, invalidAt: at }, invalidatedBy: formatActor(actor), reason })
  }

  async consolidate(resident: ResidentId, window: ConsolidationWindow): Promise<ConsolidationReport> {
    return { resident, window, merged: 0, invalidated: [], decayed: 0 }
  }

  async listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>> {
    if (!Number.isSafeInteger(page.limit) || page.limit < 1) {
      throw new MemoryError(`page limit must be a positive safe integer, got ${page.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    const now = this.now()
    const current = [...this.rows.values()].filter(row => row.resident === resident).map(row => row.fact)
      .filter(fact => isCurrentAt(fact, now)).sort(compareListedFacts)
    const cursor = page.after === undefined ? undefined : this.rows.get(page.after)
    if (page.after !== undefined && (cursor === undefined || cursor.resident !== resident)) {
      throw new MemoryError(`unknown fact ${page.after}`, 'MEMORY_FACT_NOT_FOUND', { fact: page.after })
    }
    const remaining = cursor === undefined ? current : current.filter(fact => compareListedFacts(fact, cursor.fact) > 0)
    const items = remaining.slice(0, page.limit)
    const last = items.at(-1)
    return remaining.length > page.limit && last !== undefined ? { items, next: last.id } : { items }
  }

  override async hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean> {
    const row = this.rows.get(fact)
    return row !== undefined && row.resident === resident && isCurrentAt(row.fact, this.now())
  }

  async recordEpisode(episode: MemoryEpisode): Promise<void> {
    this.episodes.push(episode)
    this.recordedAt.push(this.now())
  }
}
