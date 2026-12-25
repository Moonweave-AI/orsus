/**
 * 'By topic' vivid 2-column cards on Summary (built from stored Mental Models and topic clusters,
 * with small numbered source badges `[1]`, `[2]` that open the cited source) plus standalone compatibility.
 */

import { Button, EmptyState, IconTile, categoryHueOf, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import { Fragment, useMemo, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type {
  MemoryExplorerFact,
  MemoryExplorerMentalModel,
  MemoryExplorerMentalModelKind,
} from '../../../types.ts'
import { formatCleanMemoryText } from '../../../text-sanitize.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { iconForReferenceKind, MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import { formatMemoryDate } from '../page/data.ts'
import { formatDateTime } from '../state/local-time.ts'
import { extractFactReference } from '../state/model.ts'
import { ModelNotConfiguredBanner } from './MemoryEnginePanels.tsx'
import pageCss from '../page/MemoryPage.module.css'

/** One compiled topic card shown in the 'By topic' 2-column grid on Summary. */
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
  readonly segments: readonly {
    readonly text: string
    readonly sourceIndex?: number | undefined
    readonly fact?: MemoryExplorerFact | undefined
  }[]
  readonly citedFacts: readonly MemoryExplorerFact[]
  readonly cardLevelCitations?: boolean | undefined
  readonly footerLabel?: string | undefined
  readonly footerIcon?: MemoryIconName | undefined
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
function topicTitle(title: string, facts: readonly MemoryExplorerFact[], t: KnowledgeTranslate): string {
  if (title === 'Scope Summary') return t('memory.models.titleOverall')
  if (!title.startsWith('community:')) return formatCleanMemoryText(title)
  const counts = new Map<string, number>()
  for (const name of facts.flatMap(fact => fact.entities)) counts.set(name, (counts.get(name) ?? 0) + 1)
  const [most] = [...counts].sort((a, b) => b[1] - a[1])
  return most === undefined || title.startsWith('community:chronological') ? t('memory.models.titleOther') : formatCleanMemoryText(most[0])
}

function buildFooterFromFacts(facts: readonly MemoryExplorerFact[], t: KnowledgeTranslate): {
  readonly label: string
  readonly icon: MemoryIconName
} | undefined {
  const labels: string[] = []
  let sessionCount = 0
  let firstKind = 'doc'
  for (const fact of facts) {
    const ref = extractFactReference(fact)
    if (labels.length === 0) firstKind = ref.kind
    if (ref.label !== undefined && !labels.includes(ref.label)) {
      labels.push(ref.label)
    } else if (ref.clickableSession) {
      sessionCount += 1
    }
  }
  if (labels.length > 0) {
    return {
      label: labels.slice(0, 2).join(', '),
      icon: iconForReferenceKind(firstKind),
    }
  }
  if (sessionCount > 0) {
    return {
      label: t('memory.summary.sessionsCount', { count: sessionCount }),
      icon: 'message-square',
    }
  }
  return undefined
}

/**
 * Compile stored Mental Models and active facts into rich 'By topic' cards with numbered source citations.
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

    const cleanedContent = formatCleanMemoryText(model.content).trim()
    const segments = cleanedContent.length > 0 ? [{ text: cleanedContent }] : []

    const vis = topicVisual(topicTitle(model.title, explicitFacts, t), model.modelKind)
    const foot = buildFooterFromFacts(explicitFacts, t)
    const recordedUses = explicitFacts.reduce((sum, item) => sum + item.accessCount, 0)
    cards.push({
      id: model.modelId,
      title: topicTitle(model.title, explicitFacts, t),
      kind: model.modelKind,
      hue: vis.hue,
      icon: vis.icon,
      dirty: model.dirty,
      updatedAt: model.updatedAt,
      memoryCount: Math.max(model.sourceFactCount, explicitFacts.length),
      recordedUses,
      segments,
      citedFacts: explicitFacts,
      cardLevelCitations: true,
      ...(foot === undefined ? {} : { footerLabel: foot.label, footerIcon: foot.icon }),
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
      const top = bucket.items.slice(0, 3)
      const latestIso = bucket.items.reduce((acc, f) => (f.validFrom > acc ? f.validFrom : acc), bucket.items[0]?.validFrom ?? '')
      const vis = topicVisual(bucket.title)
      const foot = buildFooterFromFacts(bucket.items, t)
      const recordedUses = bucket.items.reduce((sum, item) => sum + item.accessCount, 0)
      cards.push({
        id: `topic:${key}`,
        title: bucket.title,
        hue: vis.hue,
        icon: vis.icon,
        dirty: false,
        updatedAt: latestIso,
        memoryCount: bucket.items.length,
        recordedUses,
        segments: top.map((fact, idx) => ({
          text: fact.statement,
          sourceIndex: idx + 1,
          fact,
        })),
        citedFacts: top,
        ...(foot === undefined ? {} : { footerLabel: foot.label, footerIcon: foot.icon }),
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
  readonly onOpenFactSource?: ((fact: MemoryExplorerFact) => void) | undefined
  readonly onOpenAdd?: (() => void) | undefined
  readonly onClearFilter?: (() => void) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  /** The Summaries section of All adds filters by kind and each summary's counts. */
  readonly detailed?: boolean | undefined
  readonly end?: ReactNode
}

/**
 * Render the 'By topic' 2-column vivid topic grid with numbered source citations, refresh, and empty invitation.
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
  onOpenFactSource,
  onOpenAdd,
  onClearFilter,
  onOpenOrsusModelSettings,
  detailed = false,
  end,
}: MemoryMentalModelsViewProps): ReactElement {
  const cards = useMemo(() => buildSummaryTopicCards(models, facts, t), [models, facts, t])
  const anyDirty = models.some(m => m.dirty)
  const [kind, setKind] = useState<'all' | MemoryExplorerMentalModelKind>('all')
  const byId = new Map(models.map(model => [model.modelId, model]))
  const shown = kind === 'all' ? cards : cards.filter(card => card.kind === kind)

  return (
    <section className={pageCss.summarySection} aria-label={t('memory.summary.byTopic')} data-memory-models-panel="">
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
        <div className={pageCss.inlineAlert} role="alert" data-models-refresh-error="">
          <span>{t('memory.models.refreshError', { detail: refreshError })}</span>
          <Button size="xs" variant="secondary" disabled={refreshing} onClick={onRefresh}>
            {t('retry')}
          </Button>
        </div>
      )}

      {!llmConfigured && (
        <ModelNotConfiguredBanner
          t={t}
          notice={t('memory.models.llmRequiredNotice')}
          marker={{ 'data-models-llm-required': '' }}
          onOpenOrsusModelSettings={onOpenOrsusModelSettings}
        />
      )}

      {detailed && <p className={pageCss.caption}>{t('memory.models.subtitle')}</p>}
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

      {detailed && cards.length > 0 && shown.length === 0 ? (
        <p className={pageCss.caption} data-mental-models-empty-filtered="">{t('memory.models.emptyFiltered')}</p>
      ) : cards.length === 0 ? (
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
          <div data-topic-invite="">
            <EmptyState
              compact
              illustration="memory"
              title={t('memory.summary.topicInviteTitle')}
              body={t('memory.summary.topicInviteBody')}
              {...onOpenAdd === undefined ? {} : {
                action: (
                  <Button size="md" variant="primary" icon={<MemoryIcon name="plus" size={14} />} onClick={onOpenAdd}>
                    {t('memory.header.add')}
                  </Button>
                ),
              }}
            />
          </div>
        )
      ) : (
        <div className={pageCss.topicGrid}>
          {shown.map(card => (
            <article
              key={card.id}
              className={pageCss.topicCard}
              data-topic-card={card.id}
              {...(card.kind === undefined ? {} : { 'data-mental-model-kind': card.kind })}
            >
              <div className={pageCss.topicHead}>
                <IconTile hue={card.hue} size={36} variant="tint" icon={<MemoryIcon name={card.icon} size={18} />} />
                <h3 className={pageCss.topicCardTitle}>{card.title}</h3>
                <span className={pageCss.topicCount}>
                  {card.memoryCount === 1
                    ? t('memory.summary.memoryOne')
                    : t('memory.summary.memoriesCount', { count: card.memoryCount })}
                </span>
              </div>

              <p className={pageCss.topicBody}>
                {card.segments.map((seg, idx) => {
                  const fact = seg.fact
                  const badge = seg.sourceIndex !== undefined && fact !== undefined ? (
                    <button
                      type="button"
                      className={pageCss.srcBadge}
                      data-source-number={seg.sourceIndex}
                      aria-label={t('memory.summary.openSourceNum', {
                        number: seg.sourceIndex,
                        label: extractFactReference(fact).label ?? fact.statement.slice(0, 36),
                      })}
                      onClick={() => { onOpenFactSource?.(fact) }}
                    >
                      {seg.sourceIndex}
                    </button>
                  ) : null
                  if (seg.text.length === 0) return <Fragment key={idx}>{badge}</Fragment>
                  const spaceIdx = seg.text.lastIndexOf(' ')
                  const prefix = spaceIdx >= 0 ? seg.text.slice(0, spaceIdx + 1) : ''
                  const lastWord = spaceIdx >= 0 ? seg.text.slice(spaceIdx + 1) : seg.text
                  return (
                    <Fragment key={idx}>
                      {idx > 0 ? ' ' : ''}
                      {prefix}
                      <span className={pageCss.nowrapWord}>
                        {lastWord}
                        {badge}
                      </span>
                    </Fragment>
                  )
                })}
              </p>

              {detailed && <ModelCounts t={t} model={byId.get(card.id)} />}
              {(card.footerLabel !== undefined
                || card.updatedAt.length > 0
                || card.recordedUses > 0
                || (card.cardLevelCitations === true && card.citedFacts.length > 0)) && (
                <div className={pageCss.topicFoot}>
                  <span className={pageCss.topicFootLead}>
                    {card.footerLabel !== undefined && card.footerIcon !== undefined && (
                      <span className={pageCss.topicFootSource}>
                        <span className={pageCss.topicFootIcon} aria-hidden="true">
                          <MemoryIcon name={card.footerIcon} size={13} />
                        </span>
                        <span className={pageCss.truncate}>{card.footerLabel}</span>
                      </span>
                    )}
                    {card.cardLevelCitations === true && card.citedFacts.length > 0 && (
                      <span className={pageCss.topicCitations}>
                        {card.citedFacts.map((fact, idx) => (
                          <button
                            key={fact.id}
                            type="button"
                            className={pageCss.srcBadge}
                            data-source-number={idx + 1}
                            aria-label={t('memory.summary.openSourceNum', {
                              number: idx + 1,
                              label: extractFactReference(fact).label ?? fact.statement.slice(0, 36),
                            })}
                            onClick={() => { onOpenFactSource?.(fact) }}
                          >
                            {idx + 1}
                          </button>
                        ))}
                      </span>
                    )}
                  </span>
                  {(card.recordedUses > 0 || card.updatedAt.length > 0) && (
                    <time
                      className={pageCss.topicFootDate}
                      dateTime={card.updatedAt || undefined}
                      title={card.updatedAt.length > 0 ? formatDateTime(card.updatedAt) : undefined}
                    >
                      {card.recordedUses > 0 && card.updatedAt.length > 0
                        ? t(card.recordedUses === 1 ? 'memory.topic.lastUsedOnce' : 'memory.topic.lastUsed', {
                          count: card.recordedUses,
                          date: formatMemoryDate(t, card.updatedAt),
                        })
                        : card.recordedUses > 0
                          ? t(card.recordedUses === 1 ? 'memory.figure.usedOnceTotal' : 'memory.figure.usedTimesTotal', {
                            count: card.recordedUses,
                          })
                          : t('memory.topic.updated', { date: formatMemoryDate(t, card.updatedAt) })}
                    </time>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {end}
    </section>
  )
}

function ModelCounts({ t, model }: {
  readonly t: KnowledgeTranslate
  readonly model: MemoryExplorerMentalModel | undefined
}): ReactElement | null {
  if (model === undefined) return null
  return (
    <div className={pageCss.topicFoot}>
      <span>{t('memory.models.sourcesMeta', { facts: model.sourceFactCount, observations: model.sourceObservationCount })}</span>
      {model.clusterCount !== undefined && model.clusterCount > 1 && <span>{t('memory.models.clusterBadge', { count: model.clusterCount })}</span>}
      {model.dirty && <span>{t('memory.models.dirtyBadge')}</span>}
    </div>
  )
}
