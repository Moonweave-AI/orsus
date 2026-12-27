/** Summary tab: search or ask, what needs a check, what is known by topic, a change field and the latest changes. */
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactElement, ReactNode } from 'react'
import { ErrorBar, Button, Menu, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerCreateRequest,
  MemoryExplorerDeletionReceipt,
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerMentalModel,
  MemoryExplorerProceduralSkill,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
} from '../../../types.ts'
import { failureKey } from '../../failure.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryMentalModelsView, type MemoryMentalModelsViewProps } from '../components/MemoryMentalModelsView.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import type { MemoryNavSection } from '../state/model.ts'
import { Answer } from './Answer.tsx'
import { scopeKey, scopeLabel, scopeOfKey } from './data.ts'
import { Lately, latelyEntries } from './Lately.tsx'
import { TellChangeComposer, type TellChangeComposerProps } from './ReplaceEditor.tsx'
import { PleaseCheckSection, type PleaseCheckSectionProps } from './ReviewTab.tsx'
import { SummaryFigures } from './SummaryFigures.tsx'
import css from './Summary.module.css'

/** Props of {@link SummaryTab}. */
export interface SummaryTabProps {
  readonly port: KnowledgePort
  readonly lease: AbortSignal
  readonly t: KnowledgeTranslate
  readonly facts: readonly MemoryExplorerFact[]
  readonly history: readonly MemoryExplorerFact[]
  readonly episodes?: readonly MemoryExplorerEpisode[] | undefined
  readonly receipts: MemoryExplorerSnapshot['deletionReceipts']
  readonly items: readonly MemoryExplorerGovernanceItem[]
  readonly procedures: readonly MemoryExplorerProceduralSkill[]
  readonly detailsReady?: boolean | undefined
  /** Older memories exist beyond the ones shown here. */
  readonly more?: boolean | undefined
  readonly onAdd?: (() => void) | undefined
  readonly modelsPending: boolean
  readonly models: readonly MemoryExplorerMentalModel[]
  readonly modelsView: Omit<MemoryMentalModelsViewProps, 't' | 'models' | 'facts' | 'onTellChange' | 'onClearFilter' | 'filtering'>
  readonly scopeNames?: Readonly<Record<string, string>> | undefined
  readonly check: Pick<PleaseCheckSectionProps, 'onResolveGovernance' | 'onReviewProcedure' | 'onVerifyFact' | 'onCorrectFact' | 'onForgetFact'>
  readonly onCreate: (request: MemoryExplorerCreateRequest, pause: boolean) => Promise<boolean>
  readonly onCorrect: TellChangeComposerProps['onCorrect']
  readonly onOpenFact: (factId: string) => void
  readonly onOpenSection?: ((section: MemoryNavSection) => void) | undefined
  readonly onOpenReceipt: (receipt: MemoryExplorerDeletionReceipt) => void
  readonly onOpenSource?: ((sessionId: string, seq: number) => void) | undefined
  readonly banner?: ReactNode
  /** The engine reports a degraded state, so an answer is marked as limited. */
  readonly limited: boolean
}

/**
 * Render the Summary tab.
 * @param props - stored memories, the review queue, summaries and the existing mutation handlers.
 * @returns the tab body.
 */
