/**
 * Linear + Raycast structured List, Review Queue, Entities Directory, and Sources stream.
 * Renders hairline-separated 2-line rows with readable conversation titles, keyboard-accessible
 * `<Menu>` row actions, Shift/Cmd multi-select batch bar, and cursor-based pagination.
 */

import { memo, useMemo, useState } from 'react'
import type { MouseEvent, ReactElement } from 'react'
import { Menu, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBatchAction,
  MemoryExplorerEnvironmentFingerprint,
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerProceduralSkill,
  MemoryExplorerProcedureReviewDecision,
  MemoryExplorerProcedureValidationStatus,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { iconForObjectKind, iconForReferenceKind, MemoryIcon } from '../design/icons.tsx'
import {
  extractFactReference,
  type MemoryGraphNode,
  type MemoryGroupBy,
  type MemoryNavSection,
  type MemorySelection,
} from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryList}. */
export interface MemoryListProps {
  readonly t: KnowledgeTranslate
  readonly section: MemoryNavSection
  readonly facts: readonly MemoryExplorerFact[]
  readonly nodes: readonly MemoryGraphNode[]
  readonly episodes: readonly MemoryExplorerEpisode[]
  readonly governanceQueue: readonly MemoryExplorerGovernanceItem[]
  readonly proceduralSkills?: readonly MemoryExplorerProceduralSkill[] | undefined
  readonly recalledFactIds?: ReadonlySet<string> | undefined
  readonly groupBy: MemoryGroupBy
  readonly selection: MemorySelection
  readonly filtering: boolean
  readonly hasNextPage: boolean
  readonly loadingMore: boolean
  readonly loadMoreError: string | null
  readonly onSelectFact: (factId: string, multiToggle: boolean) => void
  readonly onEditFact: (factId: string) => void
  readonly onSelectNode: (nodeId: string) => void
  readonly onExploreNodeLocal: (nodeId: string) => void
  readonly onClearSelection: () => void
  readonly onPinFact: (factId: string, pinned: boolean) => void
  readonly onPauseFact: (factId: string, paused: boolean) => void
  readonly onVerifyFact: (factId: string) => void
  readonly onForgetFact: (factId: string) => void
  readonly onRestoreFact: (factId: string) => void
  readonly onBatchAction: (factIds: readonly string[], action: MemoryExplorerBatchAction) => void
  readonly onResolveGovernance: (itemId: string, action: 'approve' | 'keep-existing' | 'reject') => void
  readonly onReviewProcedure?: ((
    procedureId: string, decision: MemoryExplorerProcedureReviewDecision, replacementSteps?: readonly string[],
  ) => Promise<boolean>) | undefined
  readonly onLoadMore: () => void
  readonly onClearFilters: () => void
  readonly onOpenCreate: () => void
  readonly onForgetSource?: ((episodeId: string) => void) | undefined
  readonly onOpenSession?: ((sessionId: string, seq: number) => void) | undefined
}

const LAYER_KEYS: Readonly<Record<MemoryExplorerLayer, KnowledgeKey>> = {
  global: 'memory.layer.global',
  space: 'memory.layer.space',
  project: 'memory.layer.project',
  agent: 'memory.layer.agent',
  session: 'memory.layer.session',
}

const KIND_KEYS: Readonly<Record<MemoryExplorerKind, KnowledgeKey>> = {
  fact: 'memory.kind.fact',
  preference: 'memory.kind.preference',
  procedure: 'memory.kind.procedure',
  episode: 'memory.kind.episode',
}

const ENTITY_TYPE_KEYS: Readonly<Record<string, KnowledgeKey>> = {
  person: 'memory.entityType.person',
  agent: 'memory.entityType.agent',
  project: 'memory.entityType.project',
  document: 'memory.entityType.document',
  technology: 'memory.entityType.technology',
  concept: 'memory.entityType.concept',
}

const SKILL_STATUS_KEYS: Readonly<Record<MemoryExplorerProcedureValidationStatus, KnowledgeKey>> = {
  candidate: 'memory.review.skillStatus.candidate',
  sandbox_validated: 'memory.review.skillStatus.sandbox_validated',
  in_use: 'memory.review.skillStatus.in_use',
  deprecated: 'memory.review.skillStatus.deprecated',
}

function isRealSessionId(sessionId: string): boolean {
  return !sessionId.startsWith('page:')
    && !sessionId.startsWith('comms:')
    && !sessionId.startsWith('project:')
    && !sessionId.startsWith('task:')
    && !sessionId.startsWith('goal:')
    && !sessionId.startsWith('explorer:')
}

