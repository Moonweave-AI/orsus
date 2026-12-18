/**
 * Unified ⌘K Command Palette & Conversational "Ask Memory" Modal.
 * Quick Jump searches authorized facts remotely and suggests entities and communities from the loaded graph.
 * Ask Memory retrieves context and can illuminate its activation paths.
 */

import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactElement } from 'react'
import { Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact, MemoryExplorerTraceResult } from '../../../types.ts'
import { failureKey } from '../../failure.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { iconForObjectKind, MemoryIcon } from '../design/icons.tsx'
import {
  formatCleanMemoryText,
  sanitizeFactForDisplay,
  type MemoryWorkspaceModel,
} from '../state/model.ts'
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
  readonly onSearch: (query: string, signal: AbortSignal) => ReturnType<KnowledgePort['listMemories']>
  readonly onJumpFact: (factId: string, fact?: MemoryExplorerFact) => void
  readonly onJumpNode: (nodeId: string) => void
  readonly onJumpCommunity: (commId: string) => void
  readonly onAskMemory: (query: string) => Promise<void>
  readonly onClearAsk: () => void
  readonly onIlluminateInGraph: () => void
}

type PaletteHit = ({ readonly kind: 'fact'; readonly fact: MemoryExplorerFact } | { readonly kind: 'node' | 'community' }) & {
  readonly id: string
  readonly title: string
  readonly icon: ReturnType<typeof iconForObjectKind> | 'folder'
}

