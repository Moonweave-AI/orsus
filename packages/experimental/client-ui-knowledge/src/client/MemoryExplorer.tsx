/** Full layered Memory Explorer UI: 5-layer scope switcher, facts, timeline, playbooks, graph, and consolidation. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import type {
  MemoryExplorerFact,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerLayerFilter,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
  MemoryExplorerVault,
} from '../types.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey } from './locales.ts'
import type { KnowledgePort } from './port.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import { MemoryGraphView } from './MemoryGraphView.tsx'
import css from './MemoryExplorer.module.css'

/** View tabs offered by {@link MemoryExplorer}. */
export type MemoryExplorerView =
  | 'facts'
  | 'episodes'
  | 'procedures'
  | 'graph'
  | 'governance'
  | 'operations'
  | 'consolidation'
  | 'trace'

/** Props for {@link MemoryExplorer}. */
export interface MemoryExplorerProps {
  /** Authenticated Remote port to `knowledgePage`. */
  readonly port: KnowledgePort
  /** Active member access lease; aborts in-flight calls when revoked. */
  readonly lease: AbortSignal
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional initial search string (for example from the command palette input). */
  readonly initialSearch?: string | undefined
  /** Optional handler to jump from an episode card into its source session. */
  readonly onOpenSession?: ((sessionId: string, seq: number, signal: AbortSignal) => Promise<void>) | undefined
  /** Optional callback invoked after navigating away from an embedded palette view. */
  readonly onClose?: (() => void) | undefined
}

const LAYER_FILTERS: readonly MemoryExplorerLayerFilter[] = ['all', 'global', 'space', 'project', 'agent', 'session']
const WRITE_LAYERS: readonly MemoryExplorerLayer[] = ['global', 'space', 'project', 'agent', 'session']
const WRITE_KINDS: readonly MemoryExplorerKind[] = ['fact', 'preference', 'episode', 'procedure']
const PROMOTE_LAYERS: readonly Exclude<MemoryExplorerLayer, 'session'>[] = ['agent', 'project', 'space', 'global']
const DEFAULT_VAULT_BUDGETS: Readonly<Record<MemoryExplorerLayer, number>> = {
  global: 400,
  space: 600,
  project: 800,
  agent: 600,
  session: 600,
}

function fallbackVaults(facts: readonly MemoryExplorerFact[]): readonly MemoryExplorerVault[] {
  return WRITE_LAYERS.map((vaultLayer) => {
    let activeCount = 0
    let pausedCount = 0
    let protectedCount = 0
    let usedTokens = 0
    for (const fact of facts) {
      if (fact.scopeLayer !== vaultLayer || fact.invalidAt !== undefined || fact.archivedAt !== undefined) continue
      if (fact.pinned) protectedCount += 1
      if (fact.paused === true) {
        pausedCount += 1
      } else {
        activeCount += 1
        usedTokens += Math.max(1, Math.ceil(fact.statement.length / 4))
      }
    }
    return {
      layer: vaultLayer,
      activeCount,
      pausedCount,
      protectedCount,
      usedTokens,
      budgetTokens: DEFAULT_VAULT_BUDGETS[vaultLayer],
      isolationMode: vaultLayer === 'global' ? 'inheritable' : 'strict-space',
    }
  })
}

function formatDateTime(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso
}

function splitEntities(raw: string): readonly string[] {
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(part => part.length > 0)
}

/**
 * Interactive Memory Explorer across all five memory layers, bi-temporal graph edges, contradictions, and consolidation.
 * @param props - Remote port, member lease, translator, and optional session navigation hooks.
 * @returns the rendered Memory Explorer panel.
 */