function inferSourceChipKey(sourceSessionId: string): KnowledgeKey {
  if (sourceSessionId.startsWith('page:')) return 'memory.sourceChip.page'
  if (sourceSessionId.startsWith('comms:')) return 'memory.sourceChip.comms'
  if (sourceSessionId.startsWith('project:')) return 'memory.sourceChip.project'
  if (sourceSessionId.startsWith('task:')) return 'memory.sourceChip.task'
  if (sourceSessionId.startsWith('goal:')) return 'memory.sourceChip.goal'
  if (sourceSessionId.startsWith('explorer:')) return 'memory.sourceChip.manual'
  return 'memory.sourceChip.session'
}

function formatRelativeTime(iso: string, t: KnowledgeTranslate): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return iso.slice(0, 10)
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return t('memory.time.justNow')
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return t('memory.time.minutesAgo', { count: diffMin })
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return t('memory.time.hoursAgo', { count: diffHours })
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 30) return t('memory.time.daysAgo', { count: diffDays })
  return iso.slice(0, 10)
}

function renderEnvironmentFingerprintChips(
  t: KnowledgeTranslate,
  parsed: MemoryExplorerEnvironmentFingerprint | undefined,
  raw: string | undefined,
): ReactElement | null {
  const chips: { readonly key: string; readonly label: string }[] = []
  if (parsed !== undefined) {
    if (parsed.os !== undefined) chips.push({ key: 'os', label: `${t('memory.procedures.envOs')}: ${parsed.os}` })
    if (parsed.arch !== undefined) chips.push({ key: 'arch', label: `${t('memory.procedures.envArch')}: ${parsed.arch}` })
    if (parsed.appName !== undefined) chips.push({ key: 'app', label: `${t('memory.procedures.envApp')}: ${parsed.appName}` })
    if (parsed.appBundleId !== undefined) chips.push({ key: 'bundle', label: `${t('memory.procedures.envBundle')}: ${parsed.appBundleId}` })
    if (parsed.appVersion !== undefined) chips.push({ key: 'ver', label: `${t('memory.procedures.envVersion')}: ${parsed.appVersion}` })
    if (parsed.displayScale !== undefined) {
      chips.push({ key: 'scale', label: t('memory.procedures.envScale', { scale: String(parsed.displayScale) }) })
    }
  }
  const fallback = raw?.trim() ?? parsed?.raw.trim() ?? ''
  if (chips.length === 0 && fallback.length === 0) return null
  return (
    <div className={css.skillSection} data-skill-env-fingerprint="">
      <span className={css.reviewColLabel}>{t('memory.procedures.envHeading')}</span>
      <div className={css.chipRow}>
        {chips.length > 0
          ? chips.map(chip => <span key={chip.key} className={`${css.tagPill} ${css.propMono}`}>{chip.label}</span>)
          : <span className={`${css.tagPill} ${css.propMono}`}>{fallback}</span>}
      </div>
    </div>
  )
}

/**
 * Render the active List-family surface: Memories list, Review queue, Procedures, Entities directory, or Sources stream.
 * @param props - filtered items, selection state, pagination controls, and action handlers.
 * @returns scrollable list container.
 */
