/** Rich collapsible Memory Process Trace card rendered inside chat tool rows. */

import { memo, type ReactElement } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { MemoryToolKey } from '../../locales.ts'
import { memoryForgetStatusKeys, memoryRecallCounts } from '../models/memory-process-model.ts'
import type {
  MemoryProcessCardModel,
  MemoryTraceContradiction,
  MemoryTraceKind,
  MemoryTraceLayer,
  MemoryTraceScoreItem,
  MemoryTraceTrust,
} from '../models/memory-process-model.ts'
import css from './MemoryProcessCard.module.css'

/** Props for {@link MemoryProcessCard}. */
export interface MemoryProcessCardProps {
  /** Normalized memory trace model derived from persisted metadata/result JSON. */
  readonly model: MemoryProcessCardModel
  /** Localized translator bound to the `toolMemory` namespace. */
  readonly tm: TranslateNS<'toolMemory'>
}

function layerKey(layer: MemoryTraceLayer): MemoryToolKey {
  switch (layer) {
    case 'session': return 'layer.session'
    case 'agent': return 'layer.agent'
    case 'project': return 'layer.project'
    case 'space': return 'layer.space'
    case 'global': return 'layer.global'
  }
}

function kindKey(kind: MemoryTraceKind): MemoryToolKey {
  switch (kind) {
    case 'fact': return 'kind.fact'
    case 'episode': return 'kind.episode'
    case 'procedure': return 'kind.procedure'
    case 'preference': return 'kind.preference'
  }
}

