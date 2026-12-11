/**
 * Polymorphic Tier 1/2/3 entity adapters for `memory`, `evidence`, and `knowledge` backed by the
 * current member's {@link QuestionThread}.
 * @module @moonweaveai/orsus-experimental-client-ui-knowledge/client/entity-adapters
 */

import type { ReactNode } from 'react'
import type {
  EntityAdapter,
  EntityRegistryService,
  EntityRenderProps,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { EntityEmbedShell, EntityHoverFrame, EntityRichText } from '@moonweaveai/orsus-client-ui-primitives'
import type { KnowledgeAnswer, KnowledgeCitation } from '../types.ts'
import { formatCleanMemoryText } from '../text-sanitize.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import type { QuestionThread } from './question-thread.ts'
import css from './entity-adapters.module.css'

/** One navigable destination resolved from an evidence thread. */
export type KnowledgeEntityDestination =
  | { readonly kind: 'page'; readonly spaceId: string; readonly pageId: string; readonly revisionId?: string }
  | { readonly kind: 'session'; readonly sessionId: string; readonly seq: number }

/** Live thread lookup, subscription, copy, and navigation callbacks for Knowledge entity adapters. */
export interface KnowledgeEntityAdapterOptions {
  readonly getThread: () => QuestionThread | undefined
  readonly subscribe: (listener: () => void) => () => void
  readonly t: KnowledgeTranslate
  readonly openPalette: (query?: string) => void
  readonly openDestination?: ((destination: KnowledgeEntityDestination) => void) | undefined
}

interface IndexedFact {
  readonly factId: string
  readonly excerpt: string
  readonly question: string
  readonly threadId: string
  readonly spaceId: string
}

interface IndexedEvidence {
  readonly answer: KnowledgeAnswer
  readonly saved?: string | undefined
}

const TITLE_MAX_CHARS = 72
const HOVER_CITATIONS_LIMIT = 2
const EMBED_CITATIONS_LIMIT = 4

function compactTitle(text: string, fallback: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean === '') return fallback
  return clean.length > TITLE_MAX_CHARS ? `${clean.slice(0, TITLE_MAX_CHARS - 1)}…` : clean
}

function matchesQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return fields.some(field => field !== undefined && field.toLowerCase().includes(needle))
}

function collectRecords(thread: QuestionThread | undefined): {
  readonly evidenceById: ReadonlyMap<string, IndexedEvidence>
  readonly factById: ReadonlyMap<string, IndexedFact>
} {
  const evidenceById = new Map<string, IndexedEvidence>()
  const factById = new Map<string, IndexedFact>()
  if (thread === undefined) return { evidenceById, factById }
  for (const turn of thread.getSnapshot()) {
    if (turn.phase !== 'ready') continue
    const { answer, saved } = turn
    evidenceById.set(answer.threadId, { answer, saved })
    for (const citation of answer.citations) {
      if (citation.kind !== 'fact') continue
      factById.set(citation.factId, {
        factId: citation.factId,
        excerpt: citation.excerpt,
        question: answer.question,
        threadId: answer.threadId,
        spaceId: answer.spaceId,
      })
    }
  }
  return { evidenceById, factById }
}

function isKnowledgeAnswer(value: unknown): value is KnowledgeAnswer {
  if (value === null || typeof value !== 'object') return false
  return 'threadId' in value && typeof value.threadId === 'string'
    && 'question' in value && typeof value.question === 'string'
    && 'answer' in value && typeof value.answer === 'string'
    && 'citations' in value && Array.isArray(value.citations)
}

function citationDisplayLabel(citation: KnowledgeCitation, t: KnowledgeTranslate): string {
  if (citation.kind === 'page') {
    return citation.title ?? t('citation.page', { pageId: citation.pageId, revisionId: citation.revisionId })
  }
  if (citation.kind === 'session') {
    return t('citation.session', { sessionId: citation.sessionId, seq: citation.seq })
  }
  return compactTitle(
    formatCleanMemoryText(citation.excerpt, { preserveEntityLinks: true }),
    t('citation.fact', { factId: citation.factId }),
  )
}

function citationKey(citation: KnowledgeCitation): string {
  if (citation.kind === 'page') return `page:${citation.pageId}:${citation.revisionId}`
  if (citation.kind === 'session') return `session:${citation.sessionId}:${String(citation.seq)}`
  return `fact:${citation.factId}`
}

