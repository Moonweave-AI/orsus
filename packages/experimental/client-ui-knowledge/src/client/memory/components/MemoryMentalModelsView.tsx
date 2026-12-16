/**
 * Summaries view (backed by all five Mental Model kinds) for Orsus Memory.
 * Renders evolving Profile, Timeline, Topic, Entity, and Environment summary pages
 * grounded in verified facts, with kind filter pills, manual LLM-native Reflect refresh, and
 * actionable `LLM_NOT_CONFIGURED` guidance.
 */

import { useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { MemoryExplorerMentalModel, MemoryExplorerMentalModelKind } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryMentalModelsView}. */
export interface MemoryMentalModelsViewProps {
  readonly t: KnowledgeTranslate
  readonly models: readonly MemoryExplorerMentalModel[]
  readonly refreshing: boolean
  readonly refreshError?: string | null | undefined
  readonly llmConfigured: boolean
  readonly onRefresh: () => void
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}

const KIND_ORDER: readonly MemoryExplorerMentalModelKind[] = [
  'profile',
  'timeline',
  'topic',
  'entity',
  'environment',
]

const KIND_LABELS: Readonly<Record<MemoryExplorerMentalModelKind, KnowledgeKey>> = {
  profile: 'memory.models.kind.profile',
  timeline: 'memory.models.kind.timeline',
  topic: 'memory.models.kind.topic',
  entity: 'memory.models.kind.entity',
  environment: 'memory.models.kind.environment',
}

const KIND_ICONS: Readonly<Record<MemoryExplorerMentalModelKind, MemoryIconName>> = {
  profile: 'globe',
  timeline: 'clock',
  topic: 'layers',
  entity: 'brain-circuit',
  environment: 'code',
}