/**
 * Search on the next frame after IME composition, or submit an explicit question.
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
  onSearch,
  onJumpNode,
  onJumpCommunity,
  onAskMemory,
  onClearAsk,
  onIlluminateInGraph,
}: MemoryCommandPaletteProps): ReactElement {
  const [tab, setTab] = useState<'jump' | 'ask'>(initialTab)
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [search, setSearch] = useState<{
    readonly query: string
    readonly facts: readonly MemoryExplorerFact[]
    readonly error: string | null
  } | null>(null)
  const [retry, setRetry] = useState(0)
  const needle = query.trim()
  const searching = needle.length > 0 && search?.query !== needle

  useEffect(() => {
    setSearch(null)
    if (!open || composing || tab !== 'jump' || needle.length === 0) return
    const controller = new AbortController()
    const frame = requestAnimationFrame(() => {
      void onSearch(needle, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setSearch({
          query: needle,
          facts: result.ok ? result.value.facts.map(sanitizeFactForDisplay) : [],
          error: result.ok ? null : t(failureKey(result.error)),
        })
      }, (_error: unknown) => {
        if (!controller.signal.aborted) setSearch({ query: needle, facts: [], error: t('memory.loadError') })
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      controller.abort()
    }
  }, [open, tab, needle, onSearch, retry, t, composing])

  useEffect(() => {
    if (open) {
      setComposing(false)
      setTab(initialTab)
      setActiveIdx(0)
    }
  }, [open, initialTab])

  const hits = useMemo((): readonly PaletteHit[] => {
    const q = query.trim().toLowerCase()
    const out: PaletteHit[] = []
    for (const fact of q.length === 0 ? model.facts : search?.query === needle ? search.facts : []) {
      out.push({ kind: 'fact', fact, id: fact.id, title: fact.statement, icon: iconForObjectKind(fact.kind) })
      if (out.length >= 8) break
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
  }, [model.facts, model.nodes, model.communities, query, needle, search])

  const activateHit = (hit: PaletteHit): void => {
    if (hit.kind === 'fact') onJumpFact(hit.id, hit.fact)
    else if (hit.kind === 'node') onJumpNode(hit.id)
    else onJumpCommunity(hit.id)
    onClose()
  }

  const handleJumpKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (tab !== 'jump' || composing || e.nativeEvent.isComposing || searching || search?.error) return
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
    if (tab !== 'ask' || composing || query.trim().length === 0 || asking) return
    void onAskMemory(query.trim())
  }

  const evidenceFacts = askResult?.evidenceFacts ?? askResult?.scoreBreakdown ?? []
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
            onCompositionStart={() => { setComposing(true) }}
            onCompositionEnd={(event) => {
              setQuery(event.currentTarget.value)
              setComposing(false)
            }}
            onChange={(event) => {
              if (tab === 'ask' && (asking || askResult !== null)) onClearAsk()
              setQuery(event.target.value)
              setActiveIdx(0)
            }}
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
          <div className={css.paletteList} aria-busy={searching}>
            {searching ? <p role="status" className={css.emptyBody}>{t('memory.loading')}</p> : search !== null && search.error !== null ? (
              <div role="alert" className={css.emptyCenter}>
                <p className={css.emptyBody}>{search.error}</p>
                <button type="button" className={css.actionBtn} onClick={() => { setRetry(value => value + 1) }}>{t('retry')}</button>
              </div>
            ) : hits.length === 0 ? (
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
                {(askResult.abstentionRequired === true || (askResult.answer?.length ?? 0) > 0
                  || (askResult.sourceEvidence?.length ?? 0) === 0) && (
                  <div className={css.askAnswerCard}>
                    {askResult.abstentionRequired === true
                      ? t('memory.ask.abstainNotice')
                      : askResult.answer
                        ? formatCleanMemoryText(askResult.answer)
                        : t('memory.ask.emptyResult')}
                  </div>
                )}
                {askResult.sourceEvidence !== undefined && askResult.sourceEvidence.length > 0 && (
                  <div className={css.filterSection} data-source-evidence="">
                    <span className={css.filterLabel}>{t('memory.ask.sourceEvidenceHeading')}</span>
                    {askResult.sourceEvidence.map(item => (
                      <div key={item.ref} className={css.citationCard}>
                        <span className={css.inspSub}>
                          {[item.eventTime ?? item.recordedAt, item.speakerId ?? item.speakerRole, item.ref]
                            .filter(part => part !== undefined).join(' · ')}
                        </span>
                        <p className={css.citationExcerpt}>{item.text}</p>
                      </div>
                    ))}
                  </div>
                )}
                {askResult.degradedChannels !== undefined && askResult.degradedChannels.length > 0 && (
                  <span className={css.inspSub}>{t('memory.ask.degradedNotice')}</span>
                )}
                <span className={css.inspSub}>
                  {t('memory.palette.tokensUsed', {
                    used: askResult.tokenBudgetUsed,
                    max: askResult.tokenBudgetMax,
                    ms: Math.round(askResult.durationMs),
                  })}
                </span>
                {askResult.unresolvedGaps !== undefined && askResult.unresolvedGaps.length > 0 && (
                  <div className={css.gapBox} data-unresolved-gaps="">
                    <span className={css.inspSectionTitle}>
                      {t('memory.ask.unresolvedHeading', { count: askResult.unresolvedGaps.length })}
                    </span>
                    <span className={css.inspSub}>{t('memory.ask.unresolvedHint')}</span>
                    <ul className={css.gapList}>
                      {askResult.unresolvedGaps.map((gap, idx) => (
                        <li key={idx}>{formatCleanMemoryText(gap)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {askResult.counterEvidence !== undefined && askResult.counterEvidence.length > 0 && (
                  <div className={css.filterSection}>
                    <span className={css.filterLabel}>
                      {t('memory.ask.counterEvidenceHeading', { count: askResult.counterEvidence.length })}
                    </span>
                    {askResult.counterEvidence.slice(0, 4).map(item => (
                      <div key={item.objectId} className={css.citationCard}>
                        <p className={css.citationExcerpt}>{formatCleanMemoryText(item.text)}</p>
                      </div>
                    ))}
                  </div>
                )}
                {askResult.chronologicalChains !== undefined && askResult.chronologicalChains.length > 0 && (
                  <div className={css.gapBox} data-chronological-chains="">
                    <span className={css.inspSectionTitle}>{t('memory.ask.chainsHeading')}</span>
                    <ul className={css.gapList}>
                      {askResult.chronologicalChains.map(chain => (
                        <li key={chain.entity}>
                          {`${chain.entity}: ${chain.steps.join(' -> ')}`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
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
                {evidenceFacts.length > 0 && (
                  <div className={css.filterSection} data-verified-evidence="">
                    <span className={css.filterLabel}>
                      {t('memory.ask.verifiedHeading', {
                        count: askResult.verifiedEvidenceCount ?? evidenceFacts.length,
                      })}
                    </span>
                    {evidenceFacts.slice(0, 6).map(item => (
                      <button
                        key={item.factId}
                        type="button"
                        className={css.paletteRow}
                        onClick={() => { onJumpFact(item.factId); onClose() }}
                      >
                        <MemoryIcon name="shield-check" size={14} />
                        <span className={css.connNameText}>{formatCleanMemoryText(item.statement)}</span>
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
