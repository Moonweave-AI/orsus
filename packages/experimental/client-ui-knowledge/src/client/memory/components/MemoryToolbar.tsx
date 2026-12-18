/**
 * Single-row 48px Top Toolbar for the Memory Workspace.
 * Strictly keeps: Section title + count, `List | Graph` segmented toggle, Filter popover,
 * Display popover (List only), Inspector toggle (`]`), `+ New`, and `⋯` overflow menu.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Menu, MenuSurface, Tooltip, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerKind, MemoryExplorerLayer } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import {
  hasActiveWorkspaceFilters,
  type MemoryViewMode,
  type MemoryWorkspaceFilters,
} from '../state/model.ts'
import { toLocalDateTimeInput } from '../state/local-time.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryToolbar}. */
export interface MemoryToolbarProps {
  readonly t: KnowledgeTranslate
  readonly title: string
  readonly itemCount: number
  readonly view: MemoryViewMode
  readonly filters: MemoryWorkspaceFilters
  readonly inspectorOpen: boolean
  readonly kindCounts: Readonly<Record<MemoryExplorerKind, number>>
  readonly layerCounts: Readonly<Record<MemoryExplorerLayer, number>>
  readonly onSetView: (view: MemoryViewMode) => void
  readonly onUpdateFilters: (patch: Partial<MemoryWorkspaceFilters>) => void
  readonly onResetFilters: () => void
  readonly onToggleInspector: () => void
  readonly onOpenCreate: () => void
  readonly onOpenPalette: () => void
  readonly onOpenSettings: () => void
  readonly onSyncWorkspace: () => void
  readonly onFlushSession?: (() => void) | undefined
  readonly flushingSession?: boolean | undefined
  readonly onConsolidate: () => void
  readonly onExport: (format: 'json' | 'markdown') => void
}

const ALL_KINDS: readonly { readonly kind: MemoryExplorerKind; readonly key: KnowledgeKey }[] = [
  { kind: 'fact', key: 'memory.kind.fact' },
  { kind: 'preference', key: 'memory.kind.preference' },
  { kind: 'procedure', key: 'memory.kind.procedure' },
  { kind: 'episode', key: 'memory.kind.episode' },
]

const ALL_LAYERS: readonly { readonly layer: MemoryExplorerLayer; readonly key: KnowledgeKey }[] = [
  { layer: 'global', key: 'memory.layer.global' },
  { layer: 'space', key: 'memory.layer.space' },
  { layer: 'project', key: 'memory.layer.project' },
  { layer: 'agent', key: 'memory.layer.agent' },
  { layer: 'session', key: 'memory.layer.session' },
]

/**
 * Render the single-row 48px toolbar with `List | Graph` switch and progressive-disclosure popovers.
 * @param props - view state, filter counts, and action callbacks.
 * @returns toolbar header element.
 */