function trustKey(trust: MemoryTraceTrust): MemoryToolKey {
  switch (trust) {
    case 'verified': return 'trust.verified'
    case 'internal': return 'trust.internal'
    case 'untrusted': return 'trust.untrusted'
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(100, Math.round(value * 100))
}

function formatScore(value: number): string {
  return value.toFixed(2)
}

function ContradictionList({
  items,
  tm,
}: {
  readonly items: readonly MemoryTraceContradiction[]
  readonly tm: TranslateNS<'toolMemory'>
}): ReactElement | null {
  if (items.length === 0) return null
  return (
    <div className={css.section} data-memory-contradictions>
      <span className={css.sectionLabel}>{tm('section.contradictions')}</span>
      {items.map((item, idx) => (
        <div key={`${item.entity}:${item.predicate}:${idx}`} className={css.alertBox} role="note">
          <span className={css.alertTitle}>{`${item.entity} · ${item.predicate}`}</span>
          <div className={css.pillRow}>
            <span className={css.metricPill}>{tm('contradiction.preferred', { id: item.preferred })}</span>
            <span className={css.metricPill}>{tm('contradiction.members', { count: item.facts.length })}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function ScoreBreakdownItem({
  item,
  tm,
}: {
  readonly item: MemoryTraceScoreItem
  readonly tm: TranslateNS<'toolMemory'>
}): ReactElement {
  const stages: readonly { readonly key: MemoryToolKey; readonly value: number }[] = [
    { key: 'stage.ppr', value: item.ppr },
    { key: 'stage.fts', value: item.fts },
    { key: 'stage.vector', value: item.vector },
    { key: 'stage.recency', value: item.recency },
    { key: 'stage.trust', value: item.trustWeight },
  ]
  return (
    <li className={css.scoreItem} data-memory-score-item={item.factId}>
      <div className={css.scoreItemHeader}>
        <span className={css.statement}>{item.statement}</span>
        <span className={css.totalBadge}>{`${tm('stage.total')} ${formatScore(item.total)}`}</span>
      </div>
      <div className={css.pillRow}>
        <span className={css.layerPill}>{tm(layerKey(item.scopeLayer))}</span>
        <span className={css.metricPill}>{tm(trustKey(item.trust))}</span>
      </div>
      <div className={css.stageGrid}>
        {stages.map(stage => (
          <div key={stage.key} className={css.stageCell}>
            <div className={css.stageHead}>
              <span>{tm(stage.key)}</span>
              <span>{formatScore(stage.value)}</span>
            </div>
            <div className={css.stageBar}>
              <div className={css.stageFill} style={{ width: `${clampPercent(stage.value)}%` }} />
            </div>
          </div>
        ))}
      </div>
    </li>
  )
}

/**
 * Render the expanded Memory Process Trace card showing retrieval pipelines, scoring bars, token packing,
 * contradiction alerts, written memory records, and sleep-time consolidation diffs.
 * @param props - normalized trace model and localized translator.
 * @returns the Memory Process Trace card.
 */
export const MemoryProcessCard = memo(function MemoryProcessCard({ model, tm }: MemoryProcessCardProps): ReactElement {
  if (model.operation === 'recall') {
    const counts = memoryRecallCounts(model, tm)
    const budgetPercent = model.tokenBudgetMax > 0
      ? Math.min(100, Math.round((model.tokenBudgetUsed / model.tokenBudgetMax) * 100))
      : 0
    return (
      <div className={css.card} data-memory-trace="recall" aria-label={tm('aria.traceCard')}>
        <div className={css.section}>
          <span className={css.sectionLabel}>{tm('section.query')}</span>
          <div className={css.pillRow}>
            {model.scopesSearched.map(scope => (
              <span key={`${scope.layer}:${scope.id}`} className={css.layerPill} data-memory-layer={scope.layer}>
                {tm(layerKey(scope.layer))}
              </span>
            ))}
            {counts.map(label => <span key={label} className={css.metricPill}>{label}</span>)}
            {model.pprHops > 0 && (
              <span className={css.metricPill}>{tm('metric.hops', { hops: model.pprHops })}</span>
            )}
            <span className={css.metricPill}>{tm('metric.candidates', { count: model.candidatesEvaluated })}</span>
            <span className={css.metricPill}>{tm('metric.duration', { ms: Math.round(model.durationMs) })}</span>
            <span className={css.metricPill}>{tm(trustKey(model.trustFloor))}</span>
          </div>
        </div>

        {model.seedEntities.length > 0 && (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.seeds')}</span>
            <div className={css.pillRow}>
              {model.seedEntities.map(entity => (
                <span key={entity} className={css.pill}>{entity}</span>
              ))}
            </div>
          </div>
        )}

        {model.tokenBudgetMax > 0 && (
          <div className={css.section}>
            <div className={css.budgetHeader}>
              <span className={css.sectionLabel}>{tm('section.budget')}</span>
              <span>
                {tm('metric.tokens', { used: model.tokenBudgetUsed, max: model.tokenBudgetMax })}
                {model.omitted > 0 ? ` · ${tm('metric.omitted', { count: model.omitted })}` : ''}
              </span>
            </div>
            <div className={css.budgetTrack}>
              <div className={css.budgetFill} style={{ width: `${budgetPercent}%` }} />
            </div>
          </div>
        )}

        <ContradictionList items={model.contradictions} tm={tm} />

        {model.scoreBreakdown.length > 0 ? (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.scoring')}</span>
            <ul className={css.scoreList}>
              {model.scoreBreakdown.map(item => (
                <ScoreBreakdownItem key={item.factId} item={item} tm={tm} />
              ))}
            </ul>
          </div>
        ) : model.recalledFacts.length > 0 ? (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.recalled')}</span>
            <ul className={css.scoreList}>
              {model.recalledFacts.map(item => <li key={item.id} className={css.statement}>{item.statement}</li>)}
            </ul>
          </div>
        ) : counts.length === 0 && model.tokenBudgetUsed === 0 && model.omitted === 0 && (
          <p className={css.emptyText}>{tm('empty.hits')}</p>
        )}
        {model.unresolvedGaps.length > 0 && (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.gaps')}</span>
            {model.unresolvedGaps.map(gap => <p key={gap} className={css.summaryText}>{gap}</p>)}
          </div>
        )}
      </div>
    )
  }

  if (model.operation === 'remember') {
    return (
      <div className={css.card} data-memory-trace="remember" aria-label={tm('aria.traceCard')}>
        <div className={css.section}>
          <span className={css.sectionLabel}>{tm('section.written')}</span>
          <ul className={css.scoreList}>
            {model.writtenRecords.map(record => (
              <li key={record.id} className={css.scoreItem} data-memory-written={record.id}>
                <span className={css.statement}>{record.statement}</span>
                <div className={css.pillRow}>
                  {record.scopeLayer !== undefined && (
                    <span className={css.layerPill}>{tm(layerKey(record.scopeLayer))}</span>
                  )}
                  <span className={css.metricPill}>{tm(kindKey(record.kind))}</span>
                  <span className={css.metricPill}>{tm(trustKey(record.trust))}</span>
                  {record.entities.map(entity => (
                    <span key={entity} className={css.pill}>{entity}</span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
        {model.relations.length > 0 && (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.relations')}</span>
            <div className={css.pillRow}>
              {model.relations.map((rel, idx) => (
                <span key={`${rel.sourceEntity}:${rel.relation}:${rel.targetEntity}:${idx}`} className={css.relationChip}>
                  {`${rel.sourceEntity} — ${rel.relation} → ${rel.targetEntity}`}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  if (model.operation === 'forget') {
    const receipt = model.deletionReceipt
    return (
      <div className={css.card} data-memory-trace="forget" aria-label={tm('aria.traceCard')}>
        <div className={css.section}>
          <span className={css.sectionLabel}>{tm('section.forget')}</span>
          <div className={css.pillRow}>
            <span className={css.layerPill}>{tm(memoryForgetStatusKeys[model.status])}</span>
            {model.restorable && <span className={css.metricPill}>{tm('badge.restorable')}</span>}
            <span className={css.pill}>{model.factId}</span>
          </div>
          {model.reason !== '' && <p className={css.summaryText}>{model.reason}</p>}
        </div>
        {receipt !== undefined && (
          <div className={css.section}>
            <span className={css.sectionLabel}>{tm('section.receipt')}</span>
            <span className={css.statement}>{receipt.id}</span>
            <div className={css.pillRow}>
              <span className={css.metricPill}>{tm(receipt.facts === 1 ? 'metric.fact' : 'metric.facts', { count: receipt.facts })}</span>
              <span className={css.metricPill}>{tm(receipt.observations === 1 ? 'metric.observation' : 'metric.observations', { count: receipt.observations })}</span>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={css.card} data-memory-trace="consolidate" aria-label={tm('aria.traceCard')}>
      <div className={css.section}>
        <span className={css.sectionLabel}>{tm('section.consolidation')}</span>
        <div className={css.pillRow}>
          <span className={css.layerPill}>{tm(layerKey(model.scopeLayer))}</span>
          <span className={css.metricPill}>{tm('metric.promoted', { count: model.promoted })}</span>
          <span className={css.metricPill}>{tm('metric.merged', { count: model.merged })}</span>
          <span className={css.metricPill}>{tm('metric.invalidated', { count: model.invalidatedCount })}</span>
          <span className={css.metricPill}>{tm('metric.decayed', { count: model.decayed })}</span>
        </div>
        {model.summary !== '' && <p className={css.summaryText}>{model.summary}</p>}
      </div>
      <ContradictionList items={model.contradictions} tm={tm} />
    </div>
  )
})
