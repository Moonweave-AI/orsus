/**
 * Clean, automated 3-view Mem0 + Zep Memory workspace:
 * 1. Memories Feed + Bi-Temporal Slide-Over Detail Sheet
 * 2. Knowledge Graph & Entities + Conversational "Ask Memory" Assistant
 * 3. Sources (Automatically Ingested Episodes Stream)
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import { IconEllipsisOutlineRegular, Menu, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
} from '../types.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey } from './locales.ts'
import type { KnowledgePort } from './port.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import { MemoryGraphView } from './MemoryGraphView.tsx'
import css from './MemoryExplorer.module.css'

/** Clean 3-view tabs offered by {@link MemoryExplorer}. */
export type MemoryExplorerView = 'memories' | 'graph' | 'sources'

/** Human-friendly scope filter pills shown in the header. */
export type MemoryScopeFilter = 'all' | 'personal' | 'workspace' | 'agent'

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
  /** Optional handler to jump from a session source card into its source session. */
  readonly onOpenSession?: ((sessionId: string, seq: number, signal: AbortSignal) => Promise<void>) | undefined
  /** Optional callback invoked after navigating away from an embedded palette view. */
  readonly onClose?: (() => void) | undefined
}

const SCOPE_FILTERS: readonly MemoryScopeFilter[] = ['all', 'personal', 'workspace', 'agent']
const WRITE_LAYERS: readonly MemoryExplorerLayer[] = ['global', 'space', 'project', 'agent']
const WRITE_KINDS: readonly MemoryExplorerKind[] = ['fact', 'preference', 'procedure']

type SourceBadgeKind = 'page' | 'comms' | 'project' | 'task' | 'goal' | 'session' | 'manual'

function inferSourceKind(sourceSessionId: string, summaryHint = ''): SourceBadgeKind {
  if (sourceSessionId.startsWith('page:') || summaryHint.startsWith('[文档]')) return 'page'
  if (sourceSessionId.startsWith('comms:') || summaryHint.startsWith('[对话]')) return 'comms'
  if (sourceSessionId.startsWith('project:') || summaryHint.startsWith('[项目]')) return 'project'
  if (sourceSessionId.startsWith('task:') || summaryHint.startsWith('[任务]')) return 'task'
  if (sourceSessionId.startsWith('goal:') || summaryHint.startsWith('[目标]')) return 'goal'
  if (sourceSessionId.startsWith('explorer:')) return 'manual'
  return 'session'
}

const SOURCE_CHIP_KEY: Readonly<Record<SourceBadgeKind, KnowledgeKey>> = {
  page: 'memory.sourceChip.page',
  comms: 'memory.sourceChip.comms',
  project: 'memory.sourceChip.project',
  task: 'memory.sourceChip.task',
  goal: 'memory.sourceChip.goal',
  session: 'memory.sourceChip.session',
  manual: 'memory.sourceChip.manual',
}

function matchesScopeFilter(layer: MemoryExplorerLayer, scopeFilter: MemoryScopeFilter): boolean {
  switch (scopeFilter) {
    case 'all': return true
    case 'personal': return layer === 'global'
    case 'workspace': return layer === 'space' || layer === 'project'
    case 'agent': return layer === 'agent' || layer === 'session'
  }
}

function formatDateTime(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso
}

function formatRelativeTime(iso: string, t: KnowledgeTranslate): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return formatDateTime(iso)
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

function splitEntities(raw: string): readonly string[] {
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(part => part.length > 0)
}

function isRealSessionId(sessionId: string): boolean {
  return !sessionId.startsWith('page:')
    && !sessionId.startsWith('comms:')
    && !sessionId.startsWith('project:')
    && !sessionId.startsWith('task:')
    && !sessionId.startsWith('goal:')
    && !sessionId.startsWith('explorer:')
}

