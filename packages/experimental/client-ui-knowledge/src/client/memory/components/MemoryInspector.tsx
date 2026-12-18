/**
 * Resizable Right Contextual Inspector for the Memory Workspace.
 * Default closed until selection; 320px default (resizable 280-400px); converts to an overlay
 * drawer under 1120px without squeezing the Knowledge Graph.
 */

import { useEffect, useState } from 'react'
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBatchAction,
  MemoryExplorerEpistemicStatus,
  MemoryExplorerFact,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerTrust,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { iconForObjectKind, iconForReferenceKind, MemoryIcon } from '../design/icons.tsx'
import {
  extractFactReference,
  formatCleanMemoryText,
  normalizeEntityKey,
  type MemorySelection,
  type MemoryWorkspaceModel,
} from '../state/model.ts'
import { formatDateTime, toLocalDateTimeInput } from '../state/local-time.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryInspector}. */
export interface MemoryInspectorProps {
  readonly t: KnowledgeTranslate
  readonly open: boolean
  readonly width: number
  readonly selection: MemorySelection
  readonly editingFactId: string | null
  readonly model: MemoryWorkspaceModel
  readonly visibleNodeCount: number
  readonly visibleEdgeCount: number
  readonly factHistory: MemoryExplorerFactHistoryResult | null
  readonly factHistoryLoading: boolean
  readonly bitemporalEnabled?: boolean | undefined
  readonly inspectAsOf?: string | undefined
  readonly onChangeInspectAsOf?: ((iso: string | undefined) => void) | undefined
  readonly onClose: () => void
  readonly onResize: (width: number) => void
  readonly onSelectFact: (factId: string) => void
  readonly onSelectNode: (nodeId: string) => void
  readonly onSelectEdge: (edgeId: string) => void
  readonly onSelectCommunity: (commId: string) => void
  readonly onExploreNodeLocal: (nodeId: string) => void
  readonly onFocusCommunity: (commId: string) => void
  readonly onStartEditFact: (factId: string | null) => void
  readonly onUpdateFact: (factId: string, statement: string, tags: readonly string[]) => Promise<boolean | void>
  readonly onPinFact: (factId: string, pinned: boolean) => void
  readonly onPauseFact: (factId: string, paused: boolean) => void
  readonly onVerifyFact: (factId: string) => void
  readonly onForgetFact: (factId: string) => void
  readonly onRestoreFact: (factId: string) => void
  readonly onBatchAction: (factIds: readonly string[], action: MemoryExplorerBatchAction) => void
  readonly onUpdateEntityProfile?: (entityName: string, summary: string, entityType: string) => Promise<boolean>
  readonly onMergeEntities?: (canonicalName: string, aliasName: string) => Promise<boolean>
  readonly onCreateEdge?: (sourceEntity: string, relation: string, targetEntity: string) => Promise<boolean>
  readonly onInvalidateEdge?: (edgeId: string) => void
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

const TRUST_KEYS: Readonly<Record<MemoryExplorerTrust, KnowledgeKey>> = {
  verified: 'memory.trust.verified',
  internal: 'memory.trust.internal',
  untrusted: 'memory.trust.untrusted',
}

const EPISTEMIC_KEYS: Readonly<Record<MemoryExplorerEpistemicStatus, KnowledgeKey>> = {
  supported: 'memory.inspector.epistemic.supported',
  disputed: 'memory.inspector.epistemic.disputed',
  superseded: 'memory.inspector.epistemic.superseded',
  invalidated: 'memory.inspector.epistemic.invalidated',
  hypothesis: 'memory.inspector.epistemic.hypothesis',
}

const ENTITY_TYPE_KEYS: Readonly<Record<string, KnowledgeKey>> = {
  person: 'memory.entityType.person',
  agent: 'memory.entityType.agent',
  project: 'memory.entityType.project',
  document: 'memory.entityType.document',
  technology: 'memory.entityType.technology',
  concept: 'memory.entityType.concept',
}

function splitCommaList(raw: string): readonly string[] {
  return raw.split(',').map(part => part.trim()).filter(part => part.length > 0)
}

/**
 * Render the contextual right Inspector panel for Facts, Entities, Edges, Communities, or Multi-Selection.
 * @param props - active selection, model, history payload, and mutation callbacks.
 * @returns inspector aside element or null when closed.
 */
export function MemoryInspector({
  t,
  open,
  width,
  selection,
  editingFactId,
  model,
  visibleNodeCount,
  visibleEdgeCount,
  factHistory,
  factHistoryLoading,
  bitemporalEnabled = true,
  inspectAsOf,
  onChangeInspectAsOf,
  onClose,
  onResize,
  onSelectFact,
  onSelectNode,
  onSelectEdge,
  onSelectCommunity,
  onExploreNodeLocal,
  onFocusCommunity,
  onStartEditFact,
  onUpdateFact,
  onPinFact,
  onPauseFact,
  onVerifyFact,
  onForgetFact,
  onRestoreFact,
  onBatchAction,
  onUpdateEntityProfile,
  onMergeEntities,
  onCreateEdge,
  onInvalidateEdge,
  onOpenSession,
}: MemoryInspectorProps): ReactElement | null {
  const selectedFact: MemoryExplorerFact | undefined = selection.kind === 'fact'
    ? (model.factById.get(selection.id) ?? model.archivedHistory.find(f => f.id === selection.id))
    : undefined
  const selectedNode = selection.kind === 'node' ? model.nodeById.get(selection.id) : undefined
  const selectedEdge = selection.kind === 'edge' ? model.edgeById.get(selection.id) : undefined
  const selectedComm = selection.kind === 'community' ? model.communityById.get(selection.id) : undefined

  const [editDraft, setEditDraft] = useState('')
  const [tagsDraft, setTagsDraft] = useState('')
  const [savingFact, setSavingFact] = useState(false)

  const [editingEntity, setEditingEntity] = useState(false)
  const [entitySummaryDraft, setEntitySummaryDraft] = useState('')
  const [entityTypeDraft, setEntityTypeDraft] = useState('concept')
  const [mergeAliasDraft, setMergeAliasDraft] = useState('')
  const [newEdgeRel, setNewEdgeRel] = useState('')
  const [newEdgeTarget, setNewEdgeTarget] = useState('')
  const [submittingEntityOp, setSubmittingEntityOp] = useState(false)

  useEffect(() => {
    if (selectedFact !== undefined) {
      setEditDraft(selectedFact.statement)
      setTagsDraft((selectedFact.tags ?? []).join(', '))
    }
  }, [selectedFact?.id, editingFactId])

  useEffect(() => {
    setEditingEntity(false)
    if (selectedNode !== undefined) {
      setMergeAliasDraft('')
      setNewEdgeRel('')
      setNewEdgeTarget('')
    }
  }, [selectedNode?.id])

  if (!open) return null

  const startResize = (e: ReactPointerEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const onMove = (ev: PointerEvent): void => {
      onResize(Math.max(280, Math.min(420, startW + (startX - ev.clientX))))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const headerTitle = selectedFact !== undefined
    ? t('memory.inspector.details')
    : selectedNode !== undefined
      ? t('memory.inspector.entityDetails')
      : selectedEdge !== undefined
        ? t('memory.inspector.edgeDetails')
        : selectedComm !== undefined
          ? t('memory.inspector.communityDetails')
          : selection.kind === 'multi-facts' || selection.kind === 'multi-nodes'
            ? t('memory.inspector.selectionDetails', { count: selection.ids.length })
            : t('memory.inspector.overviewTitle')

  const handleSaveFact = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (selectedFact === undefined || editDraft.trim().length === 0) return
    setSavingFact(true)
    try {
      const saved = await onUpdateFact(selectedFact.id, editDraft.trim(), splitCommaList(tagsDraft))
      if (saved !== false) onStartEditFact(null)
    } finally {
      setSavingFact(false)
    }
  }

  const handleSaveEntitySummary = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (selectedNode === undefined || onUpdateEntityProfile === undefined || submittingEntityOp) return
    setSubmittingEntityOp(true)
    try {
      if (await onUpdateEntityProfile(selectedNode.title, entitySummaryDraft.trim(), entityTypeDraft)) setEditingEntity(false)
    } finally {
      setSubmittingEntityOp(false)
    }
  }

  const handleMergeSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (selectedNode === undefined || onMergeEntities === undefined || submittingEntityOp || mergeAliasDraft.trim().length === 0) return
    setSubmittingEntityOp(true)
    try {
      if (await onMergeEntities(selectedNode.title, mergeAliasDraft.trim())) setMergeAliasDraft('')
    } finally {
      setSubmittingEntityOp(false)
    }
  }

