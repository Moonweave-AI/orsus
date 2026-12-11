/**
 * Consolidated Knowledge & Mental Models view for Orsus Memory v3.
 * Renders evolving Scope Profile, Entity, and Topic reflection pages grounded in verified facts,
 * with manual LLM-native Reflect refresh and actionable `LLM_NOT_CONFIGURED` guidance.
 */

import type { ReactElement } from 'react'
import type { MemoryExplorerMentalModel, MemoryExplorerMentalModelKind } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryMentalModelsView}. */
export interface MemoryMentalModelsViewProps {
  readonly t: KnowledgeTranslate
  readonly models: readonly MemoryExplorerMentalModel[]
  readonly refreshing: boolean
  readonly llmConfigured: boolean
  readonly onRefresh: () => void
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}

const KIND_LABELS: Readonly<Record<MemoryExplorerMentalModelKind, KnowledgeKey>> = {
  profile: 'memory.models.kind.profile',
  entity: 'memory.models.kind.entity',
  topic: 'memory.models.kind.topic',
}

function formatShortTimestamp(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Date(ts).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * Render consolidated v3 Mental Models (Scope Profile, Entity, and Topic pages) with Reflect refresh.
 * @param props - models list, loading/LLM configuration state, and refresh/settings handlers.
 * @returns consolidated knowledge view element.
 */
export function MemoryMentalModelsView({
  t,
  models,
  refreshing,
  llmConfigured,
  onRefresh,
  onOpenOrsusModelSettings,
}: MemoryMentalModelsViewProps): ReactElement {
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

        {models.length === 0 ? (
          <div className={css.emptyCenter}>
            <span className={css.emptyIcon}><MemoryIcon name="sparkles" size={24} /></span>
            <h3 className={css.emptyTitle}>{t('memory.models.emptyTitle')}</h3>
            <p className={css.emptyBody}>{t('memory.models.emptyDesc')}</p>
          </div>
        ) : (
          <div className={css.mentalModelsList}>
            {models.map(item => (
              <article
                key={item.modelId}
                className={css.mentalModelCard}
                data-mental-model-kind={item.modelKind}
              >
                <div className={css.mentalModelHead}>
                  <div className={css.mentalModelTitleRow}>
                    <span className={css.statusBadge}>{t(KIND_LABELS[item.modelKind])}</span>
                    <h3 className={css.mentalModelTitle}>{item.title}</h3>
                  </div>
                  <div className={css.mentalModelBadges}>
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