function EvidenceCardBody({
  answer,
  t,
  maxCitations,
  interactive,
}: {
  readonly answer: KnowledgeAnswer
  readonly t: KnowledgeTranslate
  readonly maxCitations: number
  readonly interactive: boolean
}): ReactNode {
  const summary = formatCleanMemoryText(answer.answer, { preserveEntityLinks: true }).trim() || t('none')
  const visible = answer.citations.slice(0, maxCitations)
  return (
    <div className={css.body}>
      <p className={css.excerpt}><EntityRichText text={summary} interactive={interactive} /></p>
      {visible.length > 0 && (
        <ul className={css.citations} aria-label={t('aria.citations')}>
          {visible.map(citation => (
            <li key={citationKey(citation)} className={css.citationRow}>
              <span className={css.sourceTag}>{t(`source.${citation.kind}`)}</span>
              <span className={css.citationText}>
                <EntityRichText text={citationDisplayLabel(citation, t)} interactive={interactive} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function snapshotOfFact(fact: IndexedFact, kind: 'memory' | 'knowledge', t: KnowledgeTranslate): EntitySnapshot {
  return {
    status: 'ready',
    kind,
    id: fact.factId,
    title: compactTitle(formatCleanMemoryText(fact.excerpt), t('citation.fact', { factId: fact.factId })),
    subtitle: fact.question,
    badge: t('entity.memory'),
    icon: 'entity',
    statusTone: 'info',
    excerpt: formatCleanMemoryText(fact.excerpt, { preserveEntityLinks: true }),
    data: fact,
  }
}

function snapshotOfEvidence(record: IndexedEvidence, kind: 'evidence' | 'knowledge', t: KnowledgeTranslate): EntitySnapshot {
  const { answer } = record
  return {
    status: 'ready',
    kind,
    id: answer.threadId,
    title: compactTitle(answer.question, answer.threadId),
    subtitle: t('sources', { count: answer.citations.length }),
    badge: kind === 'knowledge' ? t('entity.knowledge') : t('entity.evidence'),
    icon: 'doc',
    statusTone: answer.citations.length > 0 ? 'success' : 'neutral',
    excerpt: answer.answer.trim() || t('none'),
    data: answer,
  }
}

function resolveEvidenceDestination(record: IndexedEvidence): KnowledgeEntityDestination | undefined {
  if (record.saved !== undefined) {
    return { kind: 'page', spaceId: record.answer.spaceId, pageId: record.saved }
  }
  for (const citation of record.answer.citations) {
    if (citation.kind === 'page') {
      return { kind: 'page', spaceId: record.answer.spaceId, pageId: citation.pageId, revisionId: citation.revisionId }
    }
    if (citation.kind === 'session') {
      return { kind: 'session', sessionId: citation.sessionId, seq: citation.seq }
    }
  }
  return undefined
}

/**
 * Register polymorphic `memory`, `evidence`, and `knowledge` entity adapters on `ctx.entityRegistry`.
 * @param registry - client entity surface registry.
 * @param options - thread getter, reactive subscription, localized translator, and openers.
 * @returns disposer unregistering all three adapters.
 */
export function registerKnowledgeEntityAdapters(
  registry: EntityRegistryService,
  options: KnowledgeEntityAdapterOptions,
): () => void {
  const { getThread, subscribe, t, openPalette, openDestination } = options

  const renderEvidenceHover = ({ snapshot }: EntityRenderProps): ReactNode => {
    if (snapshot.status !== 'ready' || !isKnowledgeAnswer(snapshot.data)) return undefined
    return (
      <EntityHoverFrame
        kind={snapshot.icon ?? snapshot.kind}
        title={snapshot.title}
        subtitle={snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={snapshot.statusTone}
        footer={<span>{t('entity.open')}</span>}
      >
        <EvidenceCardBody answer={snapshot.data} t={t} maxCitations={HOVER_CITATIONS_LIMIT} interactive={false} />
      </EntityHoverFrame>
    )
  }

  const renderEvidenceEmbed = ({ snapshot, open }: EntityRenderProps): ReactNode => {
    if (snapshot.status !== 'ready' || !isKnowledgeAnswer(snapshot.data)) return undefined
    return (
      <EntityEmbedShell
        kind={snapshot.icon ?? snapshot.kind}
        title={snapshot.title}
        subtitle={snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={snapshot.statusTone}
        onOpen={(event) => {
          event.preventDefault()
          open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
        }}
      >
        <EvidenceCardBody answer={snapshot.data} t={t} maxCitations={EMBED_CITATIONS_LIMIT} interactive={false} />
      </EntityEmbedShell>
    )
  }

  const openEvidence = (id: string): void => {
    const record = collectRecords(getThread()).evidenceById.get(id)
    if (record !== undefined && openDestination !== undefined) {
      const target = resolveEvidenceDestination(record)
      if (target !== undefined) {
        openDestination(target)
        return
      }
    }
    openPalette(record !== undefined ? `@${record.answer.question}` : '@')
  }

  const memoryAdapter: EntityAdapter = {
    kind: 'memory',
    peek: (id) => {
      const fact = collectRecords(getThread()).factById.get(id)
      return fact === undefined ? undefined : snapshotOfFact(fact, 'memory', t)
    },
    subscribe,
    search: (query, limit) => {
      const { factById } = collectRecords(getThread())
      const out: EntitySearchCandidate[] = []
      for (const fact of factById.values()) {
        if (!matchesQuery(query, [fact.excerpt, fact.question, fact.factId])) continue
        out.push({
          kind: 'memory',
          id: fact.factId,
          spaceId: fact.spaceId,
          title: compactTitle(fact.excerpt, t('citation.fact', { factId: fact.factId })),
          subtitle: fact.question,
          badge: t('entity.memory'),
          icon: 'entity',
        })
        if (out.length >= limit) break
      }
      return out
    },
    open: (ref) => {
      const fact = collectRecords(getThread()).factById.get(ref.id)
      openPalette(fact !== undefined ? `@${fact.question}` : '@')
    },
    renderHover: ({ snapshot }) => {
      if (snapshot.status !== 'ready') return undefined
      return (
        <EntityHoverFrame
          kind={snapshot.icon ?? 'entity'}
          title={snapshot.title}
          subtitle={snapshot.subtitle}
          badge={snapshot.badge}
          statusTone={snapshot.statusTone}
          footer={<span>{t('entity.open')}</span>}
        >
          {snapshot.excerpt !== undefined && snapshot.excerpt !== '' ? (
            <p className={css.excerpt}><EntityRichText text={snapshot.excerpt} interactive={false} /></p>
          ) : null}
        </EntityHoverFrame>
      )
    },
  }

  const evidenceAdapter: EntityAdapter = {
    kind: 'evidence',
    peek: (id) => {
      const record = collectRecords(getThread()).evidenceById.get(id)
      return record === undefined ? undefined : snapshotOfEvidence(record, 'evidence', t)
    },
    subscribe,
    search: (query, limit) => {
      const { evidenceById } = collectRecords(getThread())
      const out: EntitySearchCandidate[] = []
      for (const record of evidenceById.values()) {
        const { answer } = record
        const citationTexts = answer.citations.map(c => c.excerpt)
        if (!matchesQuery(query, [answer.question, answer.answer, answer.threadId, ...citationTexts])) continue
        out.push({
          kind: 'evidence',
          id: answer.threadId,
          spaceId: answer.spaceId,
          title: compactTitle(answer.question, answer.threadId),
          subtitle: t('sources', { count: answer.citations.length }),
          badge: t('entity.evidence'),
          icon: 'doc',
        })
        if (out.length >= limit) break
      }
      return out
    },
    open: (ref) => { openEvidence(ref.id) },
    renderHover: renderEvidenceHover,
    renderEmbed: renderEvidenceEmbed,
  }

  const knowledgeAdapter: EntityAdapter = {
    kind: 'knowledge',
    peek: (id) => {
      const { evidenceById, factById } = collectRecords(getThread())
      const evidence = evidenceById.get(id)
      if (evidence !== undefined) return snapshotOfEvidence(evidence, 'knowledge', t)
      const fact = factById.get(id)
      if (fact !== undefined) return snapshotOfFact(fact, 'knowledge', t)
      return undefined
    },
    subscribe,
    open: (ref) => {
      const { evidenceById, factById } = collectRecords(getThread())
      if (evidenceById.has(ref.id)) {
        openEvidence(ref.id)
        return
      }
      const fact = factById.get(ref.id)
      openPalette(fact !== undefined ? `@${fact.question}` : '@')
    },
    renderHover: renderEvidenceHover,
    renderEmbed: renderEvidenceEmbed,
  }

  const disposers = [
    registry.register(memoryAdapter),
    registry.register(evidenceAdapter),
    registry.register(knowledgeAdapter),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