  const handleAddEdgeSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (selectedNode === undefined || onCreateEdge === undefined || submittingEntityOp
      || newEdgeRel.trim().length === 0 || newEdgeTarget.trim().length === 0) return
    setSubmittingEntityOp(true)
    try {
      if (await onCreateEdge(selectedNode.title, newEdgeRel.trim(), newEdgeTarget.trim())) {
        setNewEdgeRel('')
        setNewEdgeTarget('')
      }
    } finally {
      setSubmittingEntityOp(false)
    }
  }

  return (
    <>
      <div className={css.inspectorBackdrop} aria-hidden="true" onClick={onClose} />
      <aside className={css.inspector} style={{ width }} aria-label={t('memory.aria.detail')}>
        <div
          className={css.resizeHandle}
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startResize}
        />

        <header className={css.inspectorHead}>
          <h2 className={css.inspectorHeadTitle}>{headerTitle}</h2>
          <div className={css.inspectorHeadActions}>
            <Tooltip label={t('memory.detail.close')} side="bottom">
              <button
                type="button"
                className={css.iconBtnSm}
                aria-label={t('memory.detail.close')}
                onClick={onClose}
              >
                <MemoryIcon name="x" size={15} />
              </button>
            </Tooltip>
          </div>
        </header>

        <div className={css.inspectorScroll}>
          {/* 1. FACT INSPECTOR */}
          {selectedFact !== undefined && (() => {
            const isEditing = editingFactId === selectedFact.id
            const isArchived = selectedFact.archivedAt !== undefined || selectedFact.invalidAt !== undefined
            const statusText = isArchived
              ? t('memory.inspector.status.archived')
              : selectedFact.paused === true
                ? t('memory.inspector.status.paused')
                : t('memory.inspector.status.active')
            const versions = factHistory !== null && factHistory.factId === selectedFact.id
              ? factHistory.versions
              : inspectAsOf === undefined ? [selectedFact] : []
            const lifecycleEvents = factHistory !== null && factHistory.factId === selectedFact.id
              ? factHistory.lifecycleEvents
              : model.lifecycleEvents.filter(ev => ev.factId === selectedFact.id)
            const sourceEpisode = model.episodes.find(ep => ep.sessionId === selectedFact.sourceSessionId)
            const ref = extractFactReference(selectedFact)
            const realSession = ref.clickableSession
            const sourceChipLabel = ref.label
              ?? (realSession ? t('memory.untitledConversation') : t(
                ref.kind === 'page'
                  ? 'memory.sourceChip.page'
                  : ref.kind === 'comms'
                    ? 'memory.sourceChip.comms'
                    : ref.kind === 'project'
                      ? 'memory.sourceChip.project'
                      : ref.kind === 'task'
                        ? 'memory.sourceChip.task'
                        : ref.kind === 'goal'
                          ? 'memory.sourceChip.goal'
                          : 'memory.sourceChip.manual',
              ))

            return (
              <>
                <div className={css.inspIdentity}>
                  <span className={css.inspIconBox}>
                    <MemoryIcon name={iconForObjectKind(selectedFact.kind)} size={16} />
                  </span>
                  <div className={css.inspTitles}>
                    <h3 className={css.inspObjectTitle}>{t(KIND_KEYS[selectedFact.kind])}</h3>
                    <span className={css.inspSub}>
                      {t(LAYER_KEYS[selectedFact.scopeLayer])} · {t(TRUST_KEYS[selectedFact.trust])}
                    </span>
                  </div>
                </div>

                {isEditing ? (
                  <form className={css.inlineForm} onSubmit={(e) => { void handleSaveFact(e) }}>
                    <textarea
                      rows={4}
                      className={css.inspEditInput}
                      value={editDraft}
                      aria-label={t('memory.create.statement')}
                      onChange={(e) => { setEditDraft(e.target.value) }}
                    />
                    <input
                      type="text"
                      className={css.inspEditInput}
                      value={tagsDraft}
                      placeholder={t('memory.create.tagsPlaceholder')}
                      aria-label={t('memory.create.tags')}
                      onChange={(e) => { setTagsDraft(e.target.value) }}
                    />
                    <div className={css.actionRow}>
                      <button type="submit" disabled={savingFact} className={`${css.actionBtn} ${css.actionBtnAccent}`}>
                        {t('memory.fact.save')}
                      </button>
                      <button type="button" className={css.actionBtn} onClick={() => { onStartEditFact(null) }}>
                        {t('memory.fact.cancel')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <p className={css.inspBody}>{selectedFact.statement}</p>
                    <div className={css.actionRow}>
                      <button type="button" className={css.actionBtn} onClick={() => { onStartEditFact(selectedFact.id) }}>
                        <MemoryIcon name="pencil" size={13} />
                        <span>{t('memory.fact.edit')}</span>
                      </button>
                      <button type="button" className={css.actionBtn} onClick={() => { onPinFact(selectedFact.id, !selectedFact.pinned) }}>
                        <MemoryIcon name="pin" size={13} />
                        <span>{selectedFact.pinned ? t('memory.fact.unpin') : t('memory.fact.pin')}</span>
                      </button>
                      <button
                        type="button"
                        className={css.actionBtn}
                        onClick={() => { onPauseFact(selectedFact.id, selectedFact.paused !== true) }}
                      >
                        <MemoryIcon name={selectedFact.paused === true ? 'play' : 'pause'} size={13} />
                        <span>{selectedFact.paused === true ? t('memory.fact.resume') : t('memory.fact.pause')}</span>
                      </button>
                      {selectedFact.trust !== 'verified' && !isArchived && (
                        <button type="button" className={css.actionBtn} onClick={() => { onVerifyFact(selectedFact.id) }}>
                          <MemoryIcon name="shield-check" size={13} />
                          <span>{t('memory.inspector.verify')}</span>
                        </button>
                      )}
                      {isArchived ? (
                        <button type="button" className={css.actionBtn} onClick={() => { onRestoreFact(selectedFact.id) }}>
                          <MemoryIcon name="rotate-ccw" size={13} />
                          <span>{t('memory.fact.restore')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={`${css.actionBtn} ${css.actionBtnDanger}`}
                          onClick={() => { onForgetFact(selectedFact.id) }}
                        >
                          <MemoryIcon name="trash-2" size={13} />
                          <span>{t('memory.fact.delete')}</span>
                        </button>
                      )}
                    </div>
                  </>
                )}

                <section className={css.inspSection}>
                  <dl className={css.propList}>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.inspector.prop.status')}</dt>
                      <dd className={css.propVal}>{statusText}</dd>
                    </div>
                    {selectedFact.epistemicStatus !== undefined && (
                      <div className={css.propRow}>
                        <dt className={css.propKey}>{t('memory.inspector.epistemicStatus')}</dt>
                        <dd className={css.propVal}>{t(EPISTEMIC_KEYS[selectedFact.epistemicStatus])}</dd>
                      </div>
                    )}
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.inspector.prop.validFrom')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>{formatDateTime(selectedFact.validFrom)}</dd>
                    </div>
                    {(selectedFact.validTo ?? selectedFact.invalidAt) !== undefined && (
                      <div className={css.propRow}>
                        <dt className={css.propKey}>{t('memory.inspector.prop.invalidAt')}</dt>
                        <dd className={`${css.propVal} ${css.propMono}`}>
                          {formatDateTime(selectedFact.validTo ?? selectedFact.invalidAt ?? '')}
                        </dd>
                      </div>
                    )}
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.inspector.prop.recalls')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>{selectedFact.accessCount}</dd>
                    </div>
                  </dl>
                  {bitemporalEnabled && (
                    <div className={css.bitemporalBox} data-bitemporal-panel="">
                      <span className={css.inspSectionTitle}>{t('memory.inspector.bitemporalHeading')}</span>
                      <div className={css.bitemporalRow}>
                        <span className={css.bitemporalAxis}>{t('memory.inspector.realityWindow')}</span>
                        <span className={css.bitemporalRange}>
                          {formatDateTime(selectedFact.validFrom)} → {selectedFact.validTo !== undefined
                            ? formatDateTime(selectedFact.validTo)
                            : selectedFact.invalidAt !== undefined
                              ? formatDateTime(selectedFact.invalidAt)
                              : t('memory.graph.present')}
                        </span>
                      </div>
                      <div className={css.bitemporalRow}>
                        <span className={css.bitemporalAxis}>{t('memory.inspector.recordedWindow')}</span>
                        <span className={css.bitemporalRange}>
                          {formatDateTime(selectedFact.recordedFrom ?? selectedFact.validFrom)} → {selectedFact.recordedTo !== undefined
                            ? formatDateTime(selectedFact.recordedTo)
                            : t('memory.graph.present')}
                        </span>
                      </div>
                    </div>
                  )}
                  {selectedFact.tags !== undefined && selectedFact.tags.length > 0 && (
                    <div className={css.chipRow}>
                      {selectedFact.tags.map(tag => (
                        <span key={tag} className={css.tagPill}>{tag}</span>
                      ))}
                    </div>
                  )}
                </section>

                {selectedFact.entities.length > 0 && (
                  <section className={css.inspSection}>
                    <div className={css.inspSectionHead}>
                      <h3 className={css.inspSectionTitle}>{t('memory.detail.entitiesHeading')}</h3>
                      <span className={css.inspSectionCount}>{selectedFact.entities.length}</span>
                    </div>
                    <div className={css.connList}>
                      {selectedFact.entities.map((entity) => {
                        const key = normalizeEntityKey(entity)
                        const nodeId = `ent:${key}`
                        const linkedNode = model.nodeByKey.get(key)
                        return (
                          <button
                            key={entity}
                            type="button"
                            className={css.connRow}
                            onClick={() => { onExploreNodeLocal(nodeId) }}
                          >
                            <span className={css.connName}>
                              <MemoryIcon name={linkedNode?.icon ?? iconForObjectKind('concept')} size={14} />
                              <span className={css.connNameText}>{entity}</span>
                            </span>
                            <span className={css.connRel}>{t('memory.graph.scopeLocal')}</span>
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )}

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.detail.sourceHeading')}</h3>
                  </div>
                  <div className={css.chipRow}>
                    <span className={css.refChip}>
                      <MemoryIcon name={iconForReferenceKind(ref.kind)} size={12} className={css.refChipIcon} />
                      <span className={css.refChipText}>{sourceChipLabel}</span>
                    </span>
                  </div>
                  {sourceEpisode !== undefined ? (
                    <p className={css.inspBody}>{sourceEpisode.summary}</p>
                  ) : (
                    <p className={css.inspSub}>{t('memory.detail.noSourceEpisode')}</p>
                  )}
                  {realSession && onOpenSession !== undefined && (
                    <button
                      type="button"
                      className={css.actionBtn}
                      onClick={() => { onOpenSession(selectedFact.sourceSessionId, selectedFact.sourceSeq) }}
                    >
                      {t('memory.sources.openSession')}
                    </button>
                  )}
                </section>

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.detail.historyHeading')}</h3>
                    <span className={css.inspSectionCount}>{versions.length}</span>
                  </div>
                  {bitemporalEnabled && onChangeInspectAsOf !== undefined && (
                    <div className={css.formField}>
                      <div className={css.inspSectionHead}>
                        <label className={css.filterLabel} htmlFor="mem-insp-asof">
                          {t('memory.inspector.asOfLabel')}
                        </label>
                        {inspectAsOf !== undefined && (
                          <button
                            type="button"
                            className={css.popoverLinkBtn}
                            onClick={() => { onChangeInspectAsOf(undefined) }}
                          >
                            {t('memory.inspector.asOfReset')}
                          </button>
                        )}
                      </div>
                      <input
                        id="mem-insp-asof"
                        type="datetime-local"
                        className={css.inspEditInput}
                        aria-label={t('memory.inspector.asOfLabel')}
                        value={toLocalDateTimeInput(inspectAsOf)}
                        onChange={(e) => {
                          const raw = e.target.value
                          if (raw.length === 0) {
                            onChangeInspectAsOf(undefined)
                            return
                          }
                          const parsed = new Date(raw)
                          if (!Number.isNaN(parsed.getTime())) onChangeInspectAsOf(parsed.toISOString())
                        }}
                      />
                    </div>
                  )}
                  {factHistoryLoading ? (
                    <p className={css.inspSub}>{t('memory.inspector.historyLoading')}</p>
                  ) : inspectAsOf !== undefined && versions.length === 0 ? (
                    <p className={css.inspSub}>
                      {t(factHistory === null ? 'memory.loadError' : 'memory.inspector.asOfEmpty')}
                    </p>
                  ) : inspectAsOf === undefined && versions.length <= 1 ? (
                    <p className={css.inspSub}>{t('memory.detail.noPriorVersions')}</p>
                  ) : (
                    <div className={css.historyList}>
                      {versions.map((ver) => {
                        const current = ver.invalidAt === undefined && ver.archivedAt === undefined
                          && ver.validTo === undefined && ver.recordedTo === undefined
                        return (
                          <div key={`${ver.id}:${ver.revision ?? 0}`} className={css.historyItem} data-current={current || undefined}>
                            <span className={css.inspSub}>
                              {ver.revision !== undefined ? `${t('memory.inspector.versionRevision', { rev: ver.revision })} · ` : ''}
                              {ver.epistemicStatus !== undefined
                                ? t(EPISTEMIC_KEYS[ver.epistemicStatus])
                                : (current ? t('memory.detail.currentBadge') : t('memory.detail.supersededBadge'))}
                              {' · '}
                              {formatDateTime(ver.validFrom)}
                            </span>
                            {bitemporalEnabled && ver.recordedFrom !== undefined && (
                              <span className={css.inspSub}>
                                {t('memory.inspector.recordedWindow')}: {formatDateTime(ver.recordedFrom)} → {ver.recordedTo !== undefined ? formatDateTime(ver.recordedTo) : t('memory.graph.present')}
                              </span>
                            )}
                            <p className={css.inspBody}>{formatCleanMemoryText(ver.statement)}</p>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {factHistory?.sourceObservations !== undefined && factHistory.sourceObservations.length > 0 && (
                    <div className={css.historyList}>
                      <h4 className={css.inspSectionTitle}>{t('memory.inspector.sourceObservations')}</h4>
                      {factHistory.sourceObservations.slice(0, 6).map(obs => (
                        <div key={obs.observationId} className={css.citationCard}>
                          <span className={css.inspSub}>
                            {obs.speakerRole} · {formatDateTime(obs.eventTime ?? obs.receivedAt)}
                          </span>
                          <p className={css.citationExcerpt}>{formatCleanMemoryText(obs.content)}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {lifecycleEvents.length > 0 && (
                    <div className={css.historyList}>
                      <h4 className={css.inspSectionTitle}>{t('memory.inspector.lifecycleHeading')}</h4>
                      {lifecycleEvents.slice(0, 8).map(ev => (
                        <div key={ev.id} className={css.historyItem}>
                          <span className={css.inspSub}>
                            {ev.operation} · {ev.clientId} · {formatDateTime(ev.recordedAt)}
                          </span>
                          {ev.reason !== undefined && <span className={css.inspSub}>{formatCleanMemoryText(ev.reason)}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )
          })()}

          {/* 2. ENTITY INSPECTOR */}
          {selectedNode !== undefined && (() => {
            const typeKey = ENTITY_TYPE_KEYS[selectedNode.objectType.toLowerCase()] ?? 'memory.entityType.concept'
            const links = model.adjacency.get(selectedNode.id) ?? []
            const linkedFacts = selectedNode.factIds
              .map(id => model.factById.get(id))
              .filter((f): f is MemoryExplorerFact => f !== undefined)
            const comm = model.communityById.get(selectedNode.communityId)

            return (
              <>
                <div className={css.inspIdentity}>
                  <span className={css.inspIconBox}>
                    <MemoryIcon name={selectedNode.icon} size={16} />
                  </span>
                  <div className={css.inspTitles}>
                    <h3 className={css.inspObjectTitle}>{selectedNode.title}</h3>
                    <span className={css.inspSub}>
                      {t(typeKey)} · {t('memory.graph.inspectorMentions', { count: selectedNode.mentionCount })}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  className={css.inspPrimaryAction}
                  onClick={() => { onExploreNodeLocal(selectedNode.id) }}
                >
                  <MemoryIcon name="crosshair" size={14} />
                  <span>{t('memory.inspector.openGraph')}</span>
                </button>

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.graph.inspectorSummary')}</h3>
                    {!editingEntity && onUpdateEntityProfile !== undefined && (
                      <button type="button" className={css.popoverLinkBtn} disabled={submittingEntityOp} onClick={() => {
                        setEntitySummaryDraft(selectedNode.summary)
                        setEntityTypeDraft(selectedNode.objectType)
                        setEditingEntity(true)
                      }}>
                        {t('memory.fact.edit')}
                      </button>
                    )}
                  </div>
                  {editingEntity ? (
                    <form className={css.inlineForm} onSubmit={(e) => { void handleSaveEntitySummary(e) }}>
                      <select
                        className={css.nativeSelect}
                        aria-label={t('memory.inspector.prop.type')}
                        value={entityTypeDraft}
                        disabled={submittingEntityOp}
                        onChange={(e) => { setEntityTypeDraft(e.target.value) }}
                      >
                        {Object.entries(ENTITY_TYPE_KEYS).map(([val, key]) => (
                          <option key={val} value={val}>{t(key)}</option>
                        ))}
                      </select>
                      <textarea
                        rows={3}
                        className={css.inspEditInput}
                        value={entitySummaryDraft}
                        maxLength={2000}
                        disabled={submittingEntityOp}
                        placeholder={t('memory.inspector.entitySummaryPlaceholder')}
                        onChange={(e) => { setEntitySummaryDraft(e.target.value) }}
                      />
                      <div className={css.actionRow}>
                        <button type="submit" disabled={submittingEntityOp} className={`${css.actionBtn} ${css.actionBtnAccent}`}>
                          {t('memory.inspector.entitySaveSummary')}
                        </button>
                        <button type="button" className={css.actionBtn} onClick={() => { setEditingEntity(false) }}>
                          {t('memory.fact.cancel')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className={css.inspBody}>
                      {selectedNode.summary.length > 0 ? selectedNode.summary : t('memory.graph.tsNone')}
                    </p>
                  )}
                  {comm !== undefined && (
                    <dl className={css.propList}>
                      <div className={css.propRow}>
                        <dt className={css.propKey}>{t('memory.graph.inspectorCommunity')}</dt>
                        <dd className={css.propVal}>{comm.label}</dd>
                      </div>
                    </dl>
                  )}
                </section>

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.inspector.entityAliases')}</h3>
                    <span className={css.inspSectionCount}>{selectedNode.aliases.length}</span>
                  </div>
                  {selectedNode.aliases.length > 0 && (
                    <div className={css.chipRow}>
                      {selectedNode.aliases.map(alias => (
                        <span key={alias} className={css.tagPill}>{alias}</span>
                      ))}
                    </div>
                  )}
                  {onMergeEntities !== undefined && (
                    <form className={css.inlineFormRow} onSubmit={(e) => { void handleMergeSubmit(e) }}>
                      <input
                        type="text"
                        className={css.inspEditInput}
                        value={mergeAliasDraft}
                        maxLength={160}
                        disabled={submittingEntityOp}
                        placeholder={t('memory.inspector.entityMergePlaceholder')}
                        aria-label={t('memory.inspector.entityMergeHeading')}
                        onChange={(e) => { setMergeAliasDraft(e.target.value) }}
                      />
                      <button
                        type="submit"
                        disabled={submittingEntityOp || mergeAliasDraft.trim().length === 0}
                        className={css.actionBtn}
                      >
                        {t('memory.inspector.entityMergeBtn')}
                      </button>
                    </form>
                  )}
                </section>

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.inspector.prop.edges')}</h3>
                    <span className={css.inspSectionCount}>{links.length}</span>
                  </div>
                  <div className={css.connList}>
                    {links.slice(0, 20).map((link) => {
                      const neighbor = model.nodeById.get(link.neighborId)
                      return (
                        <button
                          key={`${link.edgeId}:${link.neighborId}`}
                          type="button"
                          className={css.connRow}
                          onClick={() => { onSelectEdge(link.edgeId) }}
                        >
                          <span className={css.connName}>
                            <MemoryIcon name={neighbor?.icon ?? 'book-open'} size={14} />
                            <span className={css.connNameText}>{neighbor?.title ?? link.neighborId}</span>
                          </span>
                          <span className={css.connRel}>{link.predicate}</span>
                        </button>
                      )
                    })}
                  </div>
                  {onCreateEdge !== undefined && (
                    <form className={css.inlineForm} onSubmit={(e) => { void handleAddEdgeSubmit(e) }}>
                      <div className={css.inlineFormRow}>
                        <input
                          type="text"
                          className={css.inspEditInput}
                          value={newEdgeRel}
                          maxLength={128}
                          disabled={submittingEntityOp}
                          placeholder={t('memory.inspector.addEdgeRelation')}
                          aria-label={t('memory.inspector.addEdgeRelation')}
                          onChange={(e) => { setNewEdgeRel(e.target.value) }}
                        />
                        <input
                          type="text"
                          className={css.inspEditInput}
                          value={newEdgeTarget}
                          maxLength={160}
                          disabled={submittingEntityOp}
                          placeholder={t('memory.inspector.addEdgeTarget')}
                          aria-label={t('memory.inspector.addEdgeTarget')}
                          onChange={(e) => { setNewEdgeTarget(e.target.value) }}
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={submittingEntityOp || newEdgeRel.trim().length === 0 || newEdgeTarget.trim().length === 0}
                        className={css.actionBtn}
                      >
                        {t('memory.inspector.addEdgeSubmit')}
                      </button>
                    </form>
                  )}
                </section>

                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>
                      {t('memory.graph.inspectorFacts', { count: linkedFacts.length })}
                    </h3>
                  </div>
                  <div className={css.connList}>
                    {linkedFacts.slice(0, 12).map(fact => (
                      <button
                        key={fact.id}
                        type="button"
                        className={css.connRow}
                        onClick={() => { onSelectFact(fact.id) }}
                      >
                        <span className={css.connName}>
                          <MemoryIcon name={iconForObjectKind(fact.kind)} size={14} />
                          <span className={css.connNameText}>{fact.statement}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )
          })()}

          {/* 3. EDGE INSPECTOR */}
          {selectedEdge !== undefined && (() => {
            const srcNode = model.nodeById.get(selectedEdge.source)
            const dstNode = model.nodeById.get(selectedEdge.target)
            const supportingFacts = selectedEdge.evidenceEdges
              .map(ev => (ev.factId === undefined ? undefined : model.factById.get(ev.factId)))
              .filter((f): f is MemoryExplorerFact => f !== undefined)

            return (
              <>
                <div className={css.tripleBox}>
                  <button
                    type="button"
                    className={css.tripleNodeBtn}
                    onClick={() => { onSelectNode(selectedEdge.source) }}
                  >
                    <MemoryIcon name={srcNode?.icon ?? 'book-open'} size={14} />
                    <span>{srcNode?.title ?? selectedEdge.source}</span>
                  </button>
                  <span className={css.triplePredicate}>
                    → {selectedEdge.predicate}
                    {selectedEdge.evidenceCount > 1 ? ` (${t('memory.graph.evidenceCount', { count: selectedEdge.evidenceCount })})` : ''}
                  </span>
                  <button
                    type="button"
                    className={css.tripleNodeBtn}
                    onClick={() => { onSelectNode(selectedEdge.target) }}
                  >
                    <MemoryIcon name={dstNode?.icon ?? 'book-open'} size={14} />
                    <span>{dstNode?.title ?? selectedEdge.target}</span>
                  </button>
                </div>

                {/* Incidence IDs identify projections. Their supporting facts own the lifecycle. */}
                {selectedEdge.active && onInvalidateEdge !== undefined && !selectedEdge.id.startsWith('inc_') && (
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnDanger}`}
                    onClick={() => { onInvalidateEdge(selectedEdge.id) }}
                  >
                    <MemoryIcon name="archive" size={14} />
                    <span>{t('memory.inspector.invalidateEdge')}</span>
                  </button>
                )}

                <section className={css.inspSection}>
                  <dl className={css.propList}>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.inspector.prop.status')}</dt>
                      <dd className={css.propVal}>
                        {selectedEdge.active ? t('memory.graph.activeBadge') : t('memory.graph.supersededBadge')}
                      </dd>
                    </div>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.graph.tsValidFrom')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>{formatDateTime(selectedEdge.validFrom)}</dd>
                    </div>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.graph.tsValidTo')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>
                        {selectedEdge.validTo === undefined ? t('memory.graph.present') : formatDateTime(selectedEdge.validTo)}
                      </dd>
                    </div>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.graph.tsRecordedAt')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>{formatDateTime(selectedEdge.recordedAt)}</dd>
                    </div>
                    <div className={css.propRow}>
                      <dt className={css.propKey}>{t('memory.graph.tsInvalidatedAt')}</dt>
                      <dd className={`${css.propVal} ${css.propMono}`}>
                        {selectedEdge.invalidatedAt === undefined ? t('memory.graph.tsNone') : formatDateTime(selectedEdge.invalidatedAt)}
                      </dd>
                    </div>
                  </dl>
                </section>

                {supportingFacts.length > 0 && (
                  <section className={css.inspSection}>
                    <div className={css.inspSectionHead}>
                      <h3 className={css.inspSectionTitle}>
                        {t('memory.graph.inspectorFacts', { count: supportingFacts.length })}
                      </h3>
                    </div>
                    <div className={css.connList}>
                      {supportingFacts.map(fact => (
                        <button
                          key={fact.id}
                          type="button"
                          className={css.connRow}
                          onClick={() => { onSelectFact(fact.id) }}
                        >
                          <span className={css.connName}>
                            <MemoryIcon name={iconForObjectKind(fact.kind)} size={14} />
                            <span className={css.connNameText}>{fact.statement}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </>
            )
          })()}

          {/* 4. COMMUNITY INSPECTOR */}
          {selectedComm !== undefined && (
            <>
              <div className={css.inspIdentity}>
                <span className={css.inspIconBox}><MemoryIcon name="folder" size={16} /></span>
                <div className={css.inspTitles}>
                  <h3 className={css.inspObjectTitle}>{selectedComm.label}</h3>
                  <span className={css.inspSub}>
                    {t('memory.graph.nodeCount', { nodes: selectedComm.nodeIds.length, edges: selectedComm.activeEdgeCount })}
                  </span>
                </div>
              </div>
              <p className={css.inspBody}>{selectedComm.summary}</p>
              <button
                type="button"
                className={css.inspPrimaryAction}
                onClick={() => { onFocusCommunity(selectedComm.id) }}
              >
                <MemoryIcon name="crosshair" size={14} />
                <span>{t('memory.inspector.focusCommunity')}</span>
              </button>
              <section className={css.inspSection}>
                <div className={css.inspSectionHead}>
                  <h3 className={css.inspSectionTitle}>
                    {t('memory.inspector.membersHeading', { count: selectedComm.nodeIds.length })}
                  </h3>
                </div>
                <div className={css.connList}>
                  {selectedComm.nodeIds.map((nid) => {
                    const node = model.nodeById.get(nid)
                    if (node === undefined) return null
                    return (
                      <button
                        key={nid}
                        type="button"
                        className={css.connRow}
                        onClick={() => { onSelectNode(nid) }}
                      >
                        <span className={css.connName}>
                          <MemoryIcon name={node.icon} size={14} />
                          <span className={css.connNameText}>{node.title}</span>
                        </span>
                        <span className={css.connRel}>{node.degree}</span>
                      </button>
                    )
                  })}
                </div>
              </section>
            </>
          )}

          {/* 5. MULTI-SELECTION INSPECTOR */}
          {selection.kind === 'multi-facts' && (
            <>
              <p className={css.inspBody}>{t('memory.batch.selected', { count: selection.ids.length })}</p>
              <div className={css.actionRow}>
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
              </div>
            </>
          )}

          {selection.kind === 'multi-nodes' && (
            <div className={css.connList}>
              {selection.ids.map((nid) => {
                const node = model.nodeById.get(nid)
                if (node === undefined) return null
                return (
                  <button
                    key={nid}
                    type="button"
                    className={css.connRow}
                    onClick={() => { onSelectNode(nid) }}
                  >
                    <span className={css.connName}>
                      <MemoryIcon name={node.icon} size={14} />
                      <span className={css.connNameText}>{node.title}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {/* 6. OVERVIEW (NO SELECTION) */}
          {selection.kind === 'none' && (
            <>
              <p className={css.inspSub}>{t('memory.inspector.overviewBody')}</p>
              <section className={css.inspSection}>
                <dl className={css.propList}>
                  <div className={css.propRow}>
                    <dt className={css.propKey}>{t('memory.inspector.prop.nodes')}</dt>
                    <dd className={`${css.propVal} ${css.propMono}`}>{visibleNodeCount.toLocaleString()}</dd>
                  </div>
                  <div className={css.propRow}>
                    <dt className={css.propKey}>{t('memory.inspector.prop.edges')}</dt>
                    <dd className={`${css.propVal} ${css.propMono}`}>{visibleEdgeCount.toLocaleString()}</dd>
                  </div>
                </dl>
              </section>
              {model.communities.length > 0 && (
                <section className={css.inspSection}>
                  <div className={css.inspSectionHead}>
                    <h3 className={css.inspSectionTitle}>{t('memory.nav.clusters')}</h3>
                    <span className={css.inspSectionCount}>{model.communities.length}</span>
                  </div>
                  <div className={css.connList}>
                    {model.communities.map(comm => (
                      <button
                        key={comm.id}
                        type="button"
                        className={css.connRow}
                        onClick={() => { onSelectCommunity(comm.id) }}
                      >
                        <span className={css.connName}>
                          <MemoryIcon name="folder" size={14} />
                          <span className={css.connNameText}>{comm.label}</span>
                        </span>
                        <span className={css.connRel}>{comm.factCount}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  )
}