export function SummaryTab(props: SummaryTabProps): ReactElement {
  const { port, lease, t, scopeNames } = props
  const [scope, setScope] = useState('all')
  const [scopeOpen, setScopeOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [asking, setAsking] = useState(false)
  const [answer, setAnswer] = useState<MemoryExplorerTraceResult>()
  const [askError, setAskError] = useState<string>()
  const asked = useRef<AbortController | null>(null)
  const changeRef = useRef<HTMLInputElement>(null)
  useEffect(() => () => { asked.current?.abort() }, [])
  // A changed memory may have been quoted, so the answer is dropped with it.
  const remembered = props.facts.map(fact => `${fact.id}:${String(fact.revision)}:${fact.statement}`).join('\n')
  useEffect(() => { asked.current?.abort(); setAsking(false); setAnswer(undefined) }, [remembered])

  const inScope = (layer: string | undefined, id: string | undefined): boolean => scope === 'all' || scopeKey(layer, id) === scope
  const facts = props.facts.filter(fact => inScope(fact.scopeLayer, fact.scopeId))
  const scopedHistory = props.history.filter(fact => inScope(fact.scopeLayer, fact.scopeId))
  const scopedSourceSessions = new Set(facts.map(fact => fact.sourceSessionId))
  const scopedEpisodes = scope === 'all'
    ? (props.episodes ?? [])
    : (props.episodes ?? []).filter(ep => scopedSourceSessions.has(ep.sessionId))
  const scopedItems = props.items.filter(item => inScope(item.scopeLayer, item.scopeId))
  const lowConfidenceFacts = facts.filter(fact => fact.trust === 'untrusted')
  const pendingProcedures = props.procedures.filter(skill => inScope(skill.scopeLayer, skill.scopeId)
    && (skill.validationStatus === 'candidate' || skill.validationStatus === 'sandbox_validated'))
  const waitingCount = props.detailsReady === false
    ? undefined
    : scopedItems.length + lowConfidenceFacts.length + pendingProcedures.length
  const needle = query.trim().toLowerCase()
  const shown = needle === '' ? facts : facts.filter(fact => `${fact.statement} ${fact.entity ?? ''}`.toLowerCase().includes(needle))
  const models = props.models.filter(model => inScope(model.scopeLayer, model.scopeId)
    && (needle === '' || `${model.title} ${model.content}`.toLowerCase().includes(needle)))
  const scopes = [...new Map(props.facts.map(fact => [scopeKey(fact.scopeLayer, fact.scopeId), fact])).entries()]
    .map(([id, fact]) => ({ id, label: scopeLabel(t, scopeNames, fact.scopeLayer, fact.scopeId) }))
  const scopeName = scopes.find(item => item.id === scope)?.label ?? t('memory.summary.everything')

  const ask = (event: FormEvent): void => {
    event.preventDefault()
    const text = query.trim()
    if (text === '') return
    asked.current?.abort()
    const controller = new AbortController()
    asked.current = controller
    const signal = AbortSignal.any([lease, controller.signal])
    setAsking(true)
    setAskError(undefined)
    setAnswer(undefined)
    const selected = scopeOfKey(scope) ?? { layer: 'all' as const }
    void port.traceRecall({ query: text, ...selected, limit: 20, tokenBudget: 1200 }, signal).then((result) => {
      if (signal.aborted) return
      setAsking(false)
      if (result.ok) setAnswer(result.value)
      else setAskError(t(failureKey(result.error)))
    }, (_askError: unknown) => {
      if (signal.aborted) return
      setAsking(false)
      setAskError(t('error.generic'))
    })
  }
  const dismiss = (): void => { asked.current?.abort(); setAsking(false); setAnswer(undefined); setAskError(undefined) }

  return (
    <div className={css.summary}>
      <div className={css.column}>
        {props.banner}
        <form className={css.search} role="search" onSubmit={ask}>
          <span className={css.searchIcon} aria-hidden="true"><MemoryIcon name="search" size={16} /></span>
          <input
            type="search"
            className={css.searchInput}
            aria-label={t('memory.summary.searchPlaceholder')}
            placeholder={t('memory.summary.searchPlaceholder')}
            value={query}
            onChange={(event) => { setQuery(event.target.value); dismiss() }}
          />
          <Menu
            open={scopeOpen}
            onClose={() => { setScopeOpen(false) }}
            portal
            align="end"
            items={[{ id: 'all', label: t('memory.summary.everything') }, ...scopes]}
            onSelect={(id) => { setScope(id); setScopeOpen(false); dismiss() }}
            anchor={
              <Button size="sm" variant="ghost" aria-haspopup="menu" aria-expanded={scopeOpen} onClick={() => { setScopeOpen(o => !o) }}>
                {scopeName}
                <MemoryIcon name="chevron-down" size={14} />
              </Button>
            }
          />
        </form>
        {asking && <p className={css.muted} role="status">{t('memory.page.asking')}</p>}
        {askError !== undefined && <ErrorBar onDismiss={() => { setAskError(undefined) }}>{askError}</ErrorBar>}
        {answer !== undefined && (
          <Answer t={t} scopeNames={scopeNames} answer={answer} limited={props.limited}
            byId={new Map(props.facts.map(fact => [fact.id, fact]))} onDismiss={dismiss} onOpenFact={props.onOpenFact} />
        )}
        {props.modelsPending ? <SkeletonRows rows={3} label={t('memory.loading')} /> : <MemoryMentalModelsView
          {...props.modelsView}
          t={t}
          models={models}
          facts={shown}
          filtering={needle !== '' || scope !== 'all'}
          onClearFilter={() => { setQuery(''); setScope('all') }}
          onAdd={props.onAdd}
          onTellChange={facts.length === 0 ? undefined : () => { changeRef.current?.focus() }}
        />}
        {props.more === true && (
          <p className={css.muted}>
            {t('memory.summary.newestOnly', { count: props.facts.length })}{' '}
            {props.onOpenSection !== undefined && (
              <Button size="sm" variant="ghost" onClick={() => { props.onOpenSection?.('all') }}>{t('memory.figure.openAll')}</Button>
            )}
          </p>
        )}
        <SummaryFigures
          t={t}
          facts={facts}
          more={props.more}
          history={scopedHistory}
          episodes={scopedEpisodes}
          waitingCount={waitingCount}
          onOpenAll={props.onOpenSection === undefined ? undefined : () => { props.onOpenSection?.('all') }}
          onOpenSources={props.onOpenSection === undefined ? undefined : () => { props.onOpenSection?.('sources') }}
          onOpenReview={props.onOpenSection === undefined ? undefined : () => { props.onOpenSection?.('review') }}
        />
        <PleaseCheckSection
          t={t}
          items={scopedItems}
          lowConfidenceFacts={lowConfidenceFacts}
          pendingProcedures={pendingProcedures}
          scopeNames={scopeNames}
          {...props.check}
        />
        <TellChangeComposer t={t} facts={facts} inputRef={changeRef} onCreate={props.onCreate} onCorrect={props.onCorrect} />
        <Lately
          t={t}
          entries={latelyEntries(t, [...facts, ...scopedHistory], props.receipts)}
          onOpenFact={props.onOpenFact}
          onOpenReceipt={props.onOpenReceipt}
          onOpenSource={props.onOpenSource}
        />
      </div>
    </div>
  )
}
