/**
 * Unified ⌘K Command Palette & Conversational "Ask Memory" Modal.
 * Combines instant fuzzy jumping (Memories, Entities, Clusters) with live RRF+MMR+PPR retrieval
 * and one-click illumination of activation paths onto the Knowledge Graph.
 */

import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactElement } from 'react'
import { Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerTraceResult } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { iconForObjectKind, MemoryIcon } from '../design/icons.tsx'
import type { MemoryWorkspaceModel } from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryCommandPalette}. */
export interface MemoryCommandPaletteProps {
  readonly t: KnowledgeTranslate
  readonly open: boolean
  readonly initialTab?: 'jump' | 'ask' | undefined
  readonly model: MemoryWorkspaceModel
  readonly askResult: MemoryExplorerTraceResult | null
  readonly asking: boolean
  readonly onClose: () => void
  readonly onJumpFact: (factId: string) => void
  readonly onJumpNode: (nodeId: string) => void
  readonly onJumpCommunity: (commId: string) => void
  readonly onAskMemory: (query: string) => Promise<void>
  readonly onClearAsk: () => void
  readonly onIlluminateInGraph: () => void
}

interface PaletteHit {
  readonly kind: 'fact' | 'node' | 'community'
  readonly id: string
  readonly title: string
  readonly icon: ReturnType<typeof iconForObjectKind> | 'folder'
}

/**
 * Render the ⌘K search palette with Quick Jump and Ask Memory (RRF+MMR+PPR) tabs.
 * @param props - palette visibility, workspace model, Ask Memory state, and jump handlers.
 * @returns portaled palette modal.
 */
