/**
 * 'By topic' cards on Summary and in the Summaries section: one card per theme with its main sentence,
 * and the facts behind it, each with source and date, on request.
 */

import { ErrorBar, Button, EmptyState, IconTile, categoryHueOf, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import { useMemo, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type {
  MemoryExplorerFact,
  MemoryExplorerMentalModel,
  MemoryExplorerMentalModelKind,
} from '../../../types.ts'
import { formatCleanMemoryText } from '../../../text-sanitize.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import { formatMemoryDate } from '../page/data.ts'
import { formatDateTime } from '../state/local-time.ts'
import { extractFactReference } from '../state/model.ts'
import { ModelNotConfiguredBanner } from './MemoryEnginePanels.tsx'
import pageCss from '../page/MemoryPage.module.css'

/** One theme card. */
export interface SummaryTopicCardData {
  readonly id: string
  readonly title: string
  readonly kind?: MemoryExplorerMentalModelKind | undefined
  readonly hue: CategoryHue
  readonly icon: MemoryIconName
  readonly dirty: boolean
  readonly updatedAt: string
  readonly memoryCount: number
  readonly recordedUses: number
  /** The main sentence. */
  readonly lead: string
  /** The stored summary, when it says more than the main sentence. */
  readonly full?: string | undefined
  readonly facts: readonly MemoryExplorerFact[]
}

/** Longest main sentence before it is cut. */
const LEAD_LENGTH = 160

function sentences(text: string): string[] {
  return text.split('\n').flatMap(line => line.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u)).map(part => part.trim()).filter(Boolean)
}

/** The first sentence that says more than the title does. */
function leadOf(content: string, title: string): string {
  const all = sentences(content)
  const stem = title.replace(/…$/u, '')
  const [first = '', second] = all
  const lead = second !== undefined && first.startsWith(stem) && first.length <= stem.length + 2 ? second : first
  return lead.length > LEAD_LENGTH ? excerpt(lead, LEAD_LENGTH) : lead
}

function topicVisual(title: string, kind?: MemoryExplorerMentalModelKind): { readonly hue: CategoryHue; readonly icon: MemoryIconName } {
  const lower = title.toLowerCase()
  if (/launch|release|v2|roadmap|ship|project/u.test(lower)) return { hue: 'orange', icon: 'rocket' }
  if (kind === 'profile' || /prefer|personal|\byou\b/u.test(lower)) return { hue: 'violet', icon: 'user' }
  if (kind === 'environment' || /auth|login|web|code|desktop|macos|staging|db|api/u.test(lower)) return { hue: 'sky', icon: 'code' }
  if (/vendor|finance|money|invoice|expense|budget|billing/u.test(lower)) return { hue: 'emerald', icon: 'credit-card' }
  if (kind === 'timeline') return { hue: 'indigo', icon: 'clock' }
  if (kind === 'entity') return { hue: 'rose', icon: 'users' }
  return { hue: categoryHueOf(title), icon: 'book-open' }
}

/** The engine names its own summaries by an internal key; those get the most mentioned name, or a plain title. */
function topicTitle(title: string, content: string, facts: readonly MemoryExplorerFact[], t: KnowledgeTranslate): string {
  if (title === 'Scope Summary') return t('memory.models.titleOverall')
  if (!title.startsWith('community:')) return formatCleanMemoryText(title)
  const counts = new Map<string, number>()
  for (const name of facts.flatMap(fact => fact.entities)) counts.set(name, (counts.get(name) ?? 0) + 1)
  const [most] = [...counts].sort((a, b) => b[1] - a[1])
  if (most !== undefined && !title.startsWith('community:chronological')) return formatCleanMemoryText(most[0])
  const first = content.split(/[。！？\n]|[.!?]\s/u, 1)[0]?.trim()
  if (!first) return t('memory.models.titleOther')
  return first.length > 44 ? excerpt(first, 44) : first
}

/**
 * Compile stored Mental Models and active facts into 'By topic' cards.
 * @param models - stored mental models filtered to current scope/query.
 * @param facts - current active facts filtered to current scope/query.
 * @param t - knowledge translator.
 * @returns list of topic card view-models.
 */
export function buildSummaryTopicCards(
  models: readonly MemoryExplorerMentalModel[],
  facts: readonly MemoryExplorerFact[],
  t: KnowledgeTranslate,
): readonly SummaryTopicCardData[] {
  const factById = new Map(facts.map(f => [f.id, f]))
  const unplaced = new Map(facts.map(f => [f.id, f]))
  const cards: SummaryTopicCardData[] = []

  for (const model of models) {
    const explicitFacts: MemoryExplorerFact[] = []
    for (const fid of model.sourceFactIds ?? []) {
      const f = factById.get(fid)
      if (f !== undefined) {
        explicitFacts.push(f)
        unplaced.delete(fid)
      }
    }

    const content = formatCleanMemoryText(model.content).trim()
    const title = topicTitle(model.title, content, explicitFacts, t)
    const vis = topicVisual(title, model.modelKind)
    const lead = leadOf(content, title)
    cards.push({
      id: model.modelId,
      title,
      kind: model.modelKind,
      hue: vis.hue,
      icon: vis.icon,
      dirty: model.dirty,
      updatedAt: model.updatedAt,
      memoryCount: Math.max(model.sourceFactCount, explicitFacts.length),
      recordedUses: explicitFacts.reduce((sum, item) => sum + item.accessCount, 0),
      lead,
      ...(content === lead ? {} : { full: content }),
      facts: explicitFacts,
    })
  }

  // Group any unplaced facts into clean topic cards so no remembered fact is hidden on Summary
  if (unplaced.size > 0) {
    const buckets = new Map<string, { title: string; items: MemoryExplorerFact[] }>()
    for (const fact of unplaced.values()) {
      const key = fact.scopeLayer === 'global' || fact.kind === 'preference'
        ? 'prefs'
        : (fact.entity?.trim() || fact.entities[0]?.trim() || fact.scopeLayer)
      const label = key === 'prefs'
        ? t('memory.layer.global')
        : key === fact.scopeLayer
          ? t('memory.page.otherFacts')
          : key
      const b = buckets.get(key)
      if (b !== undefined) b.items.push(fact)
      else buckets.set(key, { title: label, items: [fact] })
    }

    for (const [key, bucket] of buckets.entries()) {
      const vis = topicVisual(bucket.title)
      const [first, ...rest] = [...bucket.items].sort((left, right) => right.validFrom.localeCompare(left.validFrom))
      if (first === undefined) continue
      cards.push({
        id: `topic:${key}`,
        title: bucket.title,
        hue: vis.hue,
        icon: vis.icon,
        dirty: false,
        updatedAt: first.validFrom,
        memoryCount: bucket.items.length,
        recordedUses: bucket.items.reduce((sum, item) => sum + item.accessCount, 0),
        lead: first.statement,
        facts: [first, ...rest],
      })
    }
  }

  return cards
}

/** Props for {@link MemoryMentalModelsView}. */
export interface MemoryMentalModelsViewProps {
  readonly t: KnowledgeTranslate
  readonly models: readonly MemoryExplorerMentalModel[]
  readonly facts?: readonly MemoryExplorerFact[] | undefined
  readonly refreshing: boolean
  readonly refreshError?: string | null | undefined
  readonly llmConfigured: boolean
  readonly filtering?: boolean | undefined
  readonly onRefresh: () => void
  readonly onTellChange?: (() => void) | undefined
  /** Offered when there is nothing to summarize yet. */
  readonly onAdd?: (() => void) | undefined
  readonly onOpenFactSource?: ((fact: MemoryExplorerFact) => void) | undefined
  readonly onClearFilter?: (() => void) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  /** The Summaries section of All adds filters by kind and each summary's counts. */
  readonly detailed?: boolean | undefined
  readonly end?: ReactNode
}

/**
 * Render the 'By topic' cards with refresh and filter controls.
 * @param props - stored mental models, active facts, LLM readiness, and source/refresh callbacks.
 * @returns 'By topic' section element.
 */
export function MemoryMentalModelsView({
  t,
  models,
  facts = [],
  refreshing,
  refreshError,
  llmConfigured,
  filtering = false,
  onRefresh,
  onTellChange,
  onAdd,
  onOpenFactSource,
  onClearFilter,
  onOpenOrsusModelSettings,
  detailed = false,
  end,
}: MemoryMentalModelsViewProps): ReactElement {
  const cards = useMemo(() => buildSummaryTopicCards(models, facts, t), [models, facts, t])
  const anyDirty = models.some(m => m.dirty)
  const [kind, setKind] = useState<'all' | MemoryExplorerMentalModelKind>('all')
  const byId = new Map(models.map(model => [model.modelId, model]))
  // The Summaries section lists the stored summaries only, so that its cards agree with its counts.
  const listed = detailed ? cards.filter(card => byId.has(card.id)) : cards
  const shown = kind === 'all' ? listed : listed.filter(card => card.kind === kind)

  if (!detailed && !filtering && !refreshing && !refreshError && cards.length === 0) {
    return <EmptyState illustration="memory" title={t('memory.fact.emptyTitle')} body={t('memory.summary.emptyBody')}
      {...(onAdd === undefined ? {}
        : { action: <Button size="md" variant="secondary" onClick={onAdd}>{t('memory.header.add')}</Button> })} />
  }

  return (
    <section className={detailed ? `${pageCss.summarySection} ${pageCss.topicScroll}` : pageCss.summarySection}
      tabIndex={detailed ? 0 : undefined} aria-label={t('memory.summary.byTopic')} data-memory-models-panel="">
      <div className={pageCss.sectionHead}>
        <h2 className={pageCss.sectionTitle}>{t('memory.summary.byTopic')}</h2>
        <div className={pageCss.headActions}>
          <Button
            size="sm"
            variant="ghost"
            disabled={refreshing}
            icon={<MemoryIcon name="refresh-cw" size={14} />}
            onClick={onRefresh}
          >
            {refreshing ? t('memory.models.refreshing') : t('memory.models.refresh')}
            {anyDirty && <span className={pageCss.dirtyDot} aria-hidden="true" />}
          </Button>
          {onTellChange !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              icon={<MemoryIcon name="pencil-line" size={14} />}
              onClick={onTellChange}
            >
              {t('memory.summary.tellChange')}
            </Button>
          )}
        </div>
      </div>

      {refreshError !== undefined && refreshError !== null && refreshError.length > 0 && (
        <ErrorBar data-models-refresh-error="">
          <span>{t('memory.models.refreshError', { detail: refreshError })}</span>
          <Button size="xs" variant="secondary" disabled={refreshing} onClick={onRefresh}>
            {t('retry')}
          </Button>
        </ErrorBar>
      )}

      {!llmConfigured && (
        <ModelNotConfiguredBanner
          t={t}
          notice={t('memory.models.llmRequiredNotice')}
          marker={{ 'data-models-llm-required': '' }}
          onOpenOrsusModelSettings={onOpenOrsusModelSettings}
        />
      )}

      {detailed && models.length > 0 && (
        <div className={pageCss.kindFilters} role="group" aria-label={t('memory.models.title')}>
          {(['all', 'profile', 'timeline', 'topic', 'entity', 'environment'] as const).map(id => (
            <button key={id} type="button" aria-pressed={kind === id} data-filter-kind={id} onClick={() => { setKind(id) }}>
              {t(id === 'all' ? 'memory.models.filterAll' : `memory.models.kind.${id}`)}
              <span>{id === 'all' ? models.length : models.filter(model => model.modelKind === id).length}</span>
            </button>
          ))}
        </div>
      )}

      {detailed && listed.length > 0 && shown.length === 0 ? (
        <p className={pageCss.caption} data-mental-models-empty-filtered="">{t('memory.models.emptyFiltered')}</p>
      ) : listed.length === 0 ? (
        filtering ? (
          <EmptyState
            illustration="search-none"
            title={t('memory.page.noMatch')}
            body={t('memory.page.noMatchBody')}
            {...(onClearFilter === undefined
              ? {}
              : { action: <Button size="md" variant="secondary" onClick={onClearFilter}>{t('memory.page.clearFilter')}</Button> })}
          />
        ) : (
          <EmptyState compact illustration="memory" title={t('memory.models.empty')} />
        )
      ) : (
        <div className={pageCss.topicGrid}>
          {shown.map(card => <TopicCard key={card.id} card={card} t={t} onOpenFactSource={onOpenFactSource} />)}
        </div>
      )}
      {end}
    </section>
  )
}

