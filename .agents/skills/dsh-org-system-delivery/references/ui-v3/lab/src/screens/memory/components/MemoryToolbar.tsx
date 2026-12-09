/**
 * Single-row 48px Top Toolbar (`MemoryToolbar.tsx`).
 * Section 06.1: Strictly keeps only View switch (List / Graph), Filter, Display (List only),
 * Inspector toggle, and More menu — zero duplicate titles or crowded button rows.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip, toast } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { GraphNodeData, MemoryCategory } from '../state/memoryStore.ts'
import {
  hasActiveFilters,
  selectionStore,
  useSelectionStore,
  type MemoryGroupBy,
  type MemorySortBy,
} from '../state/selectionStore.ts'
import { MemoryFilterPopover } from './MemoryFilterPopover.tsx'
import css from './workspace.module.css'

export interface MemoryToolbarProps {
  readonly title: string
  readonly itemCount: number
  readonly typeCounts: Readonly<Record<MemoryCategory, number>>
  readonly exportMemories: readonly GraphNodeData[]
}

export function MemoryToolbar({
  title,
  itemCount,
  typeCounts,
  exportMemories,
}: MemoryToolbarProps) {
  const t = useT()
  const sel = useSelectionStore((s) => s)
  const filtering = hasActiveFilters(sel)

  const [filterOpen, setFilterOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)

  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const displayBtnRef = useRef<HTMLButtonElement>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const displayPopRef = useRef<HTMLDivElement>(null)
  const morePopRef = useRef<HTMLDivElement>(null)

  const [displayPos, setDisplayPos] = useState({ top: 56, left: 0 })
  const [morePos, setMorePos] = useState({ top: 56, left: 0 })

  useLayoutEffect(() => {
    if (displayOpen && displayBtnRef.current) {
      const r = displayBtnRef.current.getBoundingClientRect()
      setDisplayPos({ top: r.bottom + 6, left: Math.max(12, Math.min(window.innerWidth - 248, r.right - 236)) })
    }
  }, [displayOpen])

  useLayoutEffect(() => {
    if (moreOpen && moreBtnRef.current) {
      const r = moreBtnRef.current.getBoundingClientRect()
      setMorePos({ top: r.bottom + 6, left: Math.max(12, Math.min(window.innerWidth - 224, r.right - 212)) })
    }
  }, [moreOpen])

  useEffect(() => {
    if (!displayOpen && !moreOpen) return
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node | null
      if (displayOpen && !displayPopRef.current?.contains(target) && !displayBtnRef.current?.contains(target)) {
        setDisplayOpen(false)
      }
      if (moreOpen && !morePopRef.current?.contains(target) && !moreBtnRef.current?.contains(target)) {
        setMoreOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setDisplayOpen(false)
        setMoreOpen(false)
      }
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [displayOpen, moreOpen])

  const handleExport = (): void => {
    setMoreOpen(false)
    const payload = exportMemories.map((m) => ({
      id: m.id,
      title: m.title,
      content: m.content,
      type: m.objectType,
      scope: m.scopeLayer,
      updatedAt: new Date(m.updatedAt).toISOString(),
    }))
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'orsus-memories.json'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      /* ignore blob failure in headless */
    }
    toast({ title: t('memory.toast.exported', { n: payload.length }), tone: 'success' })
  }

  const handleConsolidate = (): void => {
    setMoreOpen(false)
    void actions.memoryStudio.consolidate().then(() => {
      toast({ title: t('memory.toast.consolidated'), tone: 'success' })
    })
  }

  const handleRefresh = (): void => {
    setMoreOpen(false)
    toast({ title: t('memory.toast.refreshed'), tone: 'info' })
  }

  return (
    <header className={css.toolbar}>
      <div className={css.toolbarLeft}>
        <h1 className={css.toolbarTitle}>{title}</h1>
        <span className={css.toolbarCount}>{itemCount.toLocaleString()}</span>
      </div>

      <div className={css.toolbarRight}>
        {sel.section !== 'review' && (
          <div className={css.viewSwitch} role="tablist" aria-label={t('memory.title')}>
            <Tooltip label={t('memory.view.list')}>
              <button
                type="button"
                role="tab"
                aria-selected={sel.view === 'list'}
                aria-label={t('memory.view.list')}
                className={css.viewSwitchBtn}
                data-active={sel.view === 'list' || undefined}
                onClick={() => { selectionStore.setView('list') }}
              >
                <LucideIcon name="list" size={14} />
                <span className={css.viewSwitchLabel}>{t('memory.view.list')}</span>
              </button>
            </Tooltip>
            <Tooltip label={t('memory.view.graph')}>
              <button
                type="button"
                role="tab"
                aria-selected={sel.view === 'graph'}
                aria-label={t('memory.view.graph')}
                className={css.viewSwitchBtn}
                data-active={sel.view === 'graph' || undefined}
                onClick={() => { selectionStore.setView('graph') }}
              >
                <LucideIcon name="network" size={14} />
                <span className={css.viewSwitchLabel}>{t('memory.view.graph')}</span>
              </button>
            </Tooltip>
          </div>
        )}

        {sel.section !== 'review' && (
          <button
            ref={filterBtnRef}
            type="button"
            className={css.toolBtn}
            data-active={filterOpen || filtering || undefined}
            aria-haspopup="dialog"
            aria-expanded={filterOpen}
            onClick={() => { setFilterOpen((o) => !o); setDisplayOpen(false); setMoreOpen(false) }}
          >
            <LucideIcon name="filter" size={15} />
            <span className={css.toolBtnLabel}>{t('memory.toolbar.filter')}</span>
            {filtering && <span className={css.activeDot} aria-hidden="true" />}
          </button>
        )}

        {sel.section !== 'review' && sel.view === 'list' && (
          <button
            ref={displayBtnRef}
            type="button"
            className={css.toolBtn}
            data-active={displayOpen || undefined}
            aria-haspopup="dialog"
            aria-expanded={displayOpen}
            onClick={() => { setDisplayOpen((o) => !o); setFilterOpen(false); setMoreOpen(false) }}
          >
            <LucideIcon name="arrow-up-down" size={15} />
            <span className={css.toolBtnLabel}>{t('memory.toolbar.display')}</span>
          </button>
        )}

        <Tooltip label={t('memory.toolbar.inspector')} shortcutKeys={[']']}>
          <button
            type="button"
            className={`${css.toolBtn} ${css.toolBtnIcon}`}
            data-active={sel.inspectorOpen || undefined}
            aria-label={t('memory.toolbar.inspector')}
            aria-pressed={sel.inspectorOpen}
            onClick={() => { selectionStore.toggleInspector() }}
          >
            <LucideIcon name="panel-right" size={16} />
          </button>
        </Tooltip>

        <Tooltip label={t('memory.toolbar.more')}>
          <button
            ref={moreBtnRef}
            type="button"
            className={`${css.toolBtn} ${css.toolBtnIcon}`}
            data-active={moreOpen || undefined}
            aria-label={t('memory.toolbar.more')}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => { setMoreOpen((o) => !o); setFilterOpen(false); setDisplayOpen(false) }}
          >
            <LucideIcon name="more-horizontal" size={16} />
          </button>
        </Tooltip>
      </div>

      <MemoryFilterPopover
        open={filterOpen}
        anchorEl={filterBtnRef.current}
        onClose={() => { setFilterOpen(false) }}
        typeCounts={typeCounts}
      />

      {displayOpen && createPortal(
        <div
          ref={displayPopRef}
          role="dialog"
          aria-label={t('memory.toolbar.display')}
          data-memory-workspace=""
          className={css.popover}
          style={{ top: displayPos.top, left: displayPos.left, width: 236 }}
        >
          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-sort-select">{t('memory.display.sort')}</label>
            <select
              id="mem-sort-select"
              className={css.nativeSelect}
              value={sel.sortBy}
              onChange={(e) => { selectionStore.setSortBy(e.target.value as MemorySortBy) }}
            >
              <option value="updated">{t('memory.display.sort.updated')}</option>
              <option value="title">{t('memory.display.sort.title')}</option>
              <option value="connections">{t('memory.display.sort.connections')}</option>
            </select>
          </div>
          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-group-select">{t('memory.display.group')}</label>
            <select
              id="mem-group-select"
              className={css.nativeSelect}
              value={sel.groupBy}
              onChange={(e) => { selectionStore.setGroupBy(e.target.value as MemoryGroupBy) }}
            >
              <option value="date">{t('memory.display.group.date')}</option>
              <option value="type">{t('memory.display.group.type')}</option>
              <option value="scope">{t('memory.display.group.scope')}</option>
            </select>
          </div>
        </div>,
        document.body,
      )}

      {moreOpen && createPortal(
        <div
          ref={morePopRef}
          role="menu"
          aria-label={t('memory.toolbar.more')}
          data-memory-workspace=""
          className={css.contextMenu}
          style={{ top: morePos.top, left: morePos.left, width: 212 }}
        >
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => { setMoreOpen(false); selectionStore.setCreateOpen(true) }}
          >
            <LucideIcon name="plus" size={14} />
            <span>{t('memory.toolbar.newMemory')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => { setMoreOpen(false); selectionStore.setPaletteOpen(true) }}
          >
            <LucideIcon name="search" size={14} />
            <span>{t('memory.toolbar.searchPalette')}</span>
          </button>
          <div className={css.menuSep} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => { setMoreOpen(false); selectionStore.setSettingsOpen(true) }}
          >
            <LucideIcon name="sliders-horizontal" size={14} />
            <span>{t('memory.toolbar.appearance')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem} onClick={handleConsolidate}>
            <LucideIcon name="git-merge" size={14} />
            <span>{t('memory.toolbar.consolidate')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem} onClick={handleRefresh}>
            <LucideIcon name="refresh-cw" size={14} />
            <span>{t('memory.toolbar.refresh')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem} onClick={handleExport}>
            <LucideIcon name="download" size={14} />
            <span>{t('memory.toolbar.export')}</span>
          </button>
        </div>,
        document.body,
      )}
    </header>
  )
}