/**
 * Clean 3-view Mem0 + Zep Memory Explorer for browsing auto-synced memories, exploring the
 * temporal entity knowledge graph with Ask Memory, and reviewing automatically ingested sources.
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
  const [scopeFilter, setScopeFilter] = useState<MemoryScopeFilter>('all')
  const [view, setView] = useState<MemoryExplorerView>('memories')
  const [search, setSearch] = useState(initialSearch ?? '')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [snapshot, setSnapshot] = useState<MemoryExplorerSnapshot | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [busyId, setBusyId] = useState<string | undefined>(undefined)
  const [statusMessage, setStatusMessage] = useState<{ readonly text: string; readonly error: boolean } | undefined>(undefined)
  const [showCreate, setShowCreate] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // Detail slide-over drawer & cross-view navigation state
  const [menuFactId, setMenuFactId] = useState<string | undefined>(undefined)
  const [selectedFactId, setSelectedFactId] = useState<string | undefined>(undefined)
  const [graphSelectedEntity, setGraphSelectedEntity] = useState<string | undefined>(undefined)
  const [askResult, setAskResult] = useState<MemoryExplorerTraceResult | undefined>(undefined)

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

  const mounted = useRef(true)
  const requestSeq = useRef(0)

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
    if (lease.aborted) {
      setLoading(false)
      return
    }
    const seq = ++requestSeq.current
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setLoading(true)
    setLoadError(undefined)
    const query = search.trim()
    void port.listMemories({
      layer: scopeFilter === 'personal' ? 'global' : 'all',
      ...(query.length > 0 ? { search: query } : {}),
      includeArchived,
      limit: 150,
    }, signal).then((result) => {
      if (signal.aborted || !mounted.current || seq !== requestSeq.current) return
      setLoading(false)
      if (result.ok) {
        setSnapshot(result.value)
        setLoadError(undefined)
      } else {
        setLoadError(t(failureKey(result.error)))
      }
    }).catch(() => {
      if (signal.aborted || !mounted.current || seq !== requestSeq.current) return
      setLoading(false)
      setLoadError(t('memory.loadError'))
    })
    return () => { controller.abort() }
  }, [port, lease, scopeFilter, search, includeArchived, refreshTick, t])

  const loadMore = async (): Promise<void> => {
    if (snapshot?.next === undefined || loadingMore || isLeaseAborted()) return
    const seq = requestSeq.current
    setLoadingMore(true)
    try {
      const result = await port.listMemories({
        layer: scopeFilter === 'personal' ? 'global' : 'all',
        ...(search.trim() === '' ? {} : { search: search.trim() }),
        includeArchived,
        limit: 150,
        after: snapshot.next,
      }, lease)
      if (!mounted.current || lease.aborted || seq !== requestSeq.current) return
      if (!result.ok) {
        setLoadError(t(failureKey(result.error)))
        return
      }
      setSnapshot(previous => previous === undefined ? result.value : {
        ...result.value,
        facts: [...new Map([...previous.facts, ...result.value.facts].map(fact => [fact.id, fact])).values()],
      })
      setLoadError(undefined)
    } catch (_error) {
      if (!lease.aborted && mounted.current && seq === requestSeq.current) setLoadError(t('memory.loadError'))
    } finally {
      if (mounted.current) setLoadingMore(false)
    }
  }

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

  const handleOpenEpisodeSession = async (sessionId: string, seq: number): Promise<void> => {
    if (onOpenSession === undefined || isLeaseAborted() || !isRealSessionId(sessionId)) return
    try {
      await onOpenSession(sessionId, seq, lease)
      onClose?.()
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.open'), error: true })
    }
  }

  const handleAskMemory = useCallback(async (query: string): Promise<MemoryExplorerTraceResult | undefined> => {
    if (isLeaseAborted()) return undefined
    setStatusMessage(undefined)
    try {
      const result = await port.traceRecall({
        query,
        layer: scopeFilter === 'personal' ? 'global' : 'all',
        tokenBudget: 1200,
        limit: 16,
      }, lease)
      if (!mounted.current || isLeaseAborted()) return undefined
      if (result.ok) {
        setAskResult(result.value)
        return result.value
      }
      setStatusMessage({ text: t(failureKey(result.error)), error: true })
      return undefined
    } catch {
      if (mounted.current && !isLeaseAborted()) setStatusMessage({ text: t('error.generic'), error: true })
      return undefined
    }
  }, [lease, port, scopeFilter, t])

  const allFacts = snapshot?.facts ?? []
  const visibleFacts = useMemo(
    () => allFacts.filter(fact => matchesScopeFilter(fact.scopeLayer, scopeFilter)),
    [allFacts, scopeFilter],
  )
  const episodes = snapshot?.episodes ?? []
  const edges = useMemo(
    () => (snapshot?.edges ?? []).filter(edge => matchesScopeFilter(edge.scopeLayer, scopeFilter)),
    [snapshot?.edges, scopeFilter],
  )
  const communities = snapshot?.communities ?? []
  const entitySummaries = snapshot?.entitySummaries ?? []
  const archivedHistory = snapshot?.archivedHistory ?? []

  const totalEntities = useMemo(() => {
    const set = new Set(entitySummaries.map(entity => entity.entityName.trim().toLowerCase()))
    for (const fact of allFacts) {
      for (const ent of fact.entities) set.add(ent.trim().toLowerCase())
    }
    for (const edge of snapshot?.edges ?? []) {
      set.add(edge.sourceEntity.trim().toLowerCase())
      set.add(edge.targetEntity.trim().toLowerCase())
    }
    return set.size
  }, [entitySummaries, allFacts, snapshot?.edges])

  const selectedFact = useMemo(
    () => allFacts.find(f => f.id === selectedFactId),
    [allFacts, selectedFactId],
  )

  const priorVersionsForSelected = useMemo((): readonly MemoryExplorerFact[] => {
    if (selectedFact === undefined) return []
    const archivedFromFeed = allFacts.filter(
      f => f.id !== selectedFact.id && (f.invalidAt !== undefined || f.archivedAt !== undefined),
    )
    const pool = [...archivedHistory, ...archivedFromFeed]
    const seen = new Set<string>()
    const matches: MemoryExplorerFact[] = []
    const selectedEntities = new Set(selectedFact.entities.map(e => e.trim().toLowerCase()))
    for (const candidate of pool) {
      if (candidate.id === selectedFact.id || seen.has(candidate.id)) continue
      const sameSlot = selectedFact.entity !== undefined
        && selectedFact.predicate !== undefined
        && candidate.entity?.toLowerCase() === selectedFact.entity.toLowerCase()
        && candidate.predicate?.toLowerCase() === selectedFact.predicate.toLowerCase()
      const sharedEntity = candidate.entities.some(e => selectedEntities.has(e.trim().toLowerCase()))
      if (sameSlot || (selectedFact.entity === undefined && sharedEntity && candidate.invalidAt !== undefined)) {
        seen.add(candidate.id)
        matches.push(candidate)
      }
    }
    return matches.sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom)).slice(0, 6)
  }, [selectedFact, archivedHistory, allFacts])

  const sourceEpisodeForSelected = useMemo((): MemoryExplorerEpisode | undefined => {
    if (selectedFact === undefined) return undefined
    return episodes.find(ep => ep.sessionId === selectedFact.sourceSessionId)
  }, [selectedFact, episodes])

  const factsBySourceSession = useMemo(() => {
    const map = new Map<string, MemoryExplorerFact[]>()
    for (const fact of allFacts) {
      const list = map.get(fact.sourceSessionId) ?? []
      list.push(fact)
      map.set(fact.sourceSessionId, list)
    }
    return map
  }, [allFacts])

  const jumpToEntityInGraph = (entityName: string): void => {
    setGraphSelectedEntity(entityName)
    setView('graph')
  }

  return (
    <section className={css.root} data-memory-explorer="true" aria-label={t('memory.aria.explorer')}>
      <header className={css.header}>
        <div className={css.titleGroup}>
          <h2 className={css.title}>{t('memory.title')}</h2>
          <span className={css.syncStatusPill} data-auto-sync-status="true">
            <span className={css.syncDot} aria-hidden="true" />
            {t('memory.autoSyncStatus', { facts: allFacts.length, entities: totalEntities })}
          </span>
        </div>
        <div className={css.headerActions}>
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnPrimary}`}
            onClick={() => { setShowCreate(open => !open) }}
          >
            {t('memory.addMemory')}
          </button>
        </div>
      </header>

      <div className={css.controlsRow}>
        <input
          type="search"
          className={css.searchInput}
          placeholder={t('memory.searchPlaceholder')}
          aria-label={t('memory.searchPlaceholder')}
          value={search}
          onChange={(event) => { setSearch(event.target.value) }}
        />
        <div className={css.scopeBar} role="group" aria-label={t('memory.aria.scopes')}>
          {SCOPE_FILTERS.map(candidate => (
            <button
              key={candidate}
              type="button"
              aria-pressed={scopeFilter === candidate}
              data-scope-pill={candidate}
              className={`${css.scopePill} ${scopeFilter === candidate ? css.scopePillActive : ''}`}
              onClick={() => { setScopeFilter(candidate) }}
            >
              {t(`memory.scope.${candidate}`)}
            </button>
          ))}
        </div>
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

      <div className={css.navRow}>
        <div className={css.viewTabs} role="tablist" aria-label={t('memory.aria.views')}>
          {([
            ['memories', 'memory.view.memories', visibleFacts.length],
            ['graph', 'memory.view.graph', totalEntities],
            ['sources', 'memory.view.sources', episodes.length],
          ] as const).map(([id, labelKey, count]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              data-memory-view-tab={id}
              className={`${css.viewTab} ${view === id ? css.viewTabActive : ''}`}
              onClick={() => { setView(id) }}
            >
              <span>{t(labelKey)}</span>
              <span className={css.tabCount}>{count}</span>
            </button>
          ))}
        </div>
        {view === 'memories' && (
          <label className={css.checkboxLabel}>
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => { setIncludeArchived(event.target.checked) }}
            />
            <span>{t('memory.showArchived')}</span>
          </label>
        )}
      </div>

      {statusMessage !== undefined && (
        <p className={`${css.banner} ${statusMessage.error ? css.bannerError : ''}`} role={statusMessage.error ? 'alert' : 'status'}>
          {statusMessage.text}
        </p>
      )}

      {loadError !== undefined && (
        <div className={css.errorCard} role="alert" data-memory-error-state="true">
          <p className={css.statement}>{loadError}</p>
          <button type="button" className={`${css.actionBtn} ${css.actionBtnPrimary}`} onClick={triggerRefresh}>
            {t('retry')}
          </button>
        </div>
      )}

      {loading && snapshot === undefined && loadError === undefined && (
        <p className={css.empty} role="status">{t('memory.loading')}</p>
      )}

      {view === 'memories' && snapshot !== undefined && (
        <div className={selectedFact !== undefined ? css.feedWithDrawer : css.feedOnly} role="tabpanel">
          <div className={css.list} role="list" aria-label={t('memory.view.memories')}>
            <div className={css.tableHeader} aria-hidden="true">
              <span >{t('memory.table.memory')}</span>
              <span >{t('memory.table.source')}</span>
              <span >{t('memory.table.updated')}</span>
              <span >{t('memory.table.actions')}</span>
            </div>
            {visibleFacts.length === 0 ? (
              <div className={css.emptyCard}>
                <p className={css.empty}>{t('memory.fact.empty')}</p>
              </div>
            ) : visibleFacts.map((fact) => {
              const isArchived = fact.invalidAt !== undefined || fact.archivedAt !== undefined
              const isPaused = fact.paused === true
              const isEditing = editingFactId === fact.id
              const isBusy = busyId !== undefined && busyId.endsWith(`:${fact.id}`)
              const isSelected = selectedFactId === fact.id
              const sourceKind = inferSourceKind(fact.sourceSessionId)
              return (
                <article
                  key={fact.id}
                  data-memory-card={fact.id}
                  role="listitem"
                  className={`${css.memoryRow} ${isArchived ? css.cardArchived : ''} ${isPaused ? css.cardPaused : ''} ${isSelected ? css.memoryRowSelected : ''}`}
                  onClick={() => {
                    if (!isEditing) setSelectedFactId(prev => (prev === fact.id ? undefined : fact.id))
                  }}
                >
                  {isEditing ? (
                    <div
                      className={css.editBox}
                      onClick={(event) => { event.stopPropagation() }}
                    >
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
                    <>
                      <div className={css.memoryRowMain}>
                        <button
                          type="button"
                          className={css.memoryStatement}
                          aria-expanded={isSelected}
                          onClick={(event) => {
                            event.stopPropagation()
                            setSelectedFactId(previous => previous === fact.id ? undefined : fact.id)
                          }}
                        >{fact.statement}</button>
                        <div className={css.rowActions} onClick={(event) => { event.stopPropagation() }}>
                          <Menu
                            portal compact dense autoFocus align="end"
                            open={menuFactId === fact.id}
                            onClose={() => { setMenuFactId(undefined) }}
                            anchor={(
                              <Tooltip label={t('memory.fact.more')} portal>
                                <button
                                  type="button"
                                  className={css.subtleBtn}
                                  aria-label={t('memory.fact.more')}
                                  aria-haspopup="menu"
                                  aria-expanded={menuFactId === fact.id}
                                  data-memory-menu={fact.id}
                                  disabled={isBusy}
                                  onClick={() => { setMenuFactId(current => current === fact.id ? undefined : fact.id) }}
                                ><IconEllipsisOutlineRegular /></button>
                              </Tooltip>
                            )}
                            items={isArchived ? [{ id: 'restore', label: t('memory.fact.restore') }] : [
                              { id: 'edit', label: t('memory.fact.edit') },
                              { id: 'pin', label: t(fact.pinned ? 'memory.fact.unpin' : 'memory.fact.pin') },
                              { id: 'pause', label: t(isPaused ? 'memory.fact.resume' : 'memory.fact.pause') },
                              { type: 'separator', id: 'separator' },
                              { id: 'delete', label: t('memory.fact.delete'), danger: true },
                            ]}
                            onSelect={(action) => {
                              setMenuFactId(undefined)
                              switch (action) {
                                case 'edit':
                                  setEditingFactId(fact.id)
                                  setEditStatement(fact.statement)
                                  setEditEntities(fact.entities.join(', '))
                                  break
                                case 'pin':
                                  void runMutation(`pin:${fact.id}`, signal => port.pinMemory({ factId: fact.id, pinned: !fact.pinned }, signal))
                                  break
                                case 'pause':
                                  void runMutation(`pause:${fact.id}`,
                                    signal => port.pauseMemory({ factId: fact.id, paused: !isPaused }, signal),
                                    isPaused ? 'memory.fact.resumedSuccess' : 'memory.fact.pausedSuccess')
                                  break
                                case 'delete':
                                  void runMutation(`forget:${fact.id}`, signal => port.forgetMemory({ factId: fact.id }, signal))
                                  break
                                case 'restore':
                                  void runMutation(`restore:${fact.id}`, signal => port.restoreMemory({ factId: fact.id }, signal))
                                  break
                              }
                            }}
                          />
                        </div>
                      </div>

                      <div className={css.memoryRowMeta}>
                        <div className={css.badges}>
                          <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.kind.${fact.kind}`)}</span>
                          {fact.pinned && <span className={`${css.pill} ${css.pillShield}`}>{t('memory.fact.pinned')}</span>}
                          {isPaused && <span className={`${css.pill} ${css.pillWarn}`}>{t('memory.fact.paused')}</span>}
                          {isArchived && <span className={`${css.pill} ${css.pillDanger}`}>{t('memory.fact.archived')}</span>}
                          {fact.entities.slice(0, 4).map(entity => (
                            <button
                              key={entity}
                              type="button"
                              className={`${css.pill} ${css.pillButton}`}
                              onClick={(event) => {
                                event.stopPropagation()
                                jumpToEntityInGraph(entity)
                              }}
                            >
                              {entity}
                            </button>
                          ))}
                        </div>
                        <div className={css.metaRight}>
                          <button
                            type="button"
                            className={css.sourceChip}
                            data-source-chip={sourceKind}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (sourceKind === 'session' && onOpenSession !== undefined && isRealSessionId(fact.sourceSessionId)) {
                                void handleOpenEpisodeSession(fact.sourceSessionId, fact.sourceSeq)
                              } else {
                                setView('sources')
                              }
                            }}
                          >
                            {fact.sourceTitle ?? t(sourceKind === 'session' ? 'memory.untitledConversation' : SOURCE_CHIP_KEY[sourceKind])}
                          </button>
                          <span className={css.timestampText}>{formatRelativeTime(fact.validFrom, t)}</span>
                        </div>
                      </div>
                    </>
                  )}
                </article>
              )
            })}
            {snapshot.next !== undefined && (
              <div className={css.loadMoreRow}>
                <button type="button" className={css.actionBtn} disabled={loadingMore} onClick={() => { void loadMore() }}>
                  {t('memory.loadMore')}
                </button>
              </div>
            )}
          </div>

          {selectedFact !== undefined && (
            <aside className={css.detailDrawer} aria-label={t('memory.aria.detail')} data-memory-detail-drawer="true">
              <div className={css.cardHeader}>
                <strong className={css.sectionHeading}>{t('memory.detail.title')}</strong>
                <button
                  type="button"
                  className={css.subtleBtn}
                  onClick={() => { setSelectedFactId(undefined) }}
                >
                  {t('memory.detail.close')}
                </button>
              </div>

              <div className={css.badges}>
                <span className={`${css.pill} ${css.pillAccent}`}>{t(`memory.layer.${selectedFact.scopeLayer}`)}</span>
                <span className={css.pill}>{t(`memory.kind.${selectedFact.kind}`)}</span>
                <span className={css.pill}>{t(`memory.trust.${selectedFact.trust}`)}</span>
              </div>

              <p className={css.statement}>{selectedFact.statement}</p>

              <div className={css.drawerSection}>
                <span className={css.fieldLabel}>{t('memory.detail.historyHeading')}</span>
                <div className={css.historyItem}>
                  <span className={`${css.pill} ${css.pillAccent}`}>{t('memory.detail.currentBadge')}</span>
                  <span className={css.metaRow}>
                    {t('memory.fact.validFrom', { time: formatDateTime(selectedFact.validFrom) })}
                  </span>
                  {selectedFact.invalidAt !== undefined && (
                    <span className={css.metaRow}>
                      {t('memory.fact.invalidAt', { time: formatDateTime(selectedFact.invalidAt) })}
                    </span>
                  )}
                </div>
                {priorVersionsForSelected.length === 0 ? (
                  <span className={css.metaRow}>{t('memory.detail.noPriorVersions')}</span>
                ) : priorVersionsForSelected.map(prior => (
                  <div key={prior.id} className={css.historyItem} data-prior-version={prior.id}>
                    <div className={css.badges}>
                      <span className={css.pill}>{t('memory.detail.supersededBadge')}</span>
                      <span className={css.timestampText}>{formatDateTime(prior.validFrom)}</span>
                    </div>
                    <p className={css.metaRow}>{prior.statement}</p>
                    {prior.invalidAt !== undefined && (
                      <span className={css.timestampText}>
                        {t('memory.fact.invalidAt', { time: formatDateTime(prior.invalidAt) })}
                      </span>
                    )}
                  </div>
                ))}
              </div>

              {selectedFact.entities.length > 0 && (
                <div className={css.drawerSection}>
                  <span className={css.fieldLabel}>{t('memory.detail.entitiesHeading')}</span>
                  <div className={css.badges}>
                    {selectedFact.entities.map(entity => (
                      <button
                        key={entity}
                        type="button"
                        className={`${css.pill} ${css.pillAccent} ${css.pillButton}`}
                        onClick={() => { jumpToEntityInGraph(entity) }}
                      >
                        {entity}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className={css.drawerSection}>
                <span className={css.fieldLabel}>{t('memory.detail.sourceHeading')}</span>
                {sourceEpisodeForSelected !== undefined ? (
                  <div className={css.historyItem}>
                    <strong className={css.sectionHeading}>{sourceEpisodeForSelected.sourceTitle ?? selectedFact.sourceTitle ?? t('memory.untitledConversation')}</strong>
                    <p className={css.metaRow}>{sourceEpisodeForSelected.summary}</p>
                    <span className={css.timestampText}>{formatDateTime(sourceEpisodeForSelected.recordedAt)}</span>
                  </div>
                ) : (
                  <span className={css.metaRow}>{t('memory.detail.noSourceEpisode')}</span>
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {view === 'graph' && snapshot !== undefined && (
        <div className={css.graphPanel} role="tabpanel">
          <MemoryGraphView
            edges={edges}
            communities={communities}
            facts={visibleFacts}
            entitySummaries={entitySummaries}
            initialSelectedEntity={graphSelectedEntity}
            t={t}
            askResult={askResult}
            onAskMemory={handleAskMemory}
            onClearAsk={() => { setAskResult(undefined) }}
          />
        </div>
      )}

      {view === 'sources' && snapshot !== undefined && (
        <div className={css.sourcesPanel} role="tabpanel" data-memory-sources-panel="true">
          {episodes.length >= 150 && <p className={css.metaRow}>{t('memory.sources.range', { count: episodes.length })}</p>}
          {episodes.length === 0 ? (
            <div className={css.emptyCard}>
              <p className={css.empty}>{t('memory.sources.empty')}</p>
            </div>
          ) : (
            <div className={css.timeline}>
              {episodes.map((episode) => {
                const sourceKind = inferSourceKind(episode.sessionId, episode.summary)
                const distilled = factsBySourceSession.get(episode.sessionId) ?? []
                return (
                  <article key={episode.id} className={css.timelineItem} data-source-episode={episode.id}>
                    <span className={css.timelineDot} aria-hidden="true" />
                    <div className={css.cardHeader}>
                      <div className={css.badges}>
                        <span className={`${css.pill} ${css.pillAccent}`}>{t(SOURCE_CHIP_KEY[sourceKind])}</span>
                        <span className={css.pill}>{t('memory.sources.distilledCount', { count: distilled.length })}</span>
                        <span className={css.timestampText}>{formatRelativeTime(episode.recordedAt, t)}</span>
                      </div>
                      {onOpenSession !== undefined && isRealSessionId(episode.sessionId) && (
                        <button
                          type="button"
                          className={css.subtleBtn}
                          onClick={() => { void handleOpenEpisodeSession(episode.sessionId, episode.fromSeq) }}
                        >
                          {t('memory.sources.openSession')}
                        </button>
                      )}
                    </div>
                    <strong className={css.sectionHeading}>{episode.sourceTitle ?? t(sourceKind === 'session' ? 'memory.untitledConversation' : SOURCE_CHIP_KEY[sourceKind])}</strong>
                    <p className={css.statement}>{episode.summary}</p>
                    {distilled.length > 0 && (
                      <ul className={css.distilledList}>
                        {distilled.slice(0, 3).map(fact => (
                          <li key={fact.id} className={css.metaRow}>{fact.statement}</li>
                        ))}
                      </ul>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
