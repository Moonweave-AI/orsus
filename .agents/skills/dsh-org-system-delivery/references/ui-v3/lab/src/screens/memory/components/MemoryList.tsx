/**
 * Grouped Memory List & Review Queue (`MemoryList.tsx`).
 * Mirrors Linear + Raycast density, date/type/scope grouping, keyboard navigation,
 * right-click context menus, and conditional batch action bar (only shown during multi-select).
 */
import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { toast } from '../../../ds/index.ts'
import { loc, useLang, useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { ConflictItem, GraphNodeData } from '../state/memoryStore.ts'
import { graphStore } from '../state/graphStore.ts'
import {
  hasActiveFilters,
  selectionStore,
  useSelectionStore,
  type MemoryGroupBy,
} from '../state/selectionStore.ts'
import { MemoryListItem } from './MemoryListItem.tsx'
import css from './workspace.module.css'

export interface MemoryListProps {
  readonly items: readonly GraphNodeData[]
  readonly conflicts: readonly ConflictItem[]
}

function dateBucket(ts: number): 'today' | 'yesterday' | 'thisWeek' | 'earlier' {
  const startToday = new Date()
  startToday.setHours(0, 0, 0, 0)
  const diffDays = Math.floor((startToday.getTime() - new Date(ts).setHours(0, 0, 0, 0)) / 86_400_000)
  if (diffDays <= 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  if (diffDays <= 7) return 'thisWeek'
  return 'earlier'
}

export function MemoryList({ items, conflicts }: MemoryListProps) {
  const t = useT()
  const lang = useLang()
  const sel = useSelectionStore((s) => s)
  const filtering = hasActiveFilters(sel)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; item: GraphNodeData } | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(120)

  // Reset progressive render window when scale or filter changes
  useEffect(() => { setVisibleLimit(120) }, [sel.datasetScale, sel.section, sel.search, sel.scopeFilter])

  useEffect(() => {
    if (!ctxMenu) return
    const close = (): void => { setCtxMenu(null) }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu])

  // Keyboard ↑ / ↓ navigation across visible rows
  useEffect(() => {
    if (sel.view !== 'list' || sel.section === 'review' || sel.paletteOpen || sel.createOpen || sel.settingsOpen) return
    const onKey = (e: KeyboardEvent): void => {
      const activeTag = (document.activeElement?.tagName ?? '').toLowerCase()
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') return
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      if (items.length === 0) return
      e.preventDefault()
      const curId = sel.selection.kind === 'node' ? sel.selection.id : null
      const idx = curId ? items.findIndex((x) => x.id === curId) : -1
      const nextIdx = e.key === 'ArrowDown'
        ? Math.min(items.length - 1, idx + 1)
        : Math.max(0, idx <= 0 ? 0 : idx - 1)
      const nextItem = items[nextIdx]
      if (nextItem) selectionStore.selectNode(nextItem.id, true)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [sel.view, sel.section, sel.selection, sel.paletteOpen, sel.createOpen, sel.settingsOpen, items])

  const selectedSet = useMemo(() => {
    if (sel.selection.kind === 'node') return new Set([sel.selection.id])
    if (sel.selection.kind === 'multi') return new Set(sel.selection.ids)
    return new Set<string>()
  }, [sel.selection])

  const multiMode = sel.selection.kind === 'multi'
  const shownItems = useMemo(() => items.slice(0, visibleLimit), [items, visibleLimit])

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; rows: GraphNodeData[] }>()
    const groupKey = (item: GraphNodeData, mode: MemoryGroupBy): { key: string; label: string } => {
      if (mode === 'type') {
        return { key: item.objectType, label: t(`memory.kind.${item.objectType}`) }
      }
      if (mode === 'scope') {
        const lk = item.scopeLayer === 'global' ? 'personal' : item.scopeLayer
        return { key: item.scopeLayer, label: t(`memory.layer.${lk}`) }
      }
      const b = dateBucket(item.updatedAt)
      return { key: b, label: t(`memory.group.${b}`) }
    }
    for (const item of shownItems) {
      const { key, label } = groupKey(item, sel.groupBy)
      const g = map.get(key) ?? { label, rows: [] }
      g.rows.push(item)
      map.set(key, g)
    }
    return [...map.entries()]
  }, [shownItems, sel.groupBy, t])

  // Review Queue view (pending conflicts)
  if (sel.section === 'review') {
    if (conflicts.length === 0) {
      return (
        <div className={css.emptyCenter}>
          <span className={css.emptyIcon}><LucideIcon name="inbox" size={28} /></span>
          <h2 className={css.emptyTitle}>{t('memory.review.emptyTitle')}</h2>
          <p className={css.emptyBody}>{t('memory.review.emptyBody')}</p>
        </div>
      )
    }
    return (
      <div className={css.listScroll}>
        <div className={css.listInner}>
          <div className={css.reviewList}>
            {conflicts.map((c) => (
              <article key={c.id} className={css.reviewItem}>
                <div className={css.reviewHeader}>
                  <h3 className={css.reviewTitle}>{c.entityName} · {c.predicate}</h3>
                </div>
                <p className={css.reviewReason}>{c.reason}</p>
                <div className={css.reviewDiff}>
                  <div className={css.reviewCol}>
                    <span className={css.reviewColLabel}>{t('memory.review.existing')}</span>
                    <p className={css.reviewColText}>{loc(c.existing.statement, lang)}</p>
                  </div>
                  <div className={css.reviewCol}>
                    <span className={css.reviewColLabel}>{t('memory.review.candidate')}</span>
                    <p className={css.reviewColText}>{loc(c.candidate.statement, lang)}</p>
                  </div>
                </div>
                <div className={css.reviewActions}>
                  <button
                    type="button"
                    className={css.actionBtn}
                    onClick={() => {
                      void actions.memoryStudio.resolveConflict(c.id, 'keep-existing').then(() => {
                        toast({ title: t('memory.review.resolvedToast'), tone: 'success' })
                      })
                    }}
                  >
                    {t('memory.review.keepExisting')}
                  </button>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnAccent}`}
                    onClick={() => {
                      void actions.memoryStudio.resolveConflict(c.id, 'adopt-candidate').then(() => {
                        toast({ title: t('memory.review.resolvedToast'), tone: 'success' })
                      })
                    }}
                  >
                    {t('memory.review.adoptCandidate')}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <div className={css.emptyCenter}>
        <span className={css.emptyIcon}><LucideIcon name={filtering ? 'search' : 'layers'} size={28} /></span>
        <h2 className={css.emptyTitle}>{filtering ? t('memory.empty.filteredTitle') : t('memory.empty.allTitle')}</h2>
        <p className={css.emptyBody}>{filtering ? t('memory.empty.filteredBody') : t('memory.empty.allBody')}</p>
        {filtering ? (
          <button type="button" className={css.actionBtn} onClick={() => { selectionStore.resetFilters() }}>
            {t('memory.empty.clearFilters')}
          </button>
        ) : (
          <button
            type="button"
            className={`${css.actionBtn} ${css.actionBtnAccent}`}
            onClick={() => { selectionStore.setCreateOpen(true) }}
          >
            <LucideIcon name="plus" size={14} />
            <span>{t('memory.toolbar.newMemory')}</span>
          </button>
        )}
      </div>
    )
  }

  const openContext = (e: MouseEvent, item: GraphNodeData): void => {
    e.preventDefault()
    e.stopPropagation()
    const x = Math.min(window.innerWidth - 210, e.clientX)
    const y = Math.min(window.innerHeight - 220, e.clientY)
    setCtxMenu({ x: Math.max(8, x), y: Math.max(8, y), item })
  }

  const runFocusInGraph = (item: GraphNodeData): void => {
    selectionStore.selectNode(item.id, true)
    selectionStore.setView('graph')
    graphStore.focusNode(item.id)
  }

  const runBatch = (op: 'pause' | 'archive' | 'pin'): void => {
    if (sel.selection.kind !== 'multi') return
    const recIds = sel.selection.ids
      .map((id) => items.find((m) => m.id === id)?.recordId)
      .filter((x): x is string => Boolean(x))
    if (recIds.length === 0) return
    if (op === 'pin') {
      for (const id of recIds) void actions.memoryStudio.togglePin(id)
    } else {
      void actions.memoryStudio.batchAction(recIds, op)
    }
    selectionStore.clearSelection(false)
    toast({ title: t('memory.batch.selected', { n: recIds.length }), tone: 'success' })
  }

  return (
    <>
      <div className={css.listScroll} role="listbox" aria-label={t('memory.title')} aria-multiselectable="true">
        <div className={css.listInner}>
          {groups.map(([key, g]) => (
            <section key={key} className={css.listGroup}>
              <div className={css.listGroupHead}>
                <h2 className={css.listGroupTitle}>{g.label}</h2>
                <span className={css.listGroupMeta}>
                  {g.rows.length === 1
                    ? t('memory.group.countOne')
                    : t('memory.group.count', { n: g.rows.length })}
                </span>
              </div>
              {g.rows.map((item) => (
                <MemoryListItem
                  key={item.id}
                  item={item}
                  selected={selectedSet.has(item.id)}
                  multiMode={multiMode}
                  onSelect={(multiToggle) => {
                    if (multiToggle) {
                      selectionStore.toggleMultiNode(item.id)
                    } else {
                      selectionStore.selectNode(item.id, true)
                    }
                  }}
                  onToggleCheck={() => { selectionStore.toggleMultiNode(item.id) }}
                  onFocusInGraph={() => { runFocusInGraph(item) }}
                  onTogglePin={() => {
                    if (item.recordId) void actions.memoryStudio.togglePin(item.recordId)
                  }}
                  onContextMenu={(e) => { openContext(e, item) }}
                />
              ))}
            </section>
          ))}

          {items.length > visibleLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '16px 0' }}>
              <button
                type="button"
                className={css.actionBtn}
                onClick={() => { setVisibleLimit((n) => n + 200) }}
              >
                {lang === 'zh'
                  ? `加载更多（已显示 ${visibleLimit.toLocaleString()} / ${items.length.toLocaleString()}）`
                  : `Load more (${visibleLimit.toLocaleString()} of ${items.length.toLocaleString()})`}
              </button>
            </div>
          )}
        </div>
      </div>

      {sel.selection.kind === 'multi' && (
        <div className={css.batchBar} role="toolbar" aria-label={t('memory.inspector.selectionActions')}>
          <span>{t('memory.batch.selected', { n: sel.selection.ids.length })}</span>
          <span className={css.ctrlSep} />
          <button type="button" className={css.toolBtn} onClick={() => { runBatch('pin') }}>
            <LucideIcon name="pin" size={14} />
            <span>{t('memory.batch.pin')}</span>
          </button>
          <button type="button" className={css.toolBtn} onClick={() => { runBatch('pause') }}>
            <LucideIcon name="pause" size={14} />
            <span>{t('memory.batch.pause')}</span>
          </button>
          <button type="button" className={css.toolBtn} onClick={() => { runBatch('archive') }}>
            <LucideIcon name="archive" size={14} />
            <span>{t('memory.batch.archive')}</span>
          </button>
          <button type="button" className={css.toolBtn} onClick={() => { selectionStore.clearSelection(false) }}>
            <LucideIcon name="x" size={14} />
            <span>{t('memory.batch.clear')}</span>
          </button>
        </div>
      )}

      {ctxMenu && createPortal(
        <div
          role="menu"
          data-memory-workspace=""
          className={css.contextMenu}
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
          onPointerDown={(e) => { e.stopPropagation() }}
        >
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              selectionStore.selectNode(ctxMenu.item.id, true)
              setCtxMenu(null)
            }}
          >
            <LucideIcon name="panel-right" size={14} />
            <span>{t('memory.graph.ctx.inspect')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              selectionStore.selectNode(ctxMenu.item.id, true)
              selectionStore.setView('graph')
              graphStore.enterLocal(ctxMenu.item.id)
              setCtxMenu(null)
            }}
          >
            <LucideIcon name="crosshair" size={14} />
            <span>{t('memory.graph.ctx.focusLocal')}</span>
          </button>
          {ctxMenu.item.recordId && (
            <>
              <div className={css.menuSep} role="separator" />
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                onClick={() => {
                  void actions.memoryStudio.togglePin(ctxMenu.item.recordId!)
                  setCtxMenu(null)
                }}
              >
                <LucideIcon name="pin" size={14} />
                <span>{ctxMenu.item.pinned ? t('memory.graph.ctx.unpin') : t('memory.graph.ctx.pin')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                onClick={() => {
                  void actions.memoryStudio.togglePause(ctxMenu.item.recordId!)
                  setCtxMenu(null)
                }}
              >
                <LucideIcon name={ctxMenu.item.paused ? 'play' : 'pause'} size={14} />
                <span>{ctxMenu.item.paused ? t('memory.graph.ctx.resume') : t('memory.graph.ctx.pause')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={`${css.menuItem} ${css.menuItemDanger}`}
                onClick={() => {
                  void actions.memoryStudio.archiveMemory(ctxMenu.item.recordId!).then(() => {
                    toast({ title: t('memory.toast.archived'), tone: 'info' })
                  })
                  selectionStore.clearSelection(true)
                  setCtxMenu(null)
                }}
              >
                <LucideIcon name="archive" size={14} />
                <span>{t('memory.graph.ctx.archive')}</span>
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