export function MemoryCommandPalette({
  t,
  open,
  initialTab = 'jump',
  model,
  askResult,
  asking,
  onClose,
  onJumpFact,
  onJumpNode,
  onJumpCommunity,
  onAskMemory,
  onClearAsk,
  onIlluminateInGraph,
}: MemoryCommandPaletteProps): ReactElement {
  const [tab, setTab] = useState<'jump' | 'ask'>(initialTab)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setActiveIdx(0)
    }
  }, [open, initialTab])

  const hits = useMemo((): readonly PaletteHit[] => {
    const q = query.trim().toLowerCase()
    const out: PaletteHit[] = []
    for (const fact of model.facts) {
      if (q.length === 0 || fact.statement.toLowerCase().includes(q) || fact.entities.some(e => e.toLowerCase().includes(q))) {
        out.push({ kind: 'fact', id: fact.id, title: fact.statement, icon: iconForObjectKind(fact.kind) })
        if (out.length >= 8) break
      }
    }
    let nodeHits = 0
    for (const node of model.nodes) {
      if (q.length === 0 || node.title.toLowerCase().includes(q) || node.summary.toLowerCase().includes(q)) {
        out.push({ kind: 'node', id: node.id, title: node.title, icon: node.icon })
        if (++nodeHits >= 6) break
      }
    }
    let commHits = 0
    for (const comm of model.communities) {
      if (q.length === 0 || comm.label.toLowerCase().includes(q)) {
        out.push({ kind: 'community', id: comm.id, title: comm.label, icon: 'folder' })
        if (++commHits >= 4) break
      }
    }
    return out
  }, [model.facts, model.nodes, model.communities, query])

  const activateHit = (hit: PaletteHit): void => {
    if (hit.kind === 'fact') onJumpFact(hit.id)
    else if (hit.kind === 'node') onJumpNode(hit.id)
    else onJumpCommunity(hit.id)
    onClose()
  }

  const handleJumpKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (tab !== 'jump') return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx(i => (hits.length === 0 ? 0 : (i + 1) % hits.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx(i => (hits.length === 0 ? 0 : (i - 1 + hits.length) % hits.length))
    } else if (e.key === 'Enter' && hits[activeIdx] !== undefined) {
      e.preventDefault()
      activateHit(hits[activeIdx])
    }
  }

  const handleAskSubmit = (e: FormEvent): void => {
    e.preventDefault()
    if (query.trim().length === 0 || asking) return
    void onAskMemory(query.trim())
  }

  const factHits = hits.filter(h => h.kind === 'fact')
  const nodeHits = hits.filter(h => h.kind === 'node')
  const commHits = hits.filter(h => h.kind === 'community')

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('memory.palette.title')}
      headless
      placement="palette"
      style={{ maxWidth: 580, width: '100%' }}
    >
      <div className={css.paletteContainer}>
        <div className={css.paletteTabs} role="tablist" aria-label={t('memory.palette.title')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'jump'}
            data-active={tab === 'jump' || undefined}
            className={css.paletteTab}
            onClick={() => { setTab('jump') }}
          >
            {t('memory.palette.tabJump')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'ask'}
            data-active={tab === 'ask' || undefined}
            className={css.paletteTab}
            onClick={() => { setTab('ask') }}
          >
            {t('memory.palette.tabAsk')}
          </button>
        </div>

        <form className={css.paletteInputRow} onSubmit={handleAskSubmit}>
          <MemoryIcon name={tab === 'ask' ? 'sparkles' : 'search'} size={15} />
          <input
            type="text"
            data-modal-autofocus=""
            className={css.paletteInput}
            value={query}
            placeholder={tab === 'ask' ? t('memory.ask.placeholder') : t('memory.palette.placeholder')}
            aria-label={tab === 'ask' ? t('memory.ask.title') : t('memory.palette.title')}
            onKeyDown={handleJumpKey}
            onChange={(e) => { setQuery(e.target.value); setActiveIdx(0) }}
          />
          {tab === 'ask' && (
            <button
              type="submit"
              disabled={asking || query.trim().length === 0}
              className={`${css.actionBtn} ${css.actionBtnAccent}`}
            >
              {asking ? t('memory.ask.asking') : t('memory.ask.submit')}
            </button>
          )}
        </form>

        {tab === 'jump' ? (
          <div className={css.paletteList}>
            {hits.length === 0 ? (
              <div className={css.emptyCenter}>
                <p className={css.emptyBody}>{t('memory.palette.noMatches')}</p>
              </div>
            ) : (
              <>
                {factHits.length > 0 && (
                  <>
                    <div className={css.paletteSection}>{t('memory.palette.sectionMemories')}</div>
                    {factHits.map((hit) => {
                      const idx = hits.indexOf(hit)
                      return (
                        <button
                          key={`fact:${hit.id}`}
                          type="button"
                          className={css.paletteRow}
                          data-active={idx === activeIdx || undefined}
                          onMouseEnter={() => { setActiveIdx(idx) }}
                          onClick={() => { activateHit(hit) }}
                        >
                          <MemoryIcon name={hit.icon} size={14} />
                          <span className={css.connNameText}>{hit.title}</span>
                        </button>
                      )
                    })}
                  </>
                )}
                {nodeHits.length > 0 && (
                  <>
                    <div className={css.paletteSection}>{t('memory.palette.sectionEntities')}</div>
                    {nodeHits.map((hit) => {
                      const idx = hits.indexOf(hit)
                      return (
                        <button
                          key={`node:${hit.id}`}
                          type="button"
                          className={css.paletteRow}
                          data-active={idx === activeIdx || undefined}
                          onMouseEnter={() => { setActiveIdx(idx) }}
                          onClick={() => { activateHit(hit) }}
                        >
                          <MemoryIcon name={hit.icon} size={14} />
                          <span className={css.connNameText}>{hit.title}</span>
                        </button>
                      )
                    })}
                  </>
                )}
                {commHits.length > 0 && (
                  <>
                    <div className={css.paletteSection}>{t('memory.palette.sectionClusters')}</div>
                    {commHits.map((hit) => {
                      const idx = hits.indexOf(hit)
                      return (
                        <button
                          key={`comm:${hit.id}`}
                          type="button"
                          className={css.paletteRow}
                          data-active={idx === activeIdx || undefined}
                          onMouseEnter={() => { setActiveIdx(idx) }}
                          onClick={() => { activateHit(hit) }}
                        >
                          <MemoryIcon name="folder" size={14} />
                          <span className={css.connNameText}>{hit.title}</span>
                        </button>
                      )
                    })}
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <div className={css.paletteList}>
            {askResult === null ? (
              <div className={css.emptyCenter}>
                <p className={css.emptyBody}>{t('memory.ask.placeholder')}</p>
              </div>
            ) : (
              <div className={css.askResultBox}>
                <div className={css.inspSectionHead}>
                  <h3 className={css.inspSectionTitle}>{t('memory.ask.answerHeading')}</h3>
                  <div className={css.actionRow}>
                    <button
                      type="button"
                      className={css.actionBtn}
                      onClick={() => { onIlluminateInGraph(); onClose() }}
                    >
                      <MemoryIcon name="network" size={13} />
                      <span>{t('memory.palette.illuminateGraph')}</span>
                    </button>
                    <button type="button" className={css.popoverLinkBtn} onClick={onClearAsk}>
                      {t('memory.ask.clear')}
                    </button>
                  </div>
                </div>
                <div className={css.askAnswerCard}>
                  {askResult.answer !== undefined && askResult.answer.length > 0
                    ? askResult.answer
                    : t('memory.ask.emptyResult')}
                </div>
                <span className={css.inspSub}>
                  {t('memory.palette.tokensUsed', {
                    used: askResult.tokenBudgetUsed,
                    max: askResult.tokenBudgetMax,
                    ms: Math.round(askResult.durationMs),
                  })}
                </span>
                {askResult.pprPaths.length > 0 && (
                  <div className={css.filterSection}>
                    <span className={css.filterLabel}>{t('memory.palette.pprPaths')}</span>
                    <div className={css.chipRow}>
                      {askResult.pprPaths.slice(0, 5).map((path, idx) => (
                        <span key={idx} className={css.tagPill}>{path.entities.join(' → ')}</span>
                      ))}
                    </div>
                  </div>
                )}
                {askResult.scoreBreakdown.length > 0 && (
                  <div className={css.filterSection}>
                    <span className={css.filterLabel}>
                      {t('memory.ask.matchedFacts', { count: askResult.scoreBreakdown.length })}
                    </span>
                    {askResult.scoreBreakdown.slice(0, 6).map(item => (
                      <button
                        key={item.factId}
                        type="button"
                        className={css.paletteRow}
                        onClick={() => { onJumpFact(item.factId); onClose() }}
                      >
                        <MemoryIcon name="book-open" size={14} />
                        <span className={css.connNameText}>{item.statement}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