export function MemoryExplorer({
  port,
  lease,
  t,
  initialSearch,
  onOpenSession,
  onClose,
}: MemoryExplorerProps): ReactElement {
  const [layer, setLayer] = useState<MemoryExplorerLayerFilter>('all')
  const [view, setView] = useState<MemoryExplorerView>('facts')
  const [search, setSearch] = useState(initialSearch ?? '')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [snapshot, setSnapshot] = useState<MemoryExplorerSnapshot | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | undefined>(undefined)
  const [consolidating, setConsolidating] = useState(false)
  const [promoteToLayer, setPromoteToLayer] = useState<'' | Exclude<MemoryExplorerLayer, 'session'>>('')
  const [statusMessage, setStatusMessage] = useState<{ readonly text: string; readonly error: boolean } | undefined>(undefined)
  const [showCreate, setShowCreate] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // Create form fields
  const [createStatement, setCreateStatement] = useState('')
  const [createLayer, setCreateLayer] = useState<MemoryExplorerLayer>('project')
  const [createKind, setCreateKind] = useState<MemoryExplorerKind>('fact')
  const [createEntities, setCreateEntities] = useState('')
  const [createRelSource, setCreateRelSource] = useState('')
  const [createRelName, setCreateRelName] = useState('')
  const [createRelTarget, setCreateRelTarget] = useState('')

  // Inline fact editor state
  const [editingFactId, setEditingFactId] = useState<string | undefined>(undefined)
  const [editStatement, setEditStatement] = useState('')
  const [editEntities, setEditEntities] = useState('')

  // Retrieval & Scoring Trace sandbox state
  const [traceQuery, setTraceQuery] = useState('')
  const [traceEntities, setTraceEntities] = useState('')
  const [traceBudget, setTraceBudget] = useState('1200')
  const [tracing, setTracing] = useState(false)
  const [traceResult, setTraceResult] = useState<MemoryExplorerTraceResult | undefined>(undefined)

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (initialSearch !== undefined) setSearch(initialSearch)
  }, [initialSearch])

  const triggerRefresh = useCallback(() => {
    setRefreshTick(tick => tick + 1)
  }, [])

  useEffect(() => {
    if (lease.aborted) return
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setLoading(true)
    const query = search.trim()
    void port.listMemories({
      layer,
      ...(query.length > 0 ? { search: query } : {}),
      includeArchived,
      limit: 150,
    }, signal).then((result) => {
      if (signal.aborted || !mounted.current) return
      setLoading(false)
      if (result.ok) {
        setSnapshot(result.value)
      } else {
        setStatusMessage({ text: t(failureKey(result.error)), error: true })
      }
    }).catch(() => {
      if (signal.aborted || !mounted.current) return
      setLoading(false)
      setStatusMessage({ text: t('error.generic'), error: true })
    })
    return () => { controller.abort() }
  }, [port, lease, layer, search, includeArchived, refreshTick, t])

  const factById = useMemo(() => {
    const map = new Map<string, MemoryExplorerFact>()
    for (const fact of snapshot?.facts ?? []) map.set(fact.id, fact)
    return map
  }, [snapshot])

  const isLeaseAborted = (): boolean => lease.aborted

  const runMutation = async (
    key: string,
    action: (signal: AbortSignal) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: { readonly code: string } }>,
    successKey?: KnowledgeKey,
  ): Promise<boolean> => {
    if (isLeaseAborted()) return false
    setBusyId(key)
    setStatusMessage(undefined)
    try {
      const result = await action(lease)
      if (!mounted.current || isLeaseAborted()) return false
      if (result.ok) {
        if (successKey !== undefined) setStatusMessage({ text: t(successKey), error: false })
        triggerRefresh()
        return true
      }
      setStatusMessage({ text: t(failureKey(result.error)), error: true })
      return false
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.generic'), error: true })
      return false
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = createStatement.trim()
    if (trimmed.length === 0) return
    const ok = await runMutation('create', signal => port.createMemory({
      statement: trimmed,
      layer: createLayer,
      kind: createKind,
      entities: splitEntities(createEntities),
      ...(createRelSource.trim() !== '' ? { relationSource: createRelSource.trim() } : {}),
      ...(createRelName.trim() !== '' ? { relationName: createRelName.trim() } : {}),
      ...(createRelTarget.trim() !== '' ? { relationTarget: createRelTarget.trim() } : {}),
    }, signal), 'memory.create.created')
    if (ok) {
      setCreateStatement('')
      setCreateEntities('')
      setCreateRelSource('')
      setCreateRelName('')
      setCreateRelTarget('')
      setShowCreate(false)
    }
  }

  const handleSaveEdit = async (factId: string): Promise<void> => {
    const trimmed = editStatement.trim()
    if (trimmed.length === 0) return
    const ok = await runMutation(`edit:${factId}`, signal => port.updateMemory({
      factId,
      statement: trimmed,
      entities: splitEntities(editEntities),
    }, signal))
    if (ok) setEditingFactId(undefined)
  }

  const handleConsolidate = async (): Promise<void> => {
    if (isLeaseAborted() || consolidating) return
    setConsolidating(true)
    setStatusMessage(undefined)
    try {
      const result = await port.consolidateMemories({
        ...(layer !== 'all' ? { layer } : {}),
        ...(promoteToLayer !== '' ? { promoteToLayer } : {}),
      }, lease)
      if (!mounted.current || isLeaseAborted()) return
      if (result.ok) {
        setStatusMessage({
          text: t('memory.runs.done', {
            promoted: result.value.promoted,
            merged: result.value.merged,
            invalidated: result.value.invalidatedCount,
            decayed: result.value.decayed,
          }),
          error: false,
        })
        triggerRefresh()
      } else {
        setStatusMessage({ text: t(failureKey(result.error)), error: true })
      }
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.generic'), error: true })
    } finally {
      if (mounted.current) setConsolidating(false)
    }
  }

  const handleOpenEpisodeSession = async (sessionId: string, seq: number): Promise<void> => {
    if (onOpenSession === undefined || isLeaseAborted()) return
    try {
      await onOpenSession(sessionId, seq, lease)
      onClose?.()
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.open'), error: true })
    }
  }

  const handleRunTrace = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const query = traceQuery.trim()
    if (query.length === 0 || isLeaseAborted() || tracing) return
    setTracing(true)
    setStatusMessage(undefined)
    const parsedBudget = Number.parseInt(traceBudget, 10)
    const entities = splitEntities(traceEntities)
    try {
      const result = await port.traceRecall({
        query,
        layer,
        ...(entities.length > 0 ? { entities } : {}),
        ...(Number.isSafeInteger(parsedBudget) && parsedBudget >= 64 ? { tokenBudget: parsedBudget } : {}),
        limit: 20,
      }, lease)
      if (!mounted.current || isLeaseAborted()) return
      if (result.ok) {
        setTraceResult(result.value)
      } else {
        setStatusMessage({ text: t(failureKey(result.error)), error: true })
      }
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.generic'), error: true })
    } finally {
      if (mounted.current) setTracing(false)
    }
  }

  const facts = snapshot?.facts ?? []
  const episodes = snapshot?.episodes ?? []
  const procedures = snapshot?.procedures ?? []
  const edges = snapshot?.edges ?? []
  const contradictions = snapshot?.contradictions ?? []
  const consolidationRuns = snapshot?.consolidationRuns ?? []
  const vaults = snapshot?.vaults ?? fallbackVaults(facts)
  const communities = snapshot?.communities ?? []
  const governanceQueue = snapshot?.governanceQueue ?? []
  const lifecycleEvents = snapshot?.lifecycleEvents ?? []
  const clientAnalytics = snapshot?.clientAnalytics ?? []

  return (
    <section className={css.root} aria-label={t('memory.aria.explorer')}>
      <header className={css.header}>
        <div className={css.heading}>
          <h2 className={css.title}>{t('memory.title')}</h2>
          <p className={css.subtitle}>{t('memory.subtitle')}</p>
        </div>
        <div className={css.headerActions}>
          <button
            type="button"
            className={css.actionBtn}
            onClick={() => { setShowCreate(open => !open) }}
          >
            {t('memory.newMemory')}
          </button>
          <select
            className={css.fieldSelect}
            aria-label={t('memory.consolidateNow')}
            value={promoteToLayer}
            onChange={(event) => {
              setPromoteToLayer(event.target.value as '' | Exclude<MemoryExplorerLayer, 'session'>)
            }}
          >
            <option value="">{t('memory.promoteNone')}</option>
            {PROMOTE_LAYERS.map(target => (
              <option key={target} value={target}>
                {t('memory.promoteTarget', { layer: t(`memory.layer.${target}`) })}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnPrimary}`}
            disabled={consolidating}
            onClick={() => { void handleConsolidate() }}
          >
            {consolidating ? t('memory.consolidating') : t('memory.consolidateNow')}
          </button>
          <button type="button" className={css.actionBtn} onClick={triggerRefresh}>
            {t('memory.refresh')}
          </button>
        </div>
      </header>

      <div className={css.toolbar}>
        <input
          type="search"
          className={css.searchInput}
          placeholder={t('memory.searchPlaceholder')}
          aria-label={t('memory.searchPlaceholder')}
          value={search}
          onChange={(event) => { setSearch(event.target.value) }}
        />
        <label className={css.checkboxLabel}>
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => { setIncludeArchived(event.target.checked) }}
          />
          <span>{t('memory.showArchived')}</span>
        </label>
      </div>

      <div className={css.vaultGrid} role="region" aria-label={t('memory.vault.aria')} data-vault-grid="true">
        {vaults.map((vault) => {
          const isSelected = layer === vault.layer
          const pct = Math.min(100, Math.round((vault.usedTokens / Math.max(1, vault.budgetTokens)) * 100))
          const layerLabel = t(`memory.layer.${vault.layer}`)
          return (
            <button
              key={vault.layer}
              type="button"
              className={`${css.vaultCard} ${isSelected ? css.vaultCardActive : ''}`}
              aria-pressed={isSelected}
              aria-label={t('memory.vault.cardAria', { layer: layerLabel })}
              data-vault-layer={vault.layer}
              onClick={() => { setLayer(prev => (prev === vault.layer ? 'all' : vault.layer)) }}
            >
              <div className={css.vaultCardHeader}>
                <strong className={css.vaultTitle}>{layerLabel}</strong>
                <span className={`${css.pill} ${vault.isolationMode === 'strict-space' ? css.pillShield : css.pillAccent}`}>
                  {t(`memory.vault.isolation.${vault.isolationMode}`)}
                </span>
              </div>
              <div className={css.metaRow}>
                <span>{t('memory.vault.stats', { active: vault.activeCount, protected: vault.protectedCount })}</span>
                {vault.pausedCount > 0 && (
                  <span className={`${css.pill} ${css.pillWarn}`}>
                    {t('memory.vault.pausedCount', { count: vault.pausedCount })}
                  </span>
                )}
              </div>
              <div className={css.vaultBudgetTrack} aria-hidden="true">
                <div className={css.vaultBudgetFill} style={{ width: `${pct}%` }} />
              </div>
              <span className={css.vaultBudgetMeta}>
                {t('memory.vault.tokens', { used: vault.usedTokens, budget: vault.budgetTokens })}
              </span>
            </button>
          )
        })}
      </div>

      <div className={css.layerBar} role="group" aria-label={t('memory.aria.layers')}>
        {LAYER_FILTERS.map(candidate => (
          <button
            key={candidate}
            type="button"
            aria-pressed={layer === candidate}
            className={`${css.layerChip} ${layer === candidate ? css.layerChipActive : ''}`}
            onClick={() => { setLayer(candidate) }}
          >
            {t(`memory.layer.${candidate}`)}
          </button>
        ))}
      </div>

      {showCreate && (
        <form className={css.createForm} onSubmit={(event) => { void handleCreate(event) }}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('memory.create.statement')}</span>
            <textarea
              className={css.fieldTextarea}
              required
              placeholder={t('memory.create.statementPlaceholder')}
              value={createStatement}
              onChange={(event) => { setCreateStatement(event.target.value) }}
            />
          </label>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.layer')}</span>
              <select
                className={css.fieldSelect}
                value={createLayer}
                onChange={(event) => { setCreateLayer(event.target.value as MemoryExplorerLayer) }}
              >
                {WRITE_LAYERS.map(option => (
                  <option key={option} value={option}>{t(`memory.layer.${option}`)}</option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.kind')}</span>
              <select
                className={css.fieldSelect}
                value={createKind}
                onChange={(event) => { setCreateKind(event.target.value as MemoryExplorerKind) }}
              >
                {WRITE_KINDS.map(option => (
                  <option key={option} value={option}>{t(`memory.kind.${option}`)}</option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.entities')}</span>
              <input
                type="text"
                className={css.fieldInput}
                placeholder={t('memory.create.entitiesPlaceholder')}
                value={createEntities}
                onChange={(event) => { setCreateEntities(event.target.value) }}
              />
            </label>
          </div>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.relationSource')}</span>
              <input
                type="text"
                className={css.fieldInput}
                value={createRelSource}
                onChange={(event) => { setCreateRelSource(event.target.value) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.relationName')}</span>
              <input
                type="text"
                className={css.fieldInput}
                value={createRelName}
                onChange={(event) => { setCreateRelName(event.target.value) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('memory.create.relationTarget')}</span>
              <input
                type="text"
                className={css.fieldInput}
                value={createRelTarget}
                onChange={(event) => { setCreateRelTarget(event.target.value) }}
              />
            </label>
          </div>
          <div className={css.formFooter}>
            <button type="button" className={css.actionBtn} onClick={() => { setShowCreate(false) }}>
              {t('memory.fact.cancel')}
            </button>
            <button type="submit" className={`${css.actionBtn} ${css.actionBtnPrimary}`} disabled={busyId === 'create'}>
              {t('memory.create.submit')}
            </button>
          </div>
        </form>
      )}

      <div className={css.viewTabs} role="tablist" aria-label={t('memory.aria.views')}>
        {([
          ['facts', 'memory.view.facts', facts.length],
          ['episodes', 'memory.view.episodes', episodes.length],
          ['procedures', 'memory.view.procedures', procedures.length],
          ['graph', 'memory.view.graph', edges.length],
          ['governance', 'memory.view.governance', governanceQueue.length],
          ['operations', 'memory.view.operations', lifecycleEvents.length],
          ['consolidation', 'memory.view.consolidation', contradictions.length + consolidationRuns.length],
          ['trace', 'memory.view.trace', traceResult?.scoreBreakdown.length ?? 0],
        ] as const).map(([id, labelKey, count]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`${css.viewTab} ${view === id ? css.viewTabActive : ''}`}
            onClick={() => { setView(id) }}
          >
            <span>{t(labelKey)}</span>
            <span className={css.tabCount}>{count}</span>
          </button>
        ))}
      </div>

      {statusMessage !== undefined && (
        <p className={`${css.banner} ${statusMessage.error ? css.bannerError : ''}`} role={statusMessage.error ? 'alert' : 'status'}>
          {statusMessage.text}
        </p>
      )}

      {loading && snapshot === undefined && (
        <p className={css.empty} role="status">{t('memory.loading')}</p>
      )}

      {view === 'facts' && snapshot !== undefined && (
        <div className={css.list} role="tabpanel">
          {facts.length === 0 ? (
            <p className={css.empty}>{t('memory.fact.empty')}</p>
          ) : facts.map((fact) => {
            const isArchived = fact.invalidAt !== undefined || fact.archivedAt !== undefined
            const isPaused = fact.paused === true
            const isEditing = editingFactId === fact.id
            const isBusy = busyId !== undefined && busyId.endsWith(`:${fact.id}`)
            return (
              <article key={fact.id} className={`${css.card} ${isArchived ? css.cardArchived : ''} ${isPaused ? css.cardPaused : ''}`}>
                <div className={css.cardHeader}>
                  <div className={css.badges}>
                    <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.layer.${fact.scopeLayer}`)}</span>
                    <span className={css.pill}>{t(`memory.kind.${fact.kind}`)}</span>
                    <span className={css.pill}>{t(`memory.trust.${fact.trust}`)}</span>
                    {fact.pinned && <span className={`${css.pill} ${css.pillShield}`}>{t('memory.fact.protected')}</span>}
                    {!isArchived && (
                      <span className={`${css.pill} ${isPaused ? css.pillWarn : css.pillSuccess}`}>
                        {t(isPaused ? 'memory.fact.paused' : 'memory.fact.active')}
                      </span>
                    )}
                    {isArchived && <span className={`${css.pill} ${css.pillDanger}`}>{t('memory.fact.archived')}</span>}
                  </div>
                  <div className={css.actionsRow}>
                    {!isArchived && (
                      <button
                        type="button"
                        className={`${css.actionBtn} ${isPaused ? css.actionBtnPrimary : ''}`}
                        disabled={isBusy}
                        data-fact-pause-toggle={fact.id}
                        onClick={() => {
                          void runMutation(
                            `pause:${fact.id}`,
                            signal => port.pauseMemory({ factId: fact.id, paused: !isPaused }, signal),
                            isPaused ? 'memory.fact.resumedSuccess' : 'memory.fact.pausedSuccess',
                          )
                        }}
                      >
                        {t(isPaused ? 'memory.fact.resume' : 'memory.fact.pause')}
                      </button>
                    )}
                    {!isArchived && !isEditing && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={isBusy}
                        onClick={() => {
                          setEditingFactId(fact.id)
                          setEditStatement(fact.statement)
                          setEditEntities(fact.entities.join(', '))
                        }}
                      >
                        {t('memory.fact.edit')}
                      </button>
                    )}
                    {!isArchived && fact.trust !== 'verified' && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={isBusy}
                        onClick={() => { void runMutation(`verify:${fact.id}`, signal => port.verifyMemory({ factId: fact.id }, signal)) }}
                      >
                        {t('memory.fact.verify')}
                      </button>
                    )}
                    {!isArchived && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={isBusy}
                        onClick={() => {
                          void runMutation(`pin:${fact.id}`, signal => port.pinMemory({ factId: fact.id, pinned: !fact.pinned }, signal))
                        }}
                      >
                        {t(fact.pinned ? 'memory.fact.unpin' : 'memory.fact.pin')}
                      </button>
                    )}
                    {!isArchived ? (
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={isBusy}
                        onClick={() => { void runMutation(`forget:${fact.id}`, signal => port.forgetMemory({ factId: fact.id }, signal)) }}
                      >
                        {t('memory.fact.forget')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`${css.actionBtn} ${css.actionBtnPrimary}`}
                        disabled={isBusy}
                        onClick={() => { void runMutation(`restore:${fact.id}`, signal => port.restoreMemory({ factId: fact.id }, signal)) }}
                      >
                        {t('memory.fact.restore')}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div className={css.editBox}>
                    <textarea
                      className={css.fieldTextarea}
                      aria-label={t('memory.create.statement')}
                      value={editStatement}
                      onChange={(event) => { setEditStatement(event.target.value) }}
                    />
                    <input
                      type="text"
                      className={css.fieldInput}
                      aria-label={t('memory.create.entities')}
                      value={editEntities}
                      onChange={(event) => { setEditEntities(event.target.value) }}
                    />
                    <div className={css.actionsRow}>
                      <button
                        type="button"
                        className={`${css.actionBtn} ${css.actionBtnPrimary}`}
                        disabled={isBusy}
                        onClick={() => { void handleSaveEdit(fact.id) }}
                      >
                        {t('memory.fact.save')}
                      </button>
                      <button
                        type="button"
                        className={css.actionBtn}
                        onClick={() => { setEditingFactId(undefined) }}
                      >
                        {t('memory.fact.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className={css.statement}>{fact.statement}</p>
                )}

                {fact.entities.length > 0 && (
                  <div className={css.badges}>
                    {fact.entities.map(entity => (
                      <span key={entity} className={css.pill}>{entity}</span>
                    ))}
                  </div>
                )}

                <div className={css.metaRow}>
                  <span>{t('memory.fact.accesses', { count: fact.accessCount })}</span>
                  <span>{t('memory.fact.validFrom', { time: formatDateTime(fact.validFrom) })}</span>
                  {fact.invalidAt !== undefined && (
                    <span>{t('memory.fact.invalidAt', { time: formatDateTime(fact.invalidAt) })}</span>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}

      {view === 'episodes' && snapshot !== undefined && (
        <div role="tabpanel">
          {episodes.length === 0 ? (
            <p className={css.empty}>{t('memory.episode.empty')}</p>
          ) : (
            <div className={css.timeline}>
              {episodes.map(episode => (
                <article key={episode.id} className={css.timelineItem}>
                  <span className={css.timelineDot} aria-hidden="true" />
                  <div className={css.cardHeader}>
                    <div className={css.badges}>
                      <span className={css.pill}>{t(`memory.trust.${episode.trust}`)}</span>
                      <span className={css.metaRow}>
                        {t('memory.episode.range', {
                          sessionId: episode.sessionId,
                          from: episode.fromSeq,
                          to: episode.toSeq,
                        })}
                      </span>
                    </div>
                    {onOpenSession !== undefined && (
                      <button
                        type="button"
                        className={css.actionBtn}
                        onClick={() => { void handleOpenEpisodeSession(episode.sessionId, episode.fromSeq) }}
                      >
                        {t('memory.episode.openSession')}
                      </button>
                    )}
                  </div>
                  <p className={css.statement}>{episode.summary}</p>
                  <span className={css.metaRow}>{formatDateTime(episode.recordedAt)}</span>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {view === 'procedures' && snapshot !== undefined && (
        <div className={css.list} role="tabpanel">
          {procedures.length === 0 ? (
            <p className={css.empty}>{t('memory.procedure.empty')}</p>
          ) : procedures.map((proc) => {
            const total = proc.successes + proc.failures
            const percent = total > 0 ? Math.round((proc.successes / total) * 100) : 100
            return (
              <article key={proc.id} className={css.card}>
                <div className={css.cardHeader}>
                  <strong className={css.statement}>{proc.name}</strong>
                  <div className={css.badges}>
                    <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.layer.${proc.scopeLayer}`)}</span>
                    <span className={css.pill}>{t('memory.procedure.skill', { skill: proc.skill })}</span>
                    <span className={css.pill}>{t(`memory.trust.${proc.trust}`)}</span>
                  </div>
                </div>
                <p className={css.statement}>{proc.description}</p>
                <div className={css.reliabilityTrack} aria-hidden="true">
                  <div className={css.reliabilityFill} style={{ width: `${percent}%` }} />
                </div>
                <div className={css.metaRow}>
                  <span>{t('memory.procedure.stats', { successes: proc.successes, failures: proc.failures })}</span>
                  <span>{t('memory.procedure.reliability', { percent })}</span>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {view === 'graph' && snapshot !== undefined && (
        <div role="tabpanel">
          <MemoryGraphView
            edges={edges}
            communities={communities}
            facts={facts}
            t={t}
            highlightedEntities={traceResult?.seedEntities}
            highlightedPaths={traceResult?.pprPaths}
          />
        </div>
      )}

      {view === 'governance' && snapshot !== undefined && (
        <div className={css.list} role="tabpanel" data-governance-panel="true">
          <h3 className={css.sectionHeading}>{t('memory.governance.heading', { count: governanceQueue.length })}</h3>
          {governanceQueue.length === 0 ? (
            <p className={css.empty}>{t('memory.governance.empty')}</p>
          ) : governanceQueue.map((item) => {
            const isBusy = busyId === `gov:${item.id}`
            return (
              <article key={item.id} className={css.card} data-governance-item={item.id}>
                <div className={css.cardHeader}>
                  <div className={css.badges}>
                    <span className={`${css.pill} ${css.pillWarn}`}>
                      {t(`memory.governance.kind.${item.kind}`)}
                    </span>
                    {item.scopeLayer !== undefined && (
                      <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.layer.${item.scopeLayer}`)}</span>
                    )}
                    {item.entity !== undefined && item.predicate !== undefined && (
                      <span className={css.pill}>
                        {t('memory.conflict.subject', { entity: item.entity, predicate: item.predicate })}
                      </span>
                    )}
                  </div>
                  <span className={css.metaRow}>{formatDateTime(item.createdAt)}</span>
                </div>
                <div className={css.diffGrid}>
                  {item.existingStatement !== undefined && (
                    <div className={css.diffBox}>
                      <span className={css.fieldLabel}>{t('memory.governance.existing')}</span>
                      <p className={css.statement}>{item.existingStatement}</p>
                    </div>
                  )}
                  {item.candidateStatement !== undefined && (
                    <div className={css.diffBox}>
                      <span className={css.fieldLabel}>{t('memory.governance.candidate')}</span>
                      <p className={css.statement}>{item.candidateStatement}</p>
                    </div>
                  )}
                </div>
                {item.reason !== undefined && <span className={css.metaRow}>{item.reason}</span>}
                <div className={css.actionsRow}>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnPrimary}`}
                    disabled={isBusy}
                    onClick={() => {
                      void runMutation(
                        `gov:${item.id}`,
                        signal => port.resolveGovernance({ itemId: item.id, action: 'approve' }, signal),
                        'memory.governance.resolved',
                      )
                    }}
                  >
                    {t('memory.governance.approve')}
                  </button>
                  <button
                    type="button"
                    className={css.actionBtn}
                    disabled={isBusy}
                    onClick={() => {
                      void runMutation(
                        `gov:${item.id}`,
                        signal => port.resolveGovernance({ itemId: item.id, action: 'keep-existing' }, signal),
                        'memory.governance.resolved',
                      )
                    }}
                  >
                    {t('memory.governance.keepExisting')}
                  </button>
                  <button
                    type="button"
                    className={css.actionBtn}
                    disabled={isBusy}
                    onClick={() => {
                      void runMutation(
                        `gov:${item.id}`,
                        signal => port.resolveGovernance({ itemId: item.id, action: 'reject' }, signal),
                        'memory.governance.resolved',
                      )
                    }}
                  >
                    {t('memory.governance.reject')}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {view === 'operations' && snapshot !== undefined && (
        <div className={css.list} role="tabpanel" data-operations-panel="true">
          <h3 className={css.sectionHeading}>{t('memory.operations.analyticsHeading', { count: clientAnalytics.length })}</h3>
          {clientAnalytics.length === 0 ? (
            <p className={css.empty}>{t('memory.operations.analyticsEmpty')}</p>
          ) : (
            <div className={css.analyticsGrid}>
              {clientAnalytics.map(client => (
                <article key={client.clientId} className={css.card} data-client-analytics={client.clientId}>
                  <div className={css.cardHeader}>
                    <strong className={css.statement}>{client.clientId}</strong>
                    <span className={css.metaRow}>{formatDateTime(client.lastActivityAt)}</span>
                  </div>
                  <span className={css.metaRow}>
                    {t('memory.operations.clientSummary', {
                      total: client.totalEvents,
                      adds: client.adds,
                      updates: client.updates,
                      deletes: client.deletes,
                      noops: client.noops,
                      pauses: client.pauses,
                      recalls: client.recalls,
                    })}
                  </span>
                </article>
              ))}
            </div>
          )}

          <h3 className={css.sectionHeading}>{t('memory.operations.eventsHeading', { count: lifecycleEvents.length })}</h3>
          {lifecycleEvents.length === 0 ? (
            <p className={css.empty}>{t('memory.operations.eventsEmpty')}</p>
          ) : lifecycleEvents.map((event) => {
            const opClass = event.operation === 'ADD' || event.operation === 'RESUME'
              ? css.pillSuccess
              : event.operation === 'UPDATE' || event.operation === 'PAUSE'
                ? css.pillWarn
                : event.operation === 'DELETE'
                  ? css.pillDanger
                  : css.pillAccent
            return (
              <article key={event.id} className={css.card} data-lifecycle-op={event.operation}>
                <div className={css.cardHeader}>
                  <div className={css.badges}>
                    <span className={`${css.pill} ${opClass}`}>
                      {t(`memory.operations.op.${event.operation}`)}
                    </span>
                    <span className={css.pill}>{event.clientId}</span>
                    {event.scopeLayer !== undefined && (
                      <span className={css.pill}>{t(`memory.layer.${event.scopeLayer}`)}</span>
                    )}
                  </div>
                  <span className={css.metaRow}>{formatDateTime(event.recordedAt)}</span>
                </div>
                {(event.previousStatement !== undefined || event.newStatement !== undefined) && (
                  <div className={css.diffGrid}>
                    {event.previousStatement !== undefined && (
                      <div className={css.diffBox}>
                        <span className={css.fieldLabel}>{t('memory.operations.diffBefore')}</span>
                        <p className={css.statement}>{event.previousStatement}</p>
                      </div>
                    )}
                    {event.newStatement !== undefined && (
                      <div className={css.diffBox}>
                        <span className={css.fieldLabel}>{t('memory.operations.diffAfter')}</span>
                        <p className={css.statement}>{event.newStatement}</p>
                      </div>
                    )}
                  </div>
                )}
                {event.reason !== undefined && <span className={css.metaRow}>{event.reason}</span>}
              </article>
            )
          })}
        </div>
      )}

      {view === 'consolidation' && snapshot !== undefined && (
        <div className={css.list} role="tabpanel">
          <h3 className={css.sectionHeading}>{t('memory.conflict.heading', { count: contradictions.length })}</h3>
          {contradictions.length === 0 ? (
            <p className={css.empty}>{t('memory.conflict.empty')}</p>
          ) : contradictions.map((conflict) => {
            const conflictKey = `${conflict.entity}:${conflict.predicate}:${conflict.preferred}`
            return (
              <article key={conflictKey} className={css.card}>
                <div className={css.cardHeader}>
                  <strong className={css.statement}>
                    {t('memory.conflict.subject', { entity: conflict.entity, predicate: conflict.predicate })}
                  </strong>
                </div>
                <div className={css.conflictGrid}>
                  {conflict.facts.map((factId) => {
                    const detail = factById.get(factId)
                    const losers = conflict.facts.filter(other => other !== factId)
                    const isPreferred = factId === conflict.preferred
                    return (
                      <div key={factId} className={css.conflictOption}>
                        <div className={css.badges}>
                          {isPreferred && <span className={`${css.pill} ${css.pillAccent}`}>{t('memory.conflict.preferred')}</span>}
                          {detail !== undefined && <span className={css.pill}>{t(`memory.trust.${detail.trust}`)}</span>}
                        </div>
                        <p className={css.statement}>{detail?.statement ?? factId}</p>
                        <button
                          type="button"
                          className={`${css.actionBtn} ${isPreferred ? css.actionBtnPrimary : ''}`}
                          disabled={busyId === `resolve:${factId}`}
                          onClick={() => {
                            void runMutation(
                              `resolve:${factId}`,
                              signal => port.resolveContradiction({ winnerFactId: factId, loserFactIds: losers }, signal),
                              'memory.conflict.resolved',
                            )
                          }}
                        >
                          {t('memory.conflict.keep')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              </article>
            )
          })}

          <div className={css.cardHeader}>
            <h3 className={css.sectionHeading}>{t('memory.runs.heading', { count: consolidationRuns.length })}</h3>
            <button
              type="button"
              className={`${css.actionBtn} ${css.actionBtnPrimary}`}
              disabled={consolidating}
              onClick={() => { void handleConsolidate() }}
            >
              {consolidating ? t('memory.consolidating') : t('memory.consolidateNow')}
            </button>
          </div>
          {consolidationRuns.length === 0 ? (
            <p className={css.empty}>{t('memory.runs.empty')}</p>
          ) : consolidationRuns.map(run => (
            <article key={run.id} className={css.card}>
              <div className={css.cardHeader}>
                <span className={`${css.pill} ${css.pillAccent}`}>{run.scopeKey}</span>
                <span className={css.metaRow}>{formatDateTime(run.finishedAt)}</span>
              </div>
              <p className={css.statement}>{run.summary}</p>
              <div className={css.metaRow}>
                <span>
                  {t('memory.runs.metrics', {
                    promoted: run.promotedCount,
                    merged: run.mergedCount,
                    invalidated: run.invalidatedCount,
                  })}
                </span>
              </div>
            </article>
          ))}
        </div>
      )}

      {view === 'trace' && (
        <div className={css.list} role="tabpanel" data-memory-trace-panel="true">
          <div className={css.heading}>
            <h3 className={css.sectionHeading}>{t('memory.trace.title')}</h3>
            <p className={css.subtitle}>{t('memory.trace.subtitle')}</p>
          </div>
          <form className={css.traceForm} onSubmit={(event) => { void handleRunTrace(event) }}>
            <input
              type="search"
              className={css.searchInput}
              placeholder={t('memory.trace.queryPlaceholder')}
              aria-label={t('memory.trace.queryPlaceholder')}
              value={traceQuery}
              onChange={(event) => { setTraceQuery(event.target.value) }}
              data-trace-query-input="true"
            />
            <input
              type="text"
              className={css.fieldInput}
              placeholder={t('memory.trace.entitiesPlaceholder')}
              aria-label={t('memory.trace.entitiesPlaceholder')}
              value={traceEntities}
              onChange={(event) => { setTraceEntities(event.target.value) }}
              data-trace-entities-input="true"
            />
            <input
              type="number"
              min={64}
              max={32000}
              className={`${css.fieldInput} ${css.traceBudgetInput}`}
              aria-label={t('memory.trace.budgetLabel')}
              value={traceBudget}
              onChange={(event) => { setTraceBudget(event.target.value) }}
              data-trace-budget-input="true"
            />
            <button
              type="submit"
              className={`${css.actionBtn} ${css.actionBtnPrimary}`}
              disabled={tracing || traceQuery.trim().length === 0}
              data-trace-run-btn="true"
            >
              {tracing ? t('memory.trace.running') : t('memory.trace.run')}
            </button>
          </form>

          {traceResult === undefined ? (
            <p className={css.empty}>{t('memory.trace.empty')}</p>
          ) : (
            <>
              <div className={css.card} data-trace-summary="true">
                <div className={css.metaRow}>
                  <span>
                    {t('memory.trace.metrics', {
                      candidates: traceResult.candidatesEvaluated,
                      packed: traceResult.compiledFactsCount,
                      ms: Math.round(traceResult.durationMs * 10) / 10,
                      used: traceResult.tokenBudgetUsed,
                      max: traceResult.tokenBudgetMax,
                    })}
                  </span>
                </div>

                <div className={css.layerPackRow}>
                  <strong className={css.fieldLabel}>{t('memory.trace.seeds')}</strong>
                  {traceResult.seedEntities.length === 0 ? (
                    <span className={css.metaRow}>{t('memory.trace.noSeeds')}</span>
                  ) : (
                    <div className={css.badges}>
                      {traceResult.seedEntities.map(seed => (
                        <span key={seed} className={`${css.pill} ${css.pillAccent}`} data-trace-seed={seed}>
                          {seed}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className={css.layerPackRow}>
                  <strong className={css.fieldLabel}>{t('memory.trace.layerBudget')}</strong>
                  <div className={css.layerPackTrack} aria-hidden="true">
                    {WRITE_LAYERS.map((layerName) => {
                      const used = traceResult.layerTokenUsage[layerName] ?? 0
                      if (used <= 0) return null
                      const pct = Math.min(100, Math.round((used / Math.max(1, traceResult.tokenBudgetMax)) * 100))
                      return <div key={layerName} className={css.layerPackSegment} style={{ width: `${Math.max(4, pct)}%` }} />
                    })}
                  </div>
                  <div className={css.badges}>
                    {WRITE_LAYERS.map((layerName) => {
                      const used = traceResult.layerTokenUsage[layerName] ?? 0
                      return (
                        <span key={layerName} className={css.pill}>
                          {t('memory.trace.layerTokens', { layer: t(`memory.layer.${layerName}`), tokens: used })}
                        </span>
                      )
                    })}
                  </div>
                </div>
              </div>

              <div className={css.card} data-trace-ppr="true">
                <strong className={css.sectionHeading}>
                  {t('memory.trace.pprPaths', { hops: traceResult.pprHops })}
                </strong>
                {traceResult.pprPaths.length === 0 ? (
                  <span className={css.metaRow}>{t('memory.trace.noPprPaths')}</span>
                ) : (
                  <div className={css.pprPathList}>
                    {traceResult.pprPaths.map((pprPath) => {
                      const label = pprPath.entities.join(' → ')
                      return (
                        <div key={`${label}:${pprPath.hops}`} className={css.pprPathRow} data-trace-ppr-path={label}>
                          <span>{label}</span>
                          <span className={`${css.pill} ${css.pillAccent}`}>
                            {t('memory.trace.hopBadge', { hops: pprPath.hops, score: pprPath.score.toFixed(3) })}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {edges.length > 0 && (
                <div className={css.card} data-trace-graph-preview="true">
                  <strong className={css.sectionHeading}>{t('memory.trace.graphPreview')}</strong>
                  <MemoryGraphView
                    edges={edges}
                    communities={communities}
                    facts={facts}
                    t={t}
                    highlightedEntities={traceResult.seedEntities}
                    highlightedPaths={traceResult.pprPaths}
                  />
                </div>
              )}

              <div className={css.list} data-trace-breakdown="true">
                <h4 className={css.sectionHeading}>{t('memory.trace.scoresHeading')}</h4>
                {traceResult.scoreBreakdown.length === 0 ? (
                  <p className={css.empty}>{t('memory.trace.noCandidates')}</p>
                ) : traceResult.scoreBreakdown.map((row) => {
                  const signals = [
                    ['ppr', row.ppr] as const,
                    ['fts', row.fts] as const,
                    ['vector', row.vector] as const,
                    ['recency', row.recency] as const,
                    ['trust', row.trustWeight] as const,
                    ['total', row.total] as const,
                  ]
                  return (
                    <article key={row.factId} className={css.card} data-trace-candidate={row.factId}>
                      <div className={css.cardHeader}>
                        <div className={css.badges}>
                          <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.layer.${row.scopeLayer}`)}</span>
                          <span className={css.pill}>{t(`memory.trust.${row.trust}`)}</span>
                          <span className={`${css.pill} ${row.packed ? css.pillAccent : css.pillDanger}`}>
                            {t(row.packed ? 'memory.trace.packedBadge' : 'memory.trace.omittedBadge')}
                          </span>
                        </div>
                        <strong className={css.pill}>{`${t('memory.trace.signal.total')}: ${row.total.toFixed(3)}`}</strong>
                      </div>
                      <p className={css.statement}>{row.statement}</p>
                      <div className={css.scoreBarsGrid}>
                        {signals.map(([key, value]) => {
                          const pct = Math.min(100, Math.max(0, Math.round(value * 100)))
                          return (
                            <div key={key} className={css.scoreBarItem}>
                              <div className={css.scoreBarHeader}>
                                <span>{t(`memory.trace.signal.${key}`)}</span>
                                <span>{value.toFixed(3)}</span>
                              </div>
                              <div className={css.scoreBarTrack} aria-hidden="true">
                                <div className={css.scoreBarFill} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </article>
                  )
                })}
              </div>

              {traceResult.recentConsolidations.length > 0 && (
                <div className={css.list} data-trace-consolidations="true">
                  <h4 className={css.sectionHeading}>{t('memory.trace.consolidationDiffs')}</h4>
                  {traceResult.recentConsolidations.map(run => (
                    <article key={run.id} className={css.card}>
                      <div className={css.cardHeader}>
                        <span className={`${css.pill} ${css.pillAccent}`}>{run.scopeKey}</span>
                        <span className={css.metaRow}>{formatDateTime(run.finishedAt)}</span>
                      </div>
                      <p className={css.statement}>{run.summary}</p>
                      <span className={css.metaRow}>
                        {t('memory.runs.metrics', {
                          promoted: run.promotedCount,
                          merged: run.mergedCount,
                          invalidated: run.invalidatedCount,
                        })}
                      </span>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
