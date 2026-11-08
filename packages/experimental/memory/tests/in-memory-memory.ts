/** Minimal in-memory provider that applies the Service Definition helpers, for contract tests. */
import { Context } from '@moonweaveai/cordis'
import {
  FactId, MemoryError, MemoryService, compareListedFacts, formatActor, isCurrentAt, resolveRecallQuery, scoreFact, selectRecall,
  type ConsolidationReport, type ConsolidationWindow, type MemoryActor, type MemoryEpisode, type MemoryFact, type MemoryItem,
  type MemoryPage, type MemoryPageRequest, type MemoryWrite, type RecallQuery, type ResidentId,
} from '../src/index.ts'

interface Row { fact: MemoryFact; resident: ResidentId; invalidatedBy?: string; reason?: string }

/** Provider whose relevance is the number of query words found in the statement. */
export class InMemoryMemory extends MemoryService {
  readonly rows = new Map<FactId, Row>()
  readonly episodes: MemoryEpisode[] = []
  private next = 1

  constructor(ctx: Context, private readonly now: () => Date, private readonly untrustedWeight = 0.3) {
    super(ctx)
  }

  async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    const spec = resolveRecallQuery(query, this.now())
    const words = spec.text.toLowerCase().split(/\s+/).filter(Boolean)
    const candidates = [...this.rows.values()].filter(row => row.resident === spec.resident).map(({ fact }) => {
      const hits = words.filter(word => fact.statement.toLowerCase().includes(word)).length
      const entityHits = spec.entities.filter(entity => fact.entities.includes(entity)).length
      return scoreFact(fact, hits + entityHits, this.untrustedWeight)
    }).filter(item => item.score > 0)
    return selectRecall(candidates, spec)
  }

  async remember(write: MemoryWrite): Promise<FactId> {
    if (write.supersedes !== undefined) {
      await this.invalidate(write.supersedes, write.validFrom, 'superseded', { kind: 'system', job: 'supersession' })
    }
    const id = FactId(`fact-${this.next++}`)
    this.rows.set(id, { resident: write.resident, fact: {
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

  async consolidate(resident: ResidentId, window: ConsolidationWindow): Promise<ConsolidationReport> {
    return { resident, window, merged: 0, invalidated: [], decayed: 0 }
  }

  async listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>> {
    const now = this.now()
    const current = [...this.rows.values()].filter(row => row.resident === resident).map(row => row.fact)
      .filter(fact => isCurrentAt(fact, now)).sort(compareListedFacts)
    const start = page.after === undefined ? 0 : current.findIndex(fact => fact.id === page.after) + 1
    const items = current.slice(start, start + page.limit)
    const last = items.at(-1)
    return start + page.limit < current.length && last !== undefined ? { items, next: last.id } : { items }
  }

  async recordEpisode(episode: MemoryEpisode): Promise<void> {
    this.episodes.push(episode)
  }
}