function excerpt(text: string, length: number): string {
  const end = text.codePointAt(length - 1)
  return text.slice(0, end !== undefined && end > 0xffff ? length + 1 : length).trimEnd() + '…'
}

/** Paragraphs follow sentence ends so versions, decimals and code identifiers stay intact. */
function paragraphs(text: string): string[] {
  const parts: string[] = []
  for (const line of text.split('\n')) {
    let paragraph = ''
    for (const sentence of line.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u)) {
      if (paragraph.length > 0 && paragraph.length + sentence.length > 180) {
        parts.push(paragraph)
        paragraph = ''
      }
      paragraph += sentence
    }
    if (paragraph.length > 0) parts.push(paragraph)
  }
  return parts
}

/** One theme: icon, title, main sentence, and the facts behind it on request. */
function TopicCard({ card, t, onOpenFactSource }: {
  readonly card: SummaryTopicCardData
  readonly t: KnowledgeTranslate
  readonly onOpenFactSource: MemoryMentalModelsViewProps['onOpenFactSource']
}): ReactElement {
  const [expanded, setExpanded] = useState(false)
  const unfolds = card.full !== undefined || card.facts.length > 0
  const meta = [
    card.memoryCount === 0 ? undefined
      : card.memoryCount === 1 ? t('memory.summary.memoryOne') : t('memory.summary.memoriesCount', { count: card.memoryCount }),
    card.updatedAt.length === 0 ? undefined : t('memory.topic.updated', { date: formatMemoryDate(t, card.updatedAt) }),
    card.recordedUses === 0 ? undefined
      : t(card.recordedUses === 1 ? 'memory.figure.usedOnceTotal' : 'memory.figure.usedTimesTotal', { count: card.recordedUses }),
    card.dirty ? t('memory.models.dirtyBadge') : undefined,
  ].filter(part => part !== undefined)
  return (
    <article className={pageCss.topicCard} data-topic-card={card.id}
      {...(card.kind === undefined ? {} : { 'data-mental-model-kind': card.kind })}>
      <div className={pageCss.topicHead}>
        <IconTile hue={card.hue} size={36} variant="tint" icon={<MemoryIcon name={card.icon} size={16} />} />
        <h3 className={pageCss.topicCardTitle}>{card.title}</h3>
      </div>
      <p className={pageCss.topicLead}>{card.lead}</p>
      {expanded && card.full !== undefined && (
        <div className={pageCss.topicText}>{paragraphs(card.full).map((line, index) => <p key={index}>{line}</p>)}</div>
      )}
      {expanded && card.facts.length > 0 && (
        <ul className={pageCss.topicFacts}>
          {card.facts.map((fact) => {
            const source = extractFactReference(fact).label
            return (
              <li key={fact.id}>
                <button type="button" className={pageCss.topicFact} data-topic-fact={fact.id}
                  onClick={() => { onOpenFactSource?.(fact) }}>
                  <span>{fact.statement}</span>
                  <span className={pageCss.topicFactMeta}>
                    {source !== undefined && <span className={pageCss.truncate}>{source}</span>}
                    <time dateTime={fact.validFrom} title={formatDateTime(fact.validFrom)}>{formatMemoryDate(t, fact.validFrom)}</time>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <div className={pageCss.topicFoot}>
        <span>{meta.join(' · ')}</span>
        {unfolds && (
          <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
            {t(expanded ? 'memory.models.collapse' : 'memory.models.expand')}
          </Button>
        )}
      </div>
    </article>
  )
}