function MemoryListImpl({
  t,
  section,
  facts,
  nodes,
  episodes,
  governanceQueue,
  proceduralSkills = [],
  recalledFactIds,
  groupBy,
  selection,
  filtering,
  hasNextPage,
  loadingMore,
  loadMoreError,
  onSelectFact,
  onEditFact,
  onSelectNode,
  onExploreNodeLocal,
  onClearSelection,
  onPinFact,
  onPauseFact,
  onVerifyFact,
  onForgetFact,
  onRestoreFact,
  onBatchAction,
  onResolveGovernance,
  onReviewProcedure,
  onLoadMore,
  onClearFilters,
  onOpenCreate,
  onForgetSource,
  onOpenSession,
}: MemoryListProps): ReactElement {
  const [openMenuFactId, setOpenMenuFactId] = useState<string | null>(null)

  const [replacement, setReplacement] = useState<{ id: string; text: string } | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const steps = replacement?.text.split('\n').map(step => step.trim()).filter(Boolean) ?? []
  const review = async (id: string, decision: MemoryExplorerProcedureReviewDecision): Promise<void> => {
    if (reviewing || onReviewProcedure === undefined) return
    setReviewing(true)
    try {
      const saved = await onReviewProcedure(id, decision, decision === 'supersede' ? steps : undefined)
      if (saved) setReplacement(null)
    } finally {
      setReviewing(false)
    }
  }

  const selectedFactIds = useMemo(() => {
    if (selection.kind === 'fact') return new Set([selection.id])
    if (selection.kind === 'multi-facts') return new Set(selection.ids)
    return new Set<string>()
  }, [selection])

  const selectedNodeId = selection.kind === 'node' ? selection.id : null

  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ key: 'all', title: '', items: facts }]
    const now = Date.now()
    const dayAgo = now - 86_400_000
    const weekAgo = now - 7 * 86_400_000
    const buckets = new Map<string, { title: string; items: MemoryExplorerFact[] }>()

    for (const fact of facts) {
      let key: string
      let title: string
      if (groupBy === 'type') {
        key = fact.kind
        title = t(KIND_KEYS[fact.kind])
      } else if (groupBy === 'scope') {
        key = fact.scopeLayer
        title = t(LAYER_KEYS[fact.scopeLayer])
      } else {
        const ts = Date.parse(fact.validFrom) || 0
        if (ts >= dayAgo) { key = 'today'; title = t('memory.group.today') }
        else if (ts >= weekAgo) { key = 'week'; title = t('memory.group.week') }
        else { key = 'earlier'; title = t('memory.group.earlier') }
      }
      const bucket = buckets.get(key)
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set(key, { title, items: [fact] })
    }
    return [...buckets.entries()].map(([key, bucket]) => ({ key, title: bucket.title, items: bucket.items }))
  }, [facts, groupBy, t])

  // 1. Review Queue (Contradictions + Protected-fact Governance Proposals)
  if (section === 'review') {
    const pending = governanceQueue.filter(item => item.status === 'pending')
    if (pending.length === 0) {
      return (
        <div className={css.emptyCenter}>
          <span className={css.emptyIcon}><MemoryIcon name="shield-check" size={28} /></span>
          <h2 className={css.emptyTitle}>{t('memory.review.emptyTitle')}</h2>
          <p className={css.emptyBody}>{t('memory.review.emptyBody')}</p>
        </div>
      )
    }
    return (
      <div className={css.listScroll}>
        <div className={css.listInner}>
          <div className={css.reviewList}>
            {pending.map((item) => {
              const kindLabel = item.kind === 'contradiction'
                ? t('memory.review.contradiction')
                : item.kind === 'disputed-fact'
                  ? t('memory.review.disputedFact')
                  : item.kind === 'skill-contract'
                    ? t('memory.review.skillContract')
                    : item.kind === 'deletion-request'
                      ? t('memory.review.deletionRequest')
                      : t('memory.review.protectedUpdate')
              const skill = item.skillContract
              return (
                <article key={item.id} className={css.reviewItem} data-governance-item={item.id}>
                  <div className={css.reviewHeader}>
                    <h3 className={css.reviewTitle}>
                      {item.entity !== undefined ? `${item.entity}${item.predicate !== undefined ? ` · ${item.predicate}` : ''}` : kindLabel}
                    </h3>
                    <span className={css.rowTime}>{kindLabel}</span>
                  </div>
                  {item.reason !== undefined && <p className={css.reviewReason}>{item.reason}</p>}
                  {skill !== undefined ? (
                    <div className={css.skillContractBox} data-skill-contract={skill.procedureId}>
                      <div className={css.settingsCardHead}>
                        <span className={css.reviewColLabel}>{t('memory.review.skillGoal')}</span>
                        <span className={css.statusBadge}>{t(SKILL_STATUS_KEYS[skill.validationStatus])}</span>
                      </div>
                      <p className={css.reviewColText}>{skill.goalType}</p>
                      {skill.preconditions.length > 0 && (
                        <div className={css.skillSection}>
                          <span className={css.reviewColLabel}>{t('memory.review.skillPreconditions')}</span>
                          <ul className={css.skillOrderedList}>
                            {skill.preconditions.map((pre, idx) => <li key={idx}>{pre}</li>)}
                          </ul>
                        </div>
                      )}
                      {skill.steps.length > 0 && (
                        <div className={css.skillSection}>
                          <span className={css.reviewColLabel}>{t('memory.review.skillSteps')}</span>
                          <ol className={css.skillOrderedList}>
                            {skill.steps.map((step, idx) => <li key={idx}>{step}</li>)}
                          </ol>
                        </div>
                      )}
                      {skill.postconditions.length > 0 && (
                        <div className={css.skillSection}>
                          <span className={css.reviewColLabel}>{t('memory.review.skillPostconditions')}</span>
                          <ul className={css.skillOrderedList}>
                            {skill.postconditions.map((post, idx) => <li key={idx}>{post}</li>)}
                          </ul>
                        </div>
                      )}
                      {skill.failureSignals !== undefined && skill.failureSignals.length > 0 && (
                        <div className={css.skillSection}>
                          <span className={css.reviewColLabel}>{t('memory.procedures.failureSignals')}</span>
                          <ul className={css.skillOrderedList}>
                            {skill.failureSignals.map((sig, idx) => <li key={idx}>{sig}</li>)}
                          </ul>
                        </div>
                      )}
                      {skill.recovery !== undefined && skill.recovery.length > 0 && (
                        <div className={css.skillSection}>
                          <span className={css.reviewColLabel}>{t('memory.procedures.recovery')}</span>
                          <ul className={css.skillOrderedList}>
                            {skill.recovery.map((step, idx) => <li key={idx}>{step}</li>)}
                          </ul>
                        </div>
                      )}
                      {renderEnvironmentFingerprintChips(t, skill.parsedEnvironment, skill.environmentFingerprint)}
                    </div>
                  ) : (
                    <div className={css.reviewDiff}>
                      <div className={css.reviewCol}>
                        <span className={css.reviewColLabel}>{t('memory.review.existing')}</span>
                        <p className={css.reviewColText}>{item.existingStatement ?? t('memory.graph.tsNone')}</p>
                      </div>
                      <div className={css.reviewCol}>
                        <span className={css.reviewColLabel}>{t('memory.review.incoming')}</span>
                        <p className={css.reviewColText}>{item.candidateStatement ?? t('memory.graph.tsNone')}</p>
                      </div>
                    </div>
                  )}
                  {item.sourceCitations !== undefined && item.sourceCitations.length > 0 && (
                    <div className={css.citationList}>
                      <span className={css.reviewColLabel}>{t('memory.review.citationsHeading')}</span>
                      {item.sourceCitations.slice(0, 4).map((cite, idx) => (
                        <div key={`${cite.ref}:${idx}`} className={css.citationCard}>
                          {cite.ref.length > 0 && <span className={css.inspSub}>{cite.ref}</span>}
                          <p className={css.citationExcerpt}>{cite.excerpt}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className={css.reviewActions}>
                    <button
                      type="button"
                      className={`${css.actionBtn} ${css.actionBtnAccent}`}
                      onClick={() => { onResolveGovernance(item.id, 'approve') }}
                    >
                      {skill !== undefined ? t('memory.review.approveSkill') : t('memory.review.approve')}
                    </button>
                    {skill === undefined && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        onClick={() => { onResolveGovernance(item.id, 'keep-existing') }}
                      >
                        {t('memory.review.keepExisting')}
                      </button>
                    )}
                    <button
                      type="button"
                      className={css.actionBtn}
                      onClick={() => { onResolveGovernance(item.id, 'reject') }}
                    >
                      {skill !== undefined ? t('memory.review.rejectSkill') : t('memory.review.reject')}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  // 1b. Learned CUA Procedures (candidate, sandbox_validated, in_use, deprecated)
  if (section === 'procedures') {
    if (proceduralSkills.length === 0) {
      return (
        <div className={css.emptyCenter} data-memory-procedures-panel="">
          <span className={css.emptyIcon}><MemoryIcon name="code" size={28} /></span>
          <h2 className={css.emptyTitle}>{t('memory.procedures.emptyTitle')}</h2>
          <p className={css.emptyBody}>{t('memory.procedures.emptyBody')}</p>
        </div>
      )
    }
    return (
      <div className={css.listScroll} data-memory-procedures-panel="">
        <div className={css.listInner}>
          <div className={css.reviewList}>
            {proceduralSkills.map(skill => (
              <article
                key={skill.procedureId}
                className={css.reviewItem}
                data-procedure-item={skill.procedureId}
                data-procedure-status={skill.validationStatus}
              >
                <div className={css.reviewHeader}>
                  <h3 className={css.reviewTitle}>{skill.goalType}</h3>
                  <span className={css.statusBadge}>{t(SKILL_STATUS_KEYS[skill.validationStatus])}</span>
                </div>
                <span className={css.inspSub}>
                  {t('memory.procedures.supportMeta', {
                    runs: skill.supportRunsCount,
                    counterexamples: skill.counterexamplesCount,
                    revision: skill.revision,
                  })}
                </span>
                <div className={css.skillContractBox}>
                  {renderEnvironmentFingerprintChips(t, skill.parsedEnvironment, skill.environmentFingerprint)}
                  {skill.preconditions.length > 0 && (
                    <div className={css.skillSection}>
                      <span className={css.reviewColLabel}>{t('memory.review.skillPreconditions')}</span>
                      <ul className={css.skillOrderedList}>
                        {skill.preconditions.map((pre, idx) => <li key={idx}>{pre}</li>)}
                      </ul>
                    </div>
                  )}
                  {skill.steps.length > 0 && (
                    <div className={css.skillSection}>
                      <span className={css.reviewColLabel}>{t('memory.review.skillSteps')}</span>
                      <ol className={css.skillOrderedList}>
                        {skill.steps.map((step, idx) => <li key={idx}>{step}</li>)}
                      </ol>
                    </div>
                  )}
                  {skill.postconditions.length > 0 && (
                    <div className={css.skillSection}>
                      <span className={css.reviewColLabel}>{t('memory.review.skillPostconditions')}</span>
                      <ul className={css.skillOrderedList}>
                        {skill.postconditions.map((post, idx) => <li key={idx}>{post}</li>)}
                      </ul>
                    </div>
                  )}
                  {skill.failureSignals.length > 0 && (
                    <div className={css.skillSection}>
                      <span className={css.reviewColLabel}>{t('memory.procedures.failureSignals')}</span>
                      <ul className={css.skillOrderedList}>
                        {skill.failureSignals.map((sig, idx) => <li key={idx}>{sig}</li>)}
                      </ul>
                    </div>
                  )}
                  {skill.recovery.length > 0 && (
                    <div className={css.skillSection}>
                      <span className={css.reviewColLabel}>{t('memory.procedures.recovery')}</span>
                      <ul className={css.skillOrderedList}>
                        {skill.recovery.map((step, idx) => <li key={idx}>{step}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
                {skill.sourceCitations !== undefined && skill.sourceCitations.length > 0 && (
                  <div className={css.citationList}>
                    <span className={css.reviewColLabel}>{t('memory.review.citationsHeading')}</span>
                    {skill.sourceCitations.slice(0, 3).map((cite, idx) => (
                      <div key={`${cite.ref}:${idx}`} className={css.citationCard}>
                        {cite.ref.length > 0 && <span className={css.inspSub}>{cite.ref}</span>}
                        <p className={css.citationExcerpt}>{cite.excerpt}</p>
                      </div>
                    ))}
                  </div>
                )}
                {onReviewProcedure !== undefined && (replacement?.id === skill.procedureId ? (
                  <div className={css.skillSection}>
                    <label className={css.reviewColLabel}>
                      {t('memory.procedures.replacementSteps')}
                      {skill.backedByCuaFact === true && <span className={css.inspSub}>{t('memory.procedures.textOnly')}</span>}
                      <textarea
                        className={css.inspEditInput}
                        rows={5}
                        value={replacement.text}
                        disabled={reviewing}
                        onChange={(event) => { setReplacement({ id: skill.procedureId, text: event.target.value }) }}
                      />
                    </label>
                    <div className={css.reviewActions}>
                      <button
                        type="button" className={css.actionBtn}
                        disabled={reviewing || steps.length === 0 || steps.length > 64 || steps.some(step => step.length > 500)}
                        onClick={() => { void review(skill.procedureId, 'supersede') }}
                      >{t('memory.fact.save')}</button>
                      <button type="button" className={css.actionBtn} disabled={reviewing} onClick={() => { setReplacement(null) }}>
                        {t('memory.fact.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className={css.reviewActions}>
                    {skill.validationStatus !== 'in_use' && (
                      <button
                        type="button"
                        className={`${css.actionBtn} ${css.actionBtnAccent}`}
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'approve') }}
                      >
                        {t('memory.procedures.approve')}
                      </button>
                    )}
                    {(skill.validationStatus === 'candidate' || skill.validationStatus === 'sandbox_validated') && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'reject') }}
                      >
                        {t('memory.procedures.reject')}
                      </button>
                    )}
                    {skill.validationStatus === 'in_use' && (
                      <>
                        <button
                          type="button"
                          className={css.actionBtn}
                          disabled={reviewing}
                          onClick={() => { setReplacement({ id: skill.procedureId, text: skill.steps.join('\n') }) }}
                        >
                          {t('memory.procedures.supersede')}
                        </button>
                        <button
                          type="button"
                          className={css.actionBtn}
                          disabled={reviewing}
                          onClick={() => { void review(skill.procedureId, 'deprecate') }}
                        >
                          {t('memory.procedures.deprecate')}
                        </button>
                      </>
                    )}
                    {skill.backedByCuaFact === true && (
                      <button
                        type="button"
                        className={`${css.actionBtn} ${css.actionBtnDanger}`}
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'delete') }}
                      >
                        {t('memory.procedures.delete')}
                      </button>
                    )}
                  </div>
                ))}
              </article>
            ))}
          </div>
        </div>
      </div>
    )
  }

  // 2. Sources Stream (Auto-ingested Episodes with readable conversation titles)
  if (section === 'sources') {
    if (episodes.length === 0) {
      return (
        <div className={css.emptyCenter} data-memory-sources-panel="">
          <span className={css.emptyIcon}><MemoryIcon name="doc" size={28} /></span>
          <h2 className={css.emptyTitle}>{t('memory.nav.sources')}</h2>
          <p className={css.emptyBody}>{t('memory.sources.empty')}</p>
        </div>
      )
    }
    return (
      <div className={css.listScroll} data-memory-sources-panel="">
        <div className={css.listInner}>
          {episodes.map((episode) => {
            const realSession = isRealSessionId(episode.sessionId)
            const sourceKind = episode.sessionId.startsWith('task:')
              ? 'task'
              : episode.sessionId.startsWith('page:')
                ? 'page'
                : episode.sessionId.startsWith('project:')
                  ? 'project'
                  : episode.sessionId.startsWith('goal:')
                    ? 'goal'
                    : episode.sessionId.startsWith('comms:')
                      ? 'comms'
                      : 'session'
            const readableTitle = episode.sourceTitle
              ?? (realSession ? t('memory.untitledConversation') : t(inferSourceChipKey(episode.sessionId)))
            return (
              <div key={episode.id} className={css.sourceRowCard}>
                <div className={css.sourceRowMain}>
                  <div className={css.sourceRowHeader}>
                    <span className={css.refChip}>
                      <MemoryIcon name={iconForReferenceKind(sourceKind)} size={12} className={css.refChipIcon} />
                      <span className={css.refChipText}>{readableTitle}</span>
                    </span>
                    <span className={css.rowTime}>{formatRelativeTime(episode.recordedAt, t)}</span>
                  </div>
                  <p className={css.sourceRowSummary}>{episode.summary}</p>
                </div>
                <div className={css.actionRow}>
                  {realSession && onOpenSession !== undefined && (
                    <button
                      type="button"
                      className={css.actionBtn}
                      onClick={() => { onOpenSession(episode.sessionId, episode.fromSeq) }}
                    >
                      {t('memory.sources.openSession')}
                    </button>
                  )}
                  {onForgetSource !== undefined && (
                    <button
                      type="button"
                      className={`${css.actionBtn} ${css.actionBtnDanger}`}
                      onClick={() => { onForgetSource(episode.id) }}
                    >
                      <MemoryIcon name="trash-2" size={13} />
                      <span>{t('memory.sources.forgetSource')}</span>
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  // 3. Entities Directory (including orphan entities without edges)
  if (section === 'entities') {
    if (nodes.length === 0) {
      return (
        <div className={css.emptyCenter}>
          <span className={css.emptyIcon}><MemoryIcon name="network" size={28} /></span>
          <h2 className={css.emptyTitle}>{t('memory.nav.entities')}</h2>
          <p className={css.emptyBody}>{t('memory.entities.empty')}</p>
        </div>
      )
    }
    return (
      <div className={css.listScroll}>
        <div className={css.listInner}>
          {nodes.map((node) => {
            const typeKey = ENTITY_TYPE_KEYS[node.objectType.toLowerCase()] ?? 'memory.entityType.concept'
            const isSel = selectedNodeId === node.id
            return (
              <div
                key={node.id}
                role="button"
                tabIndex={0}
                className={css.listRow}
                data-selected={isSel || undefined}
                onClick={() => { onSelectNode(node.id) }}
                onDoubleClick={() => { onExploreNodeLocal(node.id) }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectNode(node.id)
                  }
                }}
              >
                <span className={css.rowLead}><MemoryIcon name={node.icon} size={15} /></span>
                <div className={css.rowBody}>
                  <div className={css.rowTitleLine}>
                    <span className={css.rowTitle}>{node.title}</span>
                    <span className={css.statusTag}>{t(typeKey)}</span>
                  </div>
                  {node.summary.length > 0 && (
                    <div className={css.rowMetaLine}>
                      <span className={css.rowMetaText}>{node.summary}</span>
                    </div>
                  )}
                </div>
                <div className={css.rowTrail}>
                  <span className={css.rowTime}>{t('memory.graph.inspectorMentions', { count: node.mentionCount })}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  // 4. Primary Linear-style Memory Fact List
  if (facts.length === 0) {
    return (
      <div className={css.emptyCenter}>
        {loadMoreError !== null && <p role="alert">{loadMoreError}</p>}
        {hasNextPage && <button type="button" className={css.actionBtn} disabled={loadingMore} onClick={onLoadMore}>{t('memory.loadMore')}</button>}
        <span className={css.emptyIcon}><MemoryIcon name="brain-circuit" size={28} /></span>
        <h2 className={css.emptyTitle}>
          {filtering ? t('memory.list.emptyFilteredTitle') : t('memory.title')}
        </h2>
        <p className={css.emptyBody}>
          {filtering ? t('memory.list.emptyFilteredBody') : t('memory.fact.empty')}
        </p>
        {filtering ? (
          <button type="button" className={css.actionBtn} onClick={onClearFilters}>
            {t('memory.list.clearFilters')}
          </button>
        ) : (
          <button type="button" className={`${css.actionBtn} ${css.actionBtnAccent}`} onClick={onOpenCreate}>
            <MemoryIcon name="plus" size={14} />
            <span>{t('memory.toolbar.new')}</span>
          </button>
        )}
      </div>
    )
  }

  const handleRowClick = (e: MouseEvent, factId: string): void => {
    const multi = e.shiftKey || e.metaKey || e.ctrlKey
    onSelectFact(factId, multi)
  }

  return (
    <>
      <div className={css.listScroll}>
        <div className={css.listInner}>
          {loadMoreError !== null && (
            <div className={css.inlineNotice} role="alert">
              <span>{loadMoreError}</span>
              <button type="button" className={css.actionBtn} onClick={onLoadMore}>
                {t('retry')}
              </button>
            </div>
          )}

          {groups.map(group => (
            <section key={group.key} className={css.listGroup}>
              {group.title.length > 0 && (
                <div className={css.listGroupHead}>
                  <h2 className={css.listGroupTitle}>{group.title}</h2>
                  <span className={css.listGroupMeta}>{group.items.length}</span>
                </div>
              )}
              {group.items.map((fact) => {
                const isSelected = selectedFactIds.has(fact.id)
                const isArchived = fact.archivedAt !== undefined || fact.invalidAt !== undefined
                const ref = extractFactReference(fact)
                const sourceLabel = ref.label
                  ?? (ref.clickableSession ? t('memory.untitledConversation') : t(inferSourceChipKey(fact.sourceSessionId)))
                const refIcon = iconForReferenceKind(ref.kind)

                const rowMenuItems: readonly MenuEntry[] = [
                  { id: 'edit', label: t('memory.fact.edit'), icon: <MemoryIcon name="pencil" size={14} /> },
                  {
                    id: 'pin',
                    label: fact.pinned ? t('memory.fact.unpin') : t('memory.fact.pin'),
                    icon: <MemoryIcon name="pin" size={14} />,
                  },
                  {
                    id: 'pause',
                    label: fact.paused === true ? t('memory.fact.resume') : t('memory.fact.pause'),
                    icon: <MemoryIcon name={fact.paused === true ? 'play' : 'pause'} size={14} />,
                  },
                  ...(fact.trust !== 'verified'
                    ? [{ id: 'verify', label: t('memory.inspector.verify'), icon: <MemoryIcon name="shield-check" size={14} /> }]
                    : []),
                  { type: 'separator', id: 'sep-danger' },
                  isArchived
                    ? { id: 'restore', label: t('memory.fact.restore'), icon: <MemoryIcon name="rotate-ccw" size={14} /> }
                    : { id: 'delete', label: t('memory.fact.delete'), icon: <MemoryIcon name="trash-2" size={14} />, danger: true },
                ]

                const handleMenuSelect = (actionId: string): void => {
                  if (actionId === 'edit') onEditFact(fact.id)
                  else if (actionId === 'pin') onPinFact(fact.id, !fact.pinned)
                  else if (actionId === 'pause') onPauseFact(fact.id, fact.paused !== true)
                  else if (actionId === 'verify') onVerifyFact(fact.id)
                  else if (actionId === 'delete') onForgetFact(fact.id)
                  else if (actionId === 'restore') onRestoreFact(fact.id)
                }

                return (
                  <div
                    key={fact.id}
                    data-memory-card={fact.id}
                    data-selected={isSelected || undefined}
                    data-recalled={recalledFactIds?.has(fact.id) || undefined}
                    data-muted={fact.paused === true || isArchived || undefined}
                    role="button"
                    tabIndex={0}
                    className={css.listRow}
                    onClick={(e) => { handleRowClick(e, fact.id) }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onSelectFact(fact.id, e.shiftKey)
                      }
                    }}
                  >
                    <span className={css.rowLead}>
                      <MemoryIcon name={iconForObjectKind(fact.kind)} size={15} />
                    </span>

                    <div className={css.rowBody}>
                      <div className={css.rowTitleLine}>
                        <span className={css.rowTitle}>{fact.statement}</span>
                        {recalledFactIds?.has(fact.id) === true && (
                          <span className={css.statusBadge} data-recalled-chip="">
                            {t('memory.focus.recalledBadge')}
                          </span>
                        )}
                        {fact.pinned && (
                          <span className={css.rowPin} aria-label={t('memory.fact.pinned')}>
                            <MemoryIcon name="pin" size={12} />
                          </span>
                        )}
                      </div>
                      <div className={css.rowMetaLine}>
                        <span>{t(LAYER_KEYS[fact.scopeLayer])}</span>
                        <span aria-hidden="true">·</span>
                        {ref.clickableSession && onOpenSession !== undefined ? (
                          <button
                            type="button"
                            className={css.refChipBtn}
                            onClick={(e) => {
                              e.stopPropagation()
                              onOpenSession(fact.sourceSessionId, fact.sourceSeq)
                            }}
                          >
                            <MemoryIcon name={refIcon} size={11} className={css.refChipIcon} />
                            <span className={css.refChipText}>{sourceLabel}</span>
                          </button>
                        ) : (
                          <span className={css.refChip}>
                            <MemoryIcon name={refIcon} size={11} className={css.refChipIcon} />
                            <span className={css.refChipText}>{sourceLabel}</span>
                          </span>
                        )}
                        {fact.paused === true && <span className={css.statusTag}>· {t('memory.fact.paused')}</span>}
                        {isArchived && <span className={css.statusTag}>· {t('memory.fact.archived')}</span>}
                      </div>
                    </div>

                    <div className={css.rowTrail} onClick={(e) => { e.stopPropagation() }}>
                      <span className={css.rowTime}>{formatRelativeTime(fact.validFrom, t)}</span>
                      <Menu
                        open={openMenuFactId === fact.id}
                        onClose={() => { setOpenMenuFactId(null) }}
                        portal
                        items={rowMenuItems}
                        onSelect={(actionId) => {
                          setOpenMenuFactId(null)
                          handleMenuSelect(actionId)
                        }}
                        align="end"
                        anchor={
                          <button
                            type="button"
                            data-memory-menu={fact.id}
                            className={css.iconBtnSm}
                            aria-label={t('memory.fact.more')}
                            aria-haspopup="menu"
                            aria-expanded={openMenuFactId === fact.id}
                            onClick={() => { setOpenMenuFactId(cur => (cur === fact.id ? null : fact.id)) }}
                          >
                            <MemoryIcon name="more-horizontal" size={15} />
                          </button>
                        }
                      />
                    </div>
                  </div>
                )
              })}
            </section>
          ))}

          {hasNextPage && (
            <div className={css.loadMoreWrap}>
              <button
                type="button"
                className={css.actionBtn}
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {t('memory.loadMore')}
              </button>
            </div>
          )}
        </div>
      </div>

      {selection.kind === 'multi-facts' && selection.ids.length > 1 && (
        <div className={css.batchBar} role="region" aria-label={t('memory.batch.selected', { count: selection.ids.length })}>
          <span>{t('memory.batch.selected', { count: selection.ids.length })}</span>
          <button type="button" className={css.actionBtn} onClick={() => { onBatchAction(selection.ids, 'pin') }}>
            {t('memory.batch.pin')}
          </button>
          <button type="button" className={css.actionBtn} onClick={() => { onBatchAction(selection.ids, 'pause') }}>
            {t('memory.batch.pause')}
          </button>
          <button type="button" className={css.actionBtn} onClick={() => { onBatchAction(selection.ids, 'resume') }}>
            {t('memory.batch.resume')}
          </button>
          <button type="button" className={css.actionBtn} onClick={() => { onBatchAction(selection.ids, 'verify') }}>
            {t('memory.batch.verify')}
          </button>
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnDanger}`}
            onClick={() => { onBatchAction(selection.ids, 'forget') }}
          >
            {t('memory.batch.archive')}
          </button>
          <button type="button" className={css.iconBtnSm} aria-label={t('memory.batch.clear')} onClick={onClearSelection}>
            <MemoryIcon name="x" size={14} />
          </button>
        </div>
      )}
    </>
  )
}

/** Memoized production Memory list surface avoiding unnecessary 150-row re-renders on auxiliary state updates. */
export const MemoryList = memo(MemoryListImpl)
