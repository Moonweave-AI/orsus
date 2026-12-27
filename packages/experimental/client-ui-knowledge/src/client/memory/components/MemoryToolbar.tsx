/** Heading of the memory list with its count, the filter and display choices and the switch for the details panel. */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, Tooltip, isComposingKey, Button, IconButton, Input, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerKind, MemoryExplorerLayer } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import {
  hasActiveWorkspaceFilters,
  type MemoryWorkspaceFilters,
} from '../state/model.ts'
import { toLocalDateTimeInput } from '../state/local-time.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryToolbar}. */
export interface MemoryToolbarProps {
  readonly t: KnowledgeTranslate
  readonly title: string
  readonly itemCount?: number | undefined
  /** Older memories are not loaded yet, so the count is a lower bound. */
  readonly more?: boolean | undefined
  readonly filters: MemoryWorkspaceFilters
  readonly inspectorOpen: boolean
  readonly kindCounts: Readonly<Record<MemoryExplorerKind, number>>
  readonly layerCounts: Readonly<Record<MemoryExplorerLayer, number>>
  readonly onUpdateFilters: (patch: Partial<MemoryWorkspaceFilters>) => void
  readonly onResetFilters: () => void
  readonly onToggleInspector: () => void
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

function FilterCheckRow({ checked, label, count, onToggle }: {
  readonly checked: boolean
  readonly label: string
  readonly count: number
  readonly onToggle: () => void
}): ReactElement {
  return (
    <button type="button" className={css.filterCheckRow} onClick={onToggle}>
      <span className={css.checkBox} data-checked={checked || undefined}>
        {checked && <MemoryIcon name="check" size={12} />}
      </span>
      <span className={css.filterRowName}>{label}</span>
      <span className={css.filterRowCount}>{count}</span>
    </button>
  )
}

/**
 * Render the heading row of the memory list; filter and display open as small panels.
 * @param props - view state, filter counts, and action callbacks.
 * @returns toolbar header element.
 */
export function MemoryToolbar({
  t,
  title,
  itemCount,
  more = false,
  filters,
  inspectorOpen,
  kindCounts,
  layerCounts,
  onUpdateFilters,
  onResetFilters,
  onToggleInspector,
}: MemoryToolbarProps): ReactElement {
  const filtering = hasActiveWorkspaceFilters(filters)
  const isSpecialSection = filters.section === 'review'
    || filters.section === 'sources'
    || filters.section === 'procedures'

  const [filterOpen, setFilterOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)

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
      // A select's option list is portalled outside the popover that owns it.
      if (e.target instanceof Element && e.target.closest('[role="listbox"]') !== null) return
      if (filterOpen && !filterPopRef.current?.contains(target) && !filterBtnRef.current?.contains(target)) {
        setFilterOpen(false)
      }
      if (displayOpen && !displayPopRef.current?.contains(target) && !displayBtnRef.current?.contains(target)) {
        setDisplayOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !isComposingKey(e) && !e.defaultPrevented) {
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

  return (
    <header className={css.toolbar}>
      <div className={css.toolbarLeft}>
        <h1 className={css.toolbarTitle}>{title}</h1>
        {itemCount !== undefined && <span className={css.toolbarCount}>{itemCount.toLocaleString()}{more && '+'}</span>}
      </div>

      <div className={css.toolbarRight}>
        {!isSpecialSection && (
          <Tooltip label={t('memory.toolbar.filter')} side="bottom" portal>
            <Button
              ref={filterBtnRef}
              size="sm"
              variant="ghost"
              data-active={filterOpen || filtering || undefined}
              aria-label={t('memory.toolbar.filter')}
              aria-haspopup="dialog"
              aria-expanded={filterOpen}
              icon={<MemoryIcon name="filter" size={14} />}
              onClick={() => { setFilterOpen(o => !o); setDisplayOpen(false) }}
            >
              <span className={css.toolBtnLabel}>{t('memory.toolbar.filter')}</span>
              {filtering && <span className={css.activeDot} aria-hidden="true" />}
            </Button>
          </Tooltip>
        )}

        {!isSpecialSection && filters.section !== 'entities' && filters.section !== 'models' && (
          <Tooltip label={t('memory.toolbar.display')} side="bottom" portal>
            <Button
              ref={displayBtnRef}
              size="sm"
              variant="ghost"
              data-active={displayOpen || undefined}
              aria-label={t('memory.toolbar.display')}
              aria-haspopup="dialog"
              aria-expanded={displayOpen}
              icon={<MemoryIcon name="arrow-up-down" size={14} />}
              onClick={() => { setDisplayOpen(o => !o); setFilterOpen(false) }}
            >
              <span className={css.toolBtnLabel}>{t('memory.toolbar.display')}</span>
            </Button>
          </Tooltip>
        )}

        <IconButton
          icon={memoryGlyph('panel-right')}
          label={t('memory.toolbar.inspector')}
          kbd="]"
          pressed={inspectorOpen}
          onClick={onToggleInspector}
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
              <Button size="xs" variant="ghost" onClick={onResetFilters}>
                {t('memory.filter.clear')}
              </Button>
            )}
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.type')}</span>
            {ALL_KINDS.map(({ kind, key }) => {
              const checked = filters.kinds.includes(kind)
              return (
                <FilterCheckRow key={kind} checked={checked} label={t(key)} count={kindCounts[kind]}
                  onToggle={() => { toggleKind(kind) }} />
              )
            })}
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.scope')}</span>
            {ALL_LAYERS.map(({ layer, key }) => {
              const checked = filters.layers.includes(layer)
              return (
                <FilterCheckRow key={layer} checked={checked} label={t(key)} count={layerCounts[layer]}
                  onToggle={() => { toggleLayer(layer) }} />
              )
            })}
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.trust')}</span>
            <kit.SelectMenu
              size="sm"
              triggerWidth="full"
              ariaLabel={t('memory.filter.trust')}
              value={filters.trust}
              options={[
                { id: 'all', label: t('memory.layer.all') },
                { id: 'verified', label: t('memory.trust.verified') },
                { id: 'internal', label: t('memory.trust.internal') },
                { id: 'untrusted', label: t('memory.trust.untrusted') },
              ]}
              onChange={(value) => { onUpdateFilters({ trust: value }) }}
            />
          </div>

          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.filter.status')}</span>
            <kit.SelectMenu
              size="sm"
              triggerWidth="full"
              ariaLabel={t('memory.filter.status')}
              value={filters.status}
              options={[
                { id: 'all', label: t('memory.layer.all') },
                { id: 'active', label: t('memory.filter.status.active') },
                { id: 'paused', label: t('memory.filter.status.paused') },
              ]}
              onChange={(value) => { onUpdateFilters({ status: value }) }}
            />
          </div>

          <button
            type="button"
            className={css.filterCheckRow}
            onClick={() => { onUpdateFilters({ includeArchived: !filters.includeArchived }) }}
          >
            <span className={css.checkBox} data-checked={filters.includeArchived || undefined}>
              {filters.includeArchived && <MemoryIcon name="check" size={12} />}
            </span>
            <span className={css.filterRowName}>{t('memory.filter.status.archived')}</span>
          </button>

          <div className={css.filterSection}>
            <label className={css.filterLabel} htmlFor="mem-filter-asof">{t('memory.filter.asOf')}</label>
            <Input
              id="mem-filter-asof"
              type="datetime-local"
              className={css.fieldFull}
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
            <span className={css.filterLabel}>{t('memory.display.sort')}</span>
            <kit.SelectMenu
              size="sm"
              triggerWidth="full"
              ariaLabel={t('memory.display.sort')}
              value={filters.sortBy}
              options={[
                { id: 'updated', label: t('memory.display.sort.updated') },
                { id: 'title', label: t('memory.display.sort.title') },
                { id: 'connections', label: t('memory.display.sort.connections') },
              ]}
              onChange={(value) => { onUpdateFilters({ sortBy: value }) }}
            />
          </div>
          <div className={css.filterSection}>
            <span className={css.filterLabel}>{t('memory.display.group')}</span>
            <kit.SelectMenu
              size="sm"
              triggerWidth="full"
              ariaLabel={t('memory.display.group')}
              value={filters.groupBy}
              options={[
                { id: 'date', label: t('memory.display.group.date') },
                { id: 'type', label: t('memory.display.group.type') },
                { id: 'scope', label: t('memory.display.group.scope') },
                { id: 'none', label: t('memory.display.group.none') },
              ]}
              onChange={(value) => { onUpdateFilters({ groupBy: value }) }}
            />
          </div>
        </MenuSurface>,
        document.body,
      )}
    </header>
  )
}
