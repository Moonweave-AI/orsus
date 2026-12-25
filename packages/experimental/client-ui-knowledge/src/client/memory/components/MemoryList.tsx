/**
 * Linear + Raycast structured List, Review Queue, Entities Directory, and Sources stream.
 * Renders hairline-separated 2-line rows with readable conversation titles, keyboard-accessible
 * `<Menu>` row actions, Shift/Cmd multi-select batch bar, and cursor-based pagination.
 */

import { memo, useMemo, useRef, useState } from 'react'
import type { MouseEvent, ReactElement, ReactNode } from 'react'
import { Menu, type MenuEntry, Button, IconButton, EmptyState, localDayOf } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerEnvironmentFingerprint,
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerProceduralSkill,
  MemoryExplorerProcedureReviewDecision,
  MemoryExplorerProcedureValidationStatus,
  MemoryExplorerResolveGovernanceRequest,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { kindOf, mapKindMeta } from '../map/graph.ts'
import { iconForObjectKind, iconForReferenceKind, MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import {
  extractFactReference,
  type MemoryGraphNode,
  type MemoryGroupBy,
  type MemoryNavSection,
  type MemorySelection,
} from '../state/model.ts'
import { conflictChoices, reasonText } from '../conflict-choices.ts'
import { formatMemoryDate, formatMonthHeading } from '../page/data.ts'
import { ConflictReplacement } from '../page/ReplaceEditor.tsx'
import { formatDateTime } from '../state/local-time.ts'
import css from './MemoryWorkspace.module.css'
import { KIND_KEYS, LAYER_KEYS, type MemoryFactCommands } from './fact-view.ts'

/** Props for {@link MemoryList}. */
export interface MemoryListProps extends MemoryFactCommands {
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
  readonly onResolveGovernance: (
    itemId: string, action: MemoryExplorerResolveGovernanceRequest['action'], statement?: string,
    report?: (message: string) => boolean,
  ) => Promise<boolean>
  readonly onReviewProcedure?: ((
    procedureId: string, decision: MemoryExplorerProcedureReviewDecision, replacementSteps?: readonly string[],
  ) => Promise<boolean>) | undefined
  readonly onLoadMore: () => void
  readonly onClearFilters: () => void
  readonly onOpenCreate: () => void
  /** Imports what the workspace shares, from the empty lists that it fills. */
  readonly onSyncWorkspace: () => void
  readonly onForgetSource?: ((episodeId: string) => void) | undefined
  readonly onOpenSession?: ((sessionId: string, seq: number) => void) | undefined
  /** Content shown after the last row, inside the scrolled area. */
  readonly end?: ReactNode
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

/** One titled group of facts in the All list. */
export interface MemoryFactGroup {
  readonly key: string
  readonly title: string
  readonly items: readonly MemoryExplorerFact[]
}

/**
 * Group listed facts by date (splitting into calendar months when facts span several months), kind, or scope.
 * @param facts - sorted facts to group.
 * @param groupBy - active grouping mode.
 * @param t - localized translator.
 * @param nowMs - reference epoch milliseconds for today and week comparisons.
 * @returns ordered non-empty fact groups.
 */
export function groupFactsForList(
  facts: readonly MemoryExplorerFact[],
  groupBy: MemoryGroupBy,
  t: KnowledgeTranslate,
  nowMs = Date.now(),
): readonly MemoryFactGroup[] {
  if (groupBy === 'none') return [{ key: 'all', title: '', items: facts }]
  const buckets = new Map<string, { title: string; order: string; items: MemoryExplorerFact[] }>()

  if (groupBy === 'type' || groupBy === 'scope') {
    for (const fact of facts) {
      const key = groupBy === 'type' ? fact.kind : fact.scopeLayer
      const title = groupBy === 'type' ? t(KIND_KEYS[fact.kind]) : t(LAYER_KEYS[fact.scopeLayer])
      const bucket = buckets.get(key)
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set(key, { title, order: '', items: [fact] })
    }
    return [...buckets.entries()].map(([key, bucket]) => ({ key, title: bucket.title, items: bucket.items }))
  }

  const todayDay = localDayOf(nowMs)
  const weekStartDay = todayDay - 6
  const currentYear = new Date(nowMs).getFullYear()
  const distinctMonths = new Set<string>()
  for (const fact of facts) {
    const parsed = new Date(fact.validFrom)
    if (Number.isFinite(parsed.getTime())) {
      distinctMonths.add(`${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}`)
    }
  }
  const multiMonth = distinctMonths.size > 1

  for (const fact of facts) {
    const ms = Date.parse(fact.validFrom)
    if (!Number.isFinite(ms)) {
      const bucket = buckets.get('earlier')
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set('earlier', { title: t('memory.group.earlier'), order: '0000-00', items: [fact] })
      continue
    }
    const day = localDayOf(ms)
    if (day >= todayDay) {
      const bucket = buckets.get('today')
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set('today', { title: t('memory.group.today'), order: '9999-99', items: [fact] })
    } else if (day >= weekStartDay) {
      const bucket = buckets.get('week')
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set('week', { title: t('memory.group.week'), order: '9999-98', items: [fact] })
    } else if (multiMonth) {
      const d = new Date(ms)
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const key = `month:${ym}`
      const bucket = buckets.get(key)
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set(key, { title: formatMonthHeading(t, d, currentYear), order: ym, items: [fact] })
    } else {
      const bucket = buckets.get('earlier')
      if (bucket !== undefined) bucket.items.push(fact)
      else buckets.set('earlier', { title: t('memory.group.earlier'), order: '0000-00', items: [fact] })
    }
  }

  return [...buckets.entries()]
    .sort(([, left], [, right]) => right.order.localeCompare(left.order))
    .map(([key, bucket]) => ({ key, title: bucket.title, items: bucket.items }))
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

function ConflictActions({ t, item, busy, onResolve }: {
  readonly t: KnowledgeTranslate
  readonly item: MemoryExplorerGovernanceItem
  readonly busy: boolean
  readonly onResolve: (...answer: Parameters<MemoryListProps['onResolveGovernance']>) => Promise<boolean>
}): ReactElement {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <ConflictReplacement
        t={t}
        item={item}
        open={editing}
        onClose={() => { setEditing(false) }}
        onSave={async (statement, stillOpen) => {
          let failure: string | undefined
          const saved = await onResolve(item.id, 'approve', statement, (message) => {
            if (!stillOpen()) return false
            failure = message
            return true
          })
          return saved ? undefined : failure ?? t('error.generic')
        }}
      />
      <div className={css.reviewActions}>
        {conflictChoices(item).map(choice => (
          <Button size="sm" variant="secondary"
            key={choice.id}
            disabled={busy}
            onClick={() => {
              if (choice.id === 'edit') setEditing(true)
              else void onResolve(item.id, choice.action)
            }}
          >
            {t(choice.label)}
          </Button>
        ))}
      </div>
    </>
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
  onSyncWorkspace,
  onForgetSource,
  onOpenSession,
  end,
}: MemoryListProps): ReactElement {
  const [openMenuFactId, setOpenMenuFactId] = useState<string | null>(null)

  const [replacement, setReplacement] = useState<{ id: string; text: string } | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [resolving, setResolving] = useState(false)
  // The replacement editor sends without a button of this list, so a second answer is refused here too.
  const answering = useRef(false)
  const resolve = (...answer: Parameters<typeof onResolveGovernance>): Promise<boolean> => {
    if (answering.current) return Promise.resolve(false)
    answering.current = true
    setResolving(true)
    return onResolveGovernance(...answer).finally(() => {
      answering.current = false
      setResolving(false)
    })
  }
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

  const groups = useMemo(() => groupFactsForList(facts, groupBy, t), [facts, groupBy, t])

  // 1. Review Queue (Contradictions + Protected-fact Governance Proposals)
  if (section === 'review') {
    const pending = governanceQueue.filter(item => item.status === 'pending')
    if (pending.length === 0) {
      return (
        <div className={css.emptyCenter}>
          <EmptyState illustration="inbox-zero" title={t('memory.review.emptyTitle')} body={t('memory.review.emptyBody')} />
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
              const conflict = skill === undefined && item.id.startsWith('conflict:')
              const oneSided = conflict && item.candidateStatement === undefined
              return (
                <article key={item.id} className={css.reviewItem} data-governance-item={item.id}>
                  <div className={css.reviewHeader}>
                    <h3 className={css.reviewTitle}>
                      {item.entity !== undefined ? `${item.entity}${item.predicate !== undefined ? ` · ${item.predicate}` : ''}` : kindLabel}
                    </h3>
                    <span className={css.rowTime}>{kindLabel}</span>
                  </div>
                  {item.reason !== undefined && <p className={css.reviewReason}>{reasonText(t, item.reason)}</p>}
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
                        <span className={css.reviewColLabel}>{t(oneSided ? 'memory.page.wasKnown' : 'memory.review.existing')}</span>
                        <p className={css.reviewColText}>{item.existingStatement ?? t('memory.graph.tsNone')}</p>
                      </div>
                      {!oneSided && (
                        <div className={css.reviewCol}>
                          <span className={css.reviewColLabel}>{t('memory.review.incoming')}</span>
                          <p className={css.reviewColText}>{item.candidateStatement ?? t('memory.graph.tsNone')}</p>
                        </div>
                      )}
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
                  {conflict ? (
                    <ConflictActions t={t} item={item} busy={resolving} onResolve={resolve} />
                  ) : (
                    <div className={css.reviewActions}>
                      <Button size="sm" variant="secondary"
                        disabled={resolving}
                        onClick={() => { void resolve(item.id, 'approve') }}
                      >
                        {skill !== undefined ? t('memory.review.approveSkill') : t('memory.review.approve')}
                      </Button>
                      {skill === undefined && (
                        <Button size="sm" variant="ghost"
                          disabled={resolving}
                          onClick={() => { void resolve(item.id, 'keep-existing') }}
                        >
                          {t('memory.review.keepExisting')}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost"
                        disabled={resolving}
                        onClick={() => { void resolve(item.id, 'reject') }}
                      >
                        {skill !== undefined ? t('memory.review.rejectSkill') : t('memory.review.reject')}
                      </Button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
          {end}
        </div>
      </div>
    )
  }

  // 1b. Learned CUA Procedures (candidate, sandbox_validated, in_use, deprecated)
  if (section === 'procedures') {
    if (proceduralSkills.length === 0) {
      return (
        <div className={css.emptyCenter} data-memory-procedures-panel="">
          <EmptyState illustration="computer" title={t('memory.procedures.emptyTitle')} body={t('memory.procedures.emptyBody')} />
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
                      <Button size="sm" variant="secondary"
                        disabled={reviewing || steps.length === 0 || steps.length > 64 || steps.some(step => step.length > 500)}
                        onClick={() => { void review(skill.procedureId, 'supersede') }}
                      >{t('memory.fact.save')}</Button>
                      <Button size="sm" variant="ghost" disabled={reviewing} onClick={() => { setReplacement(null) }}>
                        {t('memory.fact.cancel')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className={css.reviewActions}>
                    {skill.validationStatus !== 'in_use' && (
                      <Button size="sm" variant="secondary"
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'approve') }}
                      >
                        {t('memory.procedures.approve')}
                      </Button>
                    )}
                    {(skill.validationStatus === 'candidate' || skill.validationStatus === 'sandbox_validated') && (
                      <Button size="sm" variant="ghost"
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'reject') }}
                      >
                        {t('memory.procedures.reject')}
                      </Button>
                    )}
                    {skill.validationStatus === 'in_use' && (
                      <>
                        <Button size="sm" variant="ghost"
                          disabled={reviewing}
                          onClick={() => { setReplacement({ id: skill.procedureId, text: skill.steps.join('\n') }) }}
                        >
                          {t('memory.procedures.supersede')}
                        </Button>
                        <Button size="sm" variant="ghost"
                          disabled={reviewing}
                          onClick={() => { void review(skill.procedureId, 'deprecate') }}
                        >
                          {t('memory.procedures.deprecate')}
                        </Button>
                      </>
                    )}
                    {skill.backedByCuaFact === true && (
                      <Button size="sm" variant="danger"
                        disabled={reviewing}
                        onClick={() => { void review(skill.procedureId, 'delete') }}
                      >
                        {t('memory.procedures.delete')}
                      </Button>
                    )}
                  </div>
                ))}
              </article>
            ))}
          </div>
          {end}
        </div>
      </div>
    )
  }

  // 2. Sources Stream (Auto-ingested Episodes with readable conversation titles)
  if (section === 'sources') {
    if (episodes.length === 0) {
      return (
        <div className={css.emptyCenter} data-memory-sources-panel="">
          <EmptyState
            illustration="messages"
            title={t('memory.nav.sources')}
            body={t('memory.sources.empty')}
            action={<Button size="md" variant="primary" onClick={onSyncWorkspace}>{t('memory.toolbar.syncNow')}</Button>}
          />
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
                    <time className={css.rowTime} dateTime={episode.recordedAt} title={formatDateTime(episode.recordedAt)}>
                      {formatMemoryDate(t, episode.recordedAt)}
                    </time>
                  </div>
                  <p className={css.sourceRowSummary}>{episode.summary}</p>
                </div>
                <div className={css.actionRow}>
                  {realSession && onOpenSession !== undefined && (
                    <Button size="sm" variant="secondary"
                      onClick={() => { onOpenSession(episode.sessionId, episode.fromSeq) }}
                    >
                      {t('memory.sources.openSession')}
                    </Button>
                  )}
                  {onForgetSource !== undefined && (
                    <Button size="sm" variant="danger"
                      onClick={() => { onForgetSource(episode.id) }} icon={<MemoryIcon name="trash-2" size={13} />}>
                      {t('memory.sources.forgetSource')}
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
          {end}
        </div>
      </div>
    )
  }

  // 3. Entities Directory (including orphan entities without edges)
  if (section === 'entities') {
    if (nodes.length === 0) {
      return (
        <div className={css.emptyCenter}>
          <EmptyState
            illustration="people"
            title={t('memory.nav.entities')}
            body={t('memory.entities.empty')}
            action={(
              <Button size="md" variant="primary" onClick={onOpenCreate} icon={<MemoryIcon name="plus" size={14} />}>
                {t('memory.toolbar.new')}
              </Button>
            )}
          />
        </div>
      )
    }
    return (
      <div className={css.listScroll}>
        <div className={css.listInner}>
          {nodes.map((node) => {
            const typeKey = mapKindMeta(kindOf(node.objectType)).one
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
          {end}
        </div>
      </div>
    )
  }

  // 4. Primary Linear-style Memory Fact List
  if (facts.length === 0) {
    const newMemory = (
      <Button size="md" variant="primary" onClick={onOpenCreate} icon={<MemoryIcon name="plus" size={14} />}>
        {t('memory.toolbar.new')}
      </Button>
    )
    return (
      <div className={css.emptyCenter}>
        {(loadMoreError !== null || hasNextPage) && (
          <div className={css.emptyMore}>
            {loadMoreError !== null && <p role="alert">{loadMoreError}</p>}
            {hasNextPage && <Button size="sm" variant="secondary" disabled={loadingMore} onClick={onLoadMore}>{t('memory.loadMore')}</Button>}
          </div>
        )}
        {filtering ? (
          <EmptyState
            illustration="search-none"
            title={t('memory.list.emptyFilteredTitle')}
            body={t('memory.list.emptyFilteredBody')}
            action={<Button size="md" variant="primary" onClick={onClearFilters}>{t('memory.list.clearFilters')}</Button>}
          />
        ) : section === 'pinned' ? (
          <EmptyState illustration="memory" title={t('memory.fact.pinnedTitle')} body={t('memory.fact.pinnedBody')} />
        ) : (
          <EmptyState
            illustration="memory"
            title={t('memory.fact.emptyTitle')}
            body={t('memory.fact.empty')}
            hint={t('memory.fact.emptySync')}
            action={newMemory}
            secondary={<Button size="md" variant="ghost" onClick={onSyncWorkspace}>{t('memory.toolbar.syncNow')}</Button>}
          />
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
              <Button size="sm" variant="secondary" onClick={onLoadMore}>
                {t('retry')}
              </Button>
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
                        <span>{t(KIND_KEYS[fact.kind])}</span>
                        <span aria-hidden="true">·</span>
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
                            <MemoryIcon name={refIcon} size={12} className={css.refChipIcon} />
                            <span className={css.refChipText}>{sourceLabel}</span>
                          </button>
                        ) : (
                          <span className={css.refChip}>
                            <MemoryIcon name={refIcon} size={12} className={css.refChipIcon} />
                            <span className={css.refChipText}>{sourceLabel}</span>
                          </span>
                        )}
                        {fact.paused === true && <span className={css.statusTag}>· {t('memory.fact.paused')}</span>}
                        {isArchived && <span className={css.statusTag}>· {t('memory.fact.archived')}</span>}
                      </div>
                    </div>

                    <div className={css.rowTrail} onClick={(e) => { e.stopPropagation() }}>
                      <time className={css.rowTime} dateTime={fact.validFrom} title={formatDateTime(fact.validFrom)}>
                        {formatMemoryDate(t, fact.validFrom)}
                      </time>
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
                          <IconButton
                            size="xs"
                            icon={memoryGlyph('more-horizontal')}
                            label={t('memory.fact.more')}
                            data-memory-menu={fact.id}
                            aria-haspopup="menu"
                            aria-expanded={openMenuFactId === fact.id}
                            onClick={() => { setOpenMenuFactId(cur => (cur === fact.id ? null : fact.id)) }}
                          />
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
              <Button size="sm" variant="secondary"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {t('memory.loadMore')}
              </Button>
            </div>
          )}
          {end}
        </div>
      </div>

      {selection.kind === 'multi-facts' && selection.ids.length > 1 && (
        <div className={css.batchBar} role="region" aria-label={t('memory.batch.selected', { count: selection.ids.length })}>
          <span>{t('memory.batch.selected', { count: selection.ids.length })}</span>
          <Button size="xs" variant="ghost" onClick={() => { onBatchAction(selection.ids, 'pin') }}>
            {t('memory.batch.pin')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { onBatchAction(selection.ids, 'pause') }}>
            {t('memory.batch.pause')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { onBatchAction(selection.ids, 'resume') }}>
            {t('memory.batch.resume')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { onBatchAction(selection.ids, 'verify') }}>
            {t('memory.batch.verify')}
          </Button>
          <Button size="xs" variant="danger"
            onClick={() => { onBatchAction(selection.ids, 'forget') }}
          >
            {t('memory.batch.archive')}
          </Button>
          <IconButton size="xs" icon={memoryGlyph('x')} label={t('memory.batch.clear')} onClick={onClearSelection} />
        </div>
      )}
    </>
  )
}

/** Memoized production Memory list surface avoiding unnecessary 150-row re-renders on auxiliary state updates. */
export const MemoryList = memo(MemoryListImpl)