export function MemoryToolbar({
  t,
  title,
  itemCount,
  view,
  filters,
  inspectorOpen,
  kindCounts,
  layerCounts,
  onSetView,
  onUpdateFilters,
  onResetFilters,
  onToggleInspector,
  onOpenCreate,
  onOpenPalette,
  onOpenSettings,
  onSyncWorkspace,
  onFlushSession,
  flushingSession = false,
  onConsolidate,
  onExport,
}: MemoryToolbarProps): ReactElement {
  const filtering = hasActiveWorkspaceFilters(filters)
  const isSpecialSection = filters.section === 'review'
    || filters.section === 'sources'
    || filters.section === 'models'
    || filters.section === 'procedures'

  const [filterOpen, setFilterOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)

  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const displayBtnRef = useRef<HTMLButtonElement>(null)
  const filterPopRef = useRef<HTMLDivElement>(null)
  const displayPopRef = useRef<HTMLDivElement>(null)

  const [filterPos, setFilterPos] = useState({ top: 54, left: 16 })
  const [displayPos, setDisplayPos] = useState({ top: 54, left: 16 })

  useLayoutEffect(() => {
    if (filterOpen && filterBtnRef.current !== null) {
      const r = filterBtnRef.current.getBoundingClientRect()
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
      setFilterPos({ top: r.bottom + 6, left: Math.max(12, Math.min(vw - 296, r.right - 284)) })
    }
  }, [filterOpen])

  useLayoutEffect(() => {
    if (displayOpen && displayBtnRef.current !== null) {
      const r = displayBtnRef.current.getBoundingClientRect()
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
      setDisplayPos({ top: r.bottom + 6, left: Math.max(12, Math.min(vw - 248, r.right - 236)) })
    }
  }, [displayOpen])

  useEffect(() => {
    if (!filterOpen && !displayOpen) return
    const onDown = (e: PointerEvent): void => {
      const target = e.target instanceof Node ? e.target : null
      if (filterOpen && !filterPopRef.current?.contains(target) && !filterBtnRef.current?.contains(target)) {
        setFilterOpen(false)
      }
      if (displayOpen && !displayPopRef.current?.contains(target) && !displayBtnRef.current?.contains(target)) {
        setDisplayOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setFilterOpen(false)
        setDisplayOpen(false)
      }
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [filterOpen, displayOpen])

  const toggleKind = (kind: MemoryExplorerKind): void => {
    const next = filters.kinds.includes(kind)
      ? filters.kinds.filter(k => k !== kind)
      : [...filters.kinds, kind]
    onUpdateFilters({ kinds: next })
  }

  const toggleLayer = (layer: MemoryExplorerLayer): void => {
    const next = filters.layers.includes(layer)
      ? filters.layers.filter(l => l !== layer)
      : [...filters.layers, layer]
    onUpdateFilters({ layers: next })
  }

  const overflowItems: readonly MenuEntry[] = [
    { id: 'search', label: t('memory.toolbar.searchPalette'), icon: <MemoryIcon name="search" size={14} /> },
    ...(onFlushSession === undefined
      ? []
      : [{ id: 'flush', label: flushingSession ? t('memory.toolbar.flushingSession') : t('memory.toolbar.flushSession'), icon: <MemoryIcon name="layers" size={14} /> }]),
    { id: 'sync', label: t('memory.toolbar.syncNow'), icon: <MemoryIcon name="refresh-cw" size={14} /> },
    { id: 'consolidate', label: t('memory.toolbar.consolidate'), icon: <MemoryIcon name="sparkles" size={14} /> },
    { type: 'separator', id: 'sep-export' },
    { id: 'export-json', label: t('memory.toolbar.exportJson'), icon: <MemoryIcon name="download" size={14} /> },
    { id: 'export-md', label: t('memory.toolbar.exportMarkdown'), icon: <MemoryIcon name="doc" size={14} /> },
    { type: 'separator', id: 'sep-settings' },
    { id: 'settings', label: t('memory.toolbar.settings'), icon: <MemoryIcon name="settings" size={14} /> },
  ]

  const onSelectOverflow = (id: string): void => {
    if (id === 'search') onOpenPalette()
    else if (id === 'flush') onFlushSession?.()
    else if (id === 'sync') onSyncWorkspace()
    else if (id === 'consolidate') onConsolidate()
    else if (id === 'export-json') onExport('json')
    else if (id === 'export-md') onExport('markdown')
    else if (id === 'settings') onOpenSettings()
  }

  return (
    <header className={css.toolbar}>
      <div className={css.toolbarLeft}>
        <h1 className={css.toolbarTitle}>{title}</h1>
        <span className={css.toolbarCount}>{itemCount.toLocaleString()}</span>
      </div>

      <div className={css.toolbarRight}>
        {!isSpecialSection && (
          <div className={css.viewSwitch} role="tablist" aria-label={t('memory.aria.views')}>
            <Tooltip label={t('memory.view.list')} side="bottom" portal>
              <button
                type="button"
                role="tab"
                data-memory-view-tab="list"
                aria-selected={view === 'list'}
                aria-label={t('memory.view.list')}
                className={css.viewSwitchBtn}
                data-active={view === 'list' || undefined}
                onClick={() => { onSetView('list') }}
              >
                <MemoryIcon name="list" size={14} />
                <span className={css.viewSwitchLabel}>{t('memory.view.list')}</span>
              </button>
            </Tooltip>
            <Tooltip label={t('memory.view.graphShort')} side="bottom" portal>
              <button
                type="button"
                role="tab"
                data-memory-view-tab="graph"
                aria-selected={view === 'graph'}
                aria-label={t('memory.view.graphShort')}
                className={css.viewSwitchBtn}
                data-active={view === 'graph' || undefined}
                onClick={() => { onSetView('graph') }}
              >
                <MemoryIcon name="network" size={14} />
                <span className={css.viewSwitchLabel}>{t('memory.view.graphShort')}</span>
              </button>
            </Tooltip>
          </div>
        )}

        {!isSpecialSection && (
          <Tooltip label={t('memory.toolbar.filter')} side="bottom" portal>
            <button
              ref={filterBtnRef}
              type="button"
              className={css.toolBtn}
              data-active={filterOpen || filtering || undefined}
              aria-label={t('memory.toolbar.filter')}
              aria-haspopup="dialog"
              aria-expanded={filterOpen}
              onClick={() => { setFilterOpen(o => !o); setDisplayOpen(false) }}
            >
              <MemoryIcon name="filter" size={14} />
              <span className={css.toolBtnLabel}>{t('memory.toolbar.filter')}</span>
              {filtering && <span className={css.activeDot} aria-hidden="true" />}
            </button>
          </Tooltip>
        )}

        {!isSpecialSection && view === 'list' && filters.section !== 'entities' && (
          <Tooltip label={t('memory.toolbar.display')} side="bottom" portal>
            <button
              ref={displayBtnRef}
              type="button"
              className={css.toolBtn}
              data-active={displayOpen || undefined}
              aria-label={t('memory.toolbar.display')}
              aria-haspopup="dialog"
              aria-expanded={displayOpen}
              onClick={() => { setDisplayOpen(o => !o); setFilterOpen(false) }}
            >
              <MemoryIcon name="arrow-up-down" size={14} />
              <span className={css.toolBtnLabel}>{t('memory.toolbar.display')}</span>
            </button>
          </Tooltip>
        )}

        <Tooltip label={t('memory.toolbar.inspector')} shortcutKeys={[']']} side="bottom" portal>
          <button
            type="button"
            className={`${css.toolBtn} ${css.toolBtnIcon}`}
            data-active={inspectorOpen || undefined}
            aria-label={t('memory.toolbar.inspector')}
            aria-pressed={inspectorOpen}
            onClick={onToggleInspector}
          >
            <MemoryIcon name="panel-right" size={15} />
          </button>
        </Tooltip>

        {onFlushSession !== undefined && (
          <Tooltip label={t('memory.toolbar.flushSession')} side="bottom" portal>
            <button
              type="button"
              className={css.toolBtn}
              data-memory-flush-session=""
              aria-label={t('memory.toolbar.flushSession')}
              disabled={flushingSession}
              onClick={onFlushSession}
            >
              <MemoryIcon name="layers" size={14} />
              <span className={css.toolBtnLabel}>
                {flushingSession ? t('memory.toolbar.flushingSession') : t('memory.toolbar.flushSession')}
              </span>
            </button>
          </Tooltip>
        )}

        <Tooltip label={t('memory.toolbar.new')} side="bottom" portal>
          <button
            type="button"
            className={`${css.toolBtn} ${css.toolBtnPrimary}`}
            aria-label={t('memory.toolbar.new')}
            onClick={onOpenCreate}
          >
            <MemoryIcon name="plus" size={14} />
            <span className={css.toolBtnLabel}>{t('memory.toolbar.new')}</span>
          </button>
        </Tooltip>

        <Menu
          open={moreOpen}
          onClose={() => { setMoreOpen(false) }}
          portal
          items={overflowItems}
          onSelect={(id) => {
            setMoreOpen(false)
            onSelectOverflow(id)
          }}
          align="end"
          anchor={
            <button
              type="button"
              className={`${css.toolBtn} ${css.toolBtnIcon}`}
              aria-label={t('memory.toolbar.more')}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => { setMoreOpen(o => !o); setFilterOpen(false); setDisplayOpen(false) }}
            >
              <MemoryIcon name="more-horizontal" size={15} />
            </button>
          }
        />
      </div>

      {filterOpen && createPortal(
        <MenuSurface
          ref={filterPopRef}
          role="dialog"
          aria-label={t('memory.filter.title')}
          className={css.popoverSurface}
          style={{ top: filterPos.top, left: filterPos.left, width: 284 }}
        >
          <div className={css.popoverHead}>
            <h2 className={css.popoverTitle}>{t('memory.filter.title')}</h2>
            {filtering && (
              <button type="button" className={css.popoverLinkBtn} onClick={onResetFilters}>
                {t('memory.filter.clear')}
              </button>
            )}
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.type')}</span>
            {ALL_KINDS.map(({ kind, key }) => {
              const checked = filters.kinds.includes(kind)
              return (
                <button
                  key={kind}
                  type="button"
                  className={css.filterCheckRow}
                  onClick={() => { toggleKind(kind) }}
                >
                  <span className={css.checkBox} data-checked={checked || undefined}>
                    {checked && <MemoryIcon name="check" size={11} strokeWidth={2.4} />}
                  </span>
                  <span className={css.filterRowName}>{t(key)}</span>
                  <span className={css.filterRowCount}>{kindCounts[kind]}</span>
                </button>
              )
            })}
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.scope')}</span>
            {ALL_LAYERS.map(({ layer, key }) => {
              const checked = filters.layers.includes(layer)
              return (
                <button
                  key={layer}
                  type="button"
                  className={css.filterCheckRow}
                  onClick={() => { toggleLayer(layer) }}
                >
                  <span className={css.checkBox} data-checked={checked || undefined}>
                    {checked && <MemoryIcon name="check" size={11} strokeWidth={2.4} />}
                  </span>
                  <span className={css.filterRowName}>{t(key)}</span>
                  <span className={css.filterRowCount}>{layerCounts[layer]}</span>
                </button>
              )
            })}
          </div>

          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-filter-trust">{t('memory.filter.trust')}</label>
            <select
              id="mem-filter-trust"
              className={css.nativeSelect}
              value={filters.trust}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'all' || value === 'verified' || value === 'internal' || value === 'untrusted') {
                  onUpdateFilters({ trust: value })
                }
              }}
            >
              <option value="all">{t('memory.layer.all')}</option>
              <option value="verified">{t('memory.trust.verified')}</option>
              <option value="internal">{t('memory.trust.internal')}</option>
              <option value="untrusted">{t('memory.trust.untrusted')}</option>
            </select>
          </div>

          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-filter-status">{t('memory.filter.status')}</label>
            <select
              id="mem-filter-status"
              className={css.nativeSelect}
              value={filters.status}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'all' || value === 'active' || value === 'paused') {
                  onUpdateFilters({ status: value })
                }
              }}
            >
              <option value="all">{t('memory.layer.all')}</option>
              <option value="active">{t('memory.filter.status.active')}</option>
              <option value="paused">{t('memory.filter.status.paused')}</option>
            </select>
          </div>

          <button
            type="button"
            className={css.filterCheckRow}
            onClick={() => { onUpdateFilters({ includeArchived: !filters.includeArchived }) }}
          >
            <span className={css.checkBox} data-checked={filters.includeArchived || undefined}>
              {filters.includeArchived && <MemoryIcon name="check" size={11} strokeWidth={2.4} />}
            </span>
            <span className={css.filterRowName}>{t('memory.filter.status.archived')}</span>
          </button>

          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-filter-asof">{t('memory.filter.asOf')}</label>
            <input
              id="mem-filter-asof"
              type="datetime-local"
              className={css.inspEditInput}
              aria-label={t('memory.filter.asOf')}
              value={toLocalDateTimeInput(filters.asOf)}
              onChange={(e) => {
                const raw = e.target.value
                if (raw.length === 0) {
                  onUpdateFilters({ asOf: undefined })
                  return
                }
                const parsed = new Date(raw)
                if (!Number.isNaN(parsed.getTime())) onUpdateFilters({ asOf: parsed.toISOString() })
              }}
            />
          </div>

          <div className={css.popoverFoot}>
            <span>{t('memory.filter.matching', { count: itemCount })}</span>
          </div>
        </MenuSurface>,
        document.body,
      )}

      {displayOpen && createPortal(
        <MenuSurface
          ref={displayPopRef}
          role="dialog"
          aria-label={t('memory.toolbar.display')}
          className={css.popoverSurface}
          style={{ top: displayPos.top, left: displayPos.left, width: 236 }}
        >
          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-sort-select">{t('memory.display.sort')}</label>
            <select
              id="mem-sort-select"
              className={css.nativeSelect}
              value={filters.sortBy}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'updated' || value === 'title' || value === 'connections') {
                  onUpdateFilters({ sortBy: value })
                }
              }}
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
              value={filters.groupBy}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'date' || value === 'type' || value === 'scope' || value === 'none') {
                  onUpdateFilters({ groupBy: value })
                }
              }}
            >
              <option value="date">{t('memory.display.group.date')}</option>
              <option value="type">{t('memory.display.group.type')}</option>
              <option value="scope">{t('memory.display.group.scope')}</option>
              <option value="none">{t('memory.display.group.none')}</option>
            </select>
          </div>
        </MenuSurface>,
        document.body,
      )}
    </header>
  )
}
