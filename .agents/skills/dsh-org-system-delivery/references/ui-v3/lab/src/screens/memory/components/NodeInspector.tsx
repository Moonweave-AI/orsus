/**
 * Continuous-scroll Node Inspector (`NodeInspector.tsx`).
 * Section 05.2 (Figma + Capacities): Header -> Content -> Explore Local Graph ->
 * Properties (real fields only, zero uncalibrated confidence) -> Connections ->
 * Sources (traceable SidePeek) -> conditional History -> collapsed Advanced properties.
 */
import { useEffect, useMemo, useState } from 'react'
import { toast } from '../../../ds/index.ts'
import { openPeek } from '../../../app/SidePeek.tsx'
import { relativeTime, useLang, useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { GraphNodeData, MemoryDataset } from '../state/memoryStore.ts'
import { graphStore } from '../state/graphStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export interface NodeInspectorProps {
  readonly node: GraphNodeData
  readonly dataset: MemoryDataset
}

function formatDate(ts: number, lang: 'en' | 'zh'): string {
  return new Date(ts).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function NodeInspector({ node, dataset }: NodeInspectorProps) {
  const t = useT()
  const lang = useLang()
  const view = useSelectionStore((s) => s.view)
  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(node.title)
  const [draftBody, setDraftBody] = useState(node.content)
  const [showAllConns, setShowAllConns] = useState(false)
  const [advOpen, setAdvOpen] = useState(false)

  useEffect(() => {
    setEditing(false)
    setDraftTitle(node.title)
    setDraftBody(node.content)
    setShowAllConns(false)
    setAdvOpen(false)
  }, [node.id, node.title, node.content])

  const connections = useMemo(() => {
    const adj = dataset.adjacency.get(node.id) ?? []
    const seen = new Set<string>()
    const out: { edgeId: string; target: GraphNodeData; predicate: string }[] = []
    for (const item of adj) {
      if (seen.has(item.neighborId)) continue
      const target = dataset.nodeById.get(item.neighborId)
      const edge = dataset.edgeById.get(item.edgeId)
      if (!target || !edge) continue
      seen.add(item.neighborId)
      out.push({ edgeId: edge.id, target, predicate: edge.predicate })
    }
    return out
  }, [dataset, node.id])

  const visibleConns = showAllConns ? connections : connections.slice(0, 5)

  const handleSave = (): void => {
    if (!node.recordId) {
      setEditing(false)
      return
    }
    const nextTitle = draftTitle.trim()
    const nextBody = draftBody.trim()
    if (!nextTitle || !nextBody) return
    if (nextTitle !== node.title || nextBody !== node.content) {
      void actions.memoryStudio.updateMemory(node.recordId, { title: nextTitle, statement: nextBody }).then((next) => {
        selectionStore.selectNode(`mem:${next.id}`, true)
        toast({ title: t('memory.inspector.saved'), tone: 'success' })
      })
    }
    setEditing(false)
  }

  const handleExploreLocal = (): void => {
    if (view === 'list') {
      selectionStore.setView('graph')
      graphStore.focusNode(node.id)
    } else {
      graphStore.enterLocal(node.id)
    }
  }

  const scopeLabel = node.scopeLayer === 'global'
    ? t('memory.layer.personal')
    : t(`memory.layer.${node.scopeLayer}`)

  return (
    <div className={css.inspectorScroll}>
      {/* Header */}
      <div className={css.inspIdentity}>
        <span className={css.inspIconBox}>
          <LucideIcon name={node.icon} size={20} />
        </span>
        <div className={css.inspTitles}>
          {editing ? (
            <input
              type="text"
              className={css.inspEditInput}
              style={{ font: 'var(--mem-text-object)', padding: '4px 8px' }}
              value={draftTitle}
              onChange={(e) => { setDraftTitle(e.target.value) }}
              aria-label={t('memory.create.fieldTitle')}
            />
          ) : (
            <h2 className={css.inspObjectTitle}>{node.title}</h2>
          )}
          <span className={css.inspSub}>
            {t(`memory.kind.${node.objectType}`)} · {t('memory.inspector.updatedLabel', { when: relativeTime(node.updatedAt) })}
          </span>
        </div>
      </div>

      {/* Content */}
      {editing ? (
        <div className={css.fieldCol}>
          <textarea
            className={css.inspEditInput}
            rows={4}
            value={draftBody}
            onChange={(e) => { setDraftBody(e.target.value) }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                handleSave()
              }
            }}
          />
          <div className={css.fieldRow}>
            <span className={css.fieldHint}>{t('memory.inspector.editSaveHint')}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className={css.actionBtn} onClick={() => { setEditing(false) }}>
                {t('memory.action.cancel')}
              </button>
              <button type="button" className={`${css.actionBtn} ${css.actionBtnAccent}`} onClick={handleSave}>
                {t('memory.action.save')}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <p
          className={css.inspBody}
          onDoubleClick={() => { if (node.recordId) setEditing(true) }}
          title={node.recordId ? t('memory.action.edit') : undefined}
        >
          {node.content}
        </p>
      )}

      {/* Primary contextual navigation action */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className={css.inspPrimaryAction} onClick={handleExploreLocal}>
          <LucideIcon name="crosshair" size={15} />
          <span>{view === 'list' ? t('memory.inspector.showInGraph') : t('memory.inspector.exploreLocal')}</span>
        </button>
        {node.recordId && !editing && (
          <button
            type="button"
            className={css.iconBtnSm}
            style={{ width: 34, height: 34, flex: 'none', boxShadow: '0 0 0 1px var(--mem-border)', background: 'var(--mem-surface)' }}
            aria-label={t('memory.action.edit')}
            title={t('memory.action.edit')}
            onClick={() => { setEditing(true) }}
          >
            <LucideIcon name="pencil" size={14} />
          </button>
        )}
      </div>

      {/* Properties */}
      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.properties')}</h3>
        </div>
        <dl className={css.propList}>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.type')}</dt>
            <dd className={css.propVal}>{t(`memory.kind.${node.objectType}`)}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.scope')}</dt>
            <dd className={css.propVal}>{scopeLabel}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.createdBy')}</dt>
            <dd className={css.propVal}>{node.createdBy}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.created')}</dt>
            <dd className={css.propVal}>{formatDate(node.createdAt, lang)}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.updated')}</dt>
            <dd className={css.propVal}>{formatDate(node.updatedAt, lang)}</dd>
          </div>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t('memory.inspector.prop.status')}</dt>
            <dd className={css.propVal}>{t(`memory.status.${node.status}`)}</dd>
          </div>
        </dl>
      </section>

      {/* Connections */}
      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.connections')}</h3>
          <span className={css.inspSectionCount}>{connections.length}</span>
        </div>
        {connections.length === 0 ? (
          <p className={css.fieldHint}>{t('memory.inspector.noConnections')}</p>
        ) : (
          <div className={css.connList}>
            {visibleConns.map((c) => (
              <button
                key={c.target.id}
                type="button"
                className={css.connRow}
                onClick={() => {
                  selectionStore.selectNode(c.target.id, true)
                  if (view === 'graph') graphStore.focusNode(c.target.id)
                }}
              >
                <span className={css.connName}>
                  <LucideIcon name={c.target.icon} size={14} />
                  <span className={css.connNameText}>{c.target.title}</span>
                </span>
                <span className={css.connRel}>{c.predicate}</span>
              </button>
            ))}
            {connections.length > 5 && (
              <button
                type="button"
                className={css.textBtn}
                onClick={() => { setShowAllConns((v) => !v) }}
              >
                {showAllConns
                  ? t('memory.inspector.showLess')
                  : t('memory.inspector.viewAllConnections', { n: connections.length })}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Traceable Sources */}
      <section className={css.inspSection}>
        <div className={css.inspSectionHead}>
          <h3 className={css.inspSectionTitle}>{t('memory.inspector.sources')}</h3>
          <span className={css.inspSectionCount}>{node.sources.length}</span>
        </div>
        {node.sources.length === 0 ? (
          <p className={css.fieldHint}>{t('memory.inspector.noSources')}</p>
        ) : (
          <div className={css.connList}>
            {node.sources.map((src) => (
              <button
                key={src.id}
                type="button"
                className={css.sourceRow}
                onClick={() => {
                  if (src.route) openPeek(src.route)
                }}
                disabled={!src.route}
              >
                <span style={{ color: 'var(--mem-tertiary)', marginTop: 2 }}>
                  <LucideIcon name="file-text" size={14} />
                </span>
                <span className={css.sourceMeta}>
                  <span className={css.sourceTitle}>{src.title}</span>
                  <span className={css.sourceSub}>{src.subtitle} · {formatDate(src.at, lang)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Bi-temporal Version History (only when history exists) */}
      {node.history.length > 1 && (
        <section className={css.inspSection}>
          <div className={css.inspSectionHead}>
            <h3 className={css.inspSectionTitle}>{t('memory.inspector.history')}</h3>
            <span className={css.inspSectionCount}>{node.history.length}</span>
          </div>
          <div className={css.historyList}>
            {node.history.map((h) => (
              <div key={h.id} className={css.historyItem} data-current={h.current || undefined}>
                <span className={css.inspSub}>
                  {h.current
                    ? t('memory.inspector.currentVersion', { n: h.version })
                    : t('memory.inspector.supersededVersion', { n: h.version })}
                  {' · '}
                  {formatDate(h.validFrom, lang)}
                </span>
                <span style={{ font: 'var(--mem-text-ui)', color: 'var(--mem-primary)' }}>{h.title}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Advanced properties (collapsed by default) */}
      <section className={css.inspSection}>
        <button
          type="button"
          className={css.disclosureBtn}
          aria-expanded={advOpen}
          onClick={() => { setAdvOpen((o) => !o) }}
        >
          <span>{t('memory.inspector.advanced')}</span>
          <LucideIcon name={advOpen ? 'chevron-down' : 'chevron-right'} size={14} />
        </button>
        {advOpen && (
          <dl className={css.propList}>
            <div className={css.propRow}>
              <dt className={css.propKey}>{t('memory.inspector.prop.id')}</dt>
              <dd className={`${css.propVal} ${css.propMono}`}>{node.id}</dd>
            </div>
            {node.accessCount !== undefined && (
              <div className={css.propRow}>
                <dt className={css.propKey}>{t('memory.inspector.prop.recalls')}</dt>
                <dd className={`${css.propVal} ${css.propMono}`}>{node.accessCount}</dd>
              </div>
            )}
            {node.tokenCount !== undefined && (
              <div className={css.propRow}>
                <dt className={css.propKey}>{t('memory.inspector.prop.tokens')}</dt>
                <dd className={`${css.propVal} ${css.propMono}`}>{node.tokenCount}</dd>
              </div>
            )}
            <div className={css.propRow}>
              <dt className={css.propKey}>{t('memory.inspector.prop.scopeKey')}</dt>
              <dd className={`${css.propVal} ${css.propMono}`}>{node.scopeId}</dd>
            </div>
            <div className={css.propRow}>
              <dt className={css.propKey}>{t('memory.inspector.prop.validity')}</dt>
              <dd className={css.propVal}>
                {formatDate(node.validFrom, lang)} → {node.invalidAt ? formatDate(node.invalidAt, lang) : t('memory.inspector.present')}
              </dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  )
}