function formatShortTimestamp(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Date(ts).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * Render memory summaries across all five Mental Model kinds (Profile, Timeline, Topic, Entity, and Environment)
 * with monochrome category filter pills and Reflect refresh.
 * @param props - models list, loading/LLM configuration state, and refresh/settings handlers.
 * @returns summaries view element.
 */
export function MemoryMentalModelsView({
  t,
  models,
  refreshing,
  refreshError,
  llmConfigured,
  onRefresh,
  onOpenOrsusModelSettings,
}: MemoryMentalModelsViewProps): ReactElement {
  const [selectedKind, setSelectedKind] = useState<'all' | MemoryExplorerMentalModelKind>('all')

  const countsByKind = useMemo(() => {
    const counts: Record<MemoryExplorerMentalModelKind, number> = {
      profile: 0,
      timeline: 0,
      topic: 0,
      entity: 0,
      environment: 0,
    }
    for (const item of models) {
      counts[item.modelKind] += 1
    }
    return counts
  }, [models])

  const visibleModels = useMemo(
    () => (selectedKind === 'all' ? models : models.filter(item => item.modelKind === selectedKind)),
    [models, selectedKind],
  )

  return (
    <div className={css.listPane} data-memory-models-panel="">
      <div className={css.listInner}>
        <div className={css.mentalModelsHeader}>
          <div className={css.mentalModelsIntro}>
            <h2 className={css.mentalModelsTitle}>{t('memory.models.title')}</h2>
            <p className={css.inspSub}>{t('memory.models.subtitle')}</p>
          </div>
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnAccent}`}
            disabled={refreshing}
            onClick={onRefresh}
          >
            <MemoryIcon name="sparkles" size={14} />
            <span>{refreshing ? t('memory.models.refreshing') : t('memory.models.refresh')}</span>
          </button>
        </div>

        {refreshError !== undefined && refreshError !== null && refreshError.length > 0 && (
          <div className={css.inlineNotice} role="alert" data-models-refresh-error="">
            <span>{t('memory.models.refreshError', { detail: refreshError })}</span>
            <button
              type="button"
              className={css.actionBtn}
              disabled={refreshing}
              onClick={onRefresh}
            >
              {t('retry')}
            </button>
          </div>
        )}

        {!llmConfigured && (
          <div className={css.llmNoticeBanner} role="alert" data-models-llm-required="">
            <span className={css.storageOptionTitle}>{t('memory.settings.llmNotConfiguredBanner')}</span>
            <p className={css.inspSub}>{t('memory.models.llmRequiredNotice')}</p>
            {onOpenOrsusModelSettings !== undefined && (
              <div className={css.actionRow}>
                <button
                  type="button"
                  className={`${css.actionBtn} ${css.actionBtnAccent}`}
                  onClick={onOpenOrsusModelSettings}
                >
                  {t('memory.settings.openOrsusModels')}
                </button>
              </div>
            )}
          </div>
        )}

        {models.length > 0 && (
          <div
            className={css.mentalModelsFilterBar}
            role="tablist"
            aria-label={t('memory.models.title')}
            data-mental-models-filter-bar=""
          >
            <button
              type="button"
              role="tab"
              aria-selected={selectedKind === 'all'}
              data-active={selectedKind === 'all' || undefined}
              data-filter-kind="all"
              className={css.mentalModelFilterPill}
              onClick={() => { setSelectedKind('all') }}
            >
              <span>{t('memory.models.filterAll')}</span>
              <span className={css.mentalModelFilterCount}>{models.length}</span>
            </button>
            {KIND_ORDER.map(kind => (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={selectedKind === kind}
                data-active={selectedKind === kind || undefined}
                data-filter-kind={kind}
                className={css.mentalModelFilterPill}
                onClick={() => { setSelectedKind(kind) }}
              >
                <MemoryIcon name={KIND_ICONS[kind]} size={12} />
                <span>{t(KIND_LABELS[kind])}</span>
                <span className={css.mentalModelFilterCount}>{countsByKind[kind]}</span>
              </button>
            ))}
          </div>
        )}

        {models.length === 0 ? (
          <div className={css.emptyCenter}>
            <span className={css.emptyIcon}><MemoryIcon name="sparkles" size={24} /></span>
            <h3 className={css.emptyTitle}>{t('memory.models.emptyTitle')}</h3>
            <p className={css.emptyBody}>{t('memory.models.emptyDesc')}</p>
          </div>
        ) : visibleModels.length === 0 ? (
          <div className={css.emptyCenter} data-mental-models-empty-filtered="">
            <span className={css.emptyIcon}>
              <MemoryIcon name={selectedKind === 'all' ? 'sparkles' : KIND_ICONS[selectedKind]} size={22} />
            </span>
            <p className={css.emptyBody}>{t('memory.models.emptyFiltered')}</p>
          </div>
        ) : (
          <div className={css.mentalModelsList}>
            {visibleModels.map(item => (
              <article
                key={item.modelId}
                className={css.mentalModelCard}
                data-mental-model-kind={item.modelKind}
              >
                <div className={css.mentalModelHead}>
                  <div className={css.mentalModelTitleRow}>
                    <span className={`${css.statusBadge} ${css.mentalModelKindBadge}`}>
                      <MemoryIcon name={KIND_ICONS[item.modelKind]} size={12} />
                      <span>{t(KIND_LABELS[item.modelKind])}</span>
                    </span>
                    <h3 className={css.mentalModelTitle}>{item.title}</h3>
                  </div>
                  <div className={css.mentalModelBadges}>
                    {item.clusterCount !== undefined && item.clusterCount > 1 && (
                      <span className={css.statusBadge} data-mental-model-cluster-count={item.clusterCount}>
                        {t('memory.models.clusterBadge', { count: item.clusterCount })}
                      </span>
                    )}
                    {item.dirty && (
                      <span className={css.statusBadge}>{t('memory.models.dirtyBadge')}</span>
                    )}
                    <span className={`${css.statusBadge} ${css.propMono}`}>
                      {t('memory.models.versionBadge', { version: item.version })}
                    </span>
                  </div>
                </div>
                <p className={css.mentalModelBody}>{item.content}</p>
                <div className={css.mentalModelFoot}>
                  <span className={css.inspSub}>
                    {t('memory.models.sourcesMeta', {
                      facts: item.sourceFactCount,
                      observations: item.sourceObservationCount,
                    })}
                  </span>
                  <span className={`${css.inspSub} ${css.propMono}`}>{formatShortTimestamp(item.updatedAt)}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
