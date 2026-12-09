/**
 * Live-updating Filter Popover (`MemoryFilterPopover.tsx`).
 * Section 06.2: Memory types with live counts, Scope selector, Relationship selector, and Reset —
 * updates List and Graph immediately without an Apply button.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon, iconForObjectKind } from '../design/icons.tsx'
import type { MemoryCategory, MemoryLayer, MemoryRelationKind } from '../state/memoryStore.ts'
import { hasActiveFilters, selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

const MEMORY_TYPES: readonly MemoryCategory[] = ['knowledge', 'preference', 'episode', 'procedure']
const SCOPES: readonly ('all' | MemoryLayer)[] = ['all', 'global', 'space', 'project', 'agent', 'session']
const RELATIONS: readonly ('all' | MemoryRelationKind)[] = ['all', 'semantic', 'causal', 'temporal', 'source']

export interface MemoryFilterPopoverProps {
  readonly open: boolean
  readonly anchorEl: HTMLElement | null
  readonly onClose: () => void
  readonly typeCounts: Readonly<Record<MemoryCategory, number>>
}

export function MemoryFilterPopover({
  open,
  anchorEl,
  onClose,
  typeCounts,
}: MemoryFilterPopoverProps) {
  const t = useT()
  const sel = useSelectionStore((s) => s)
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 56, left: 0 })

  useLayoutEffect(() => {
    if (!open || !anchorEl) return
    const r = anchorEl.getBoundingClientRect()
    const width = 284
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, r.right - width))
    const top = Math.min(window.innerHeight - 340, r.bottom + 6)
    setPos({ top: Math.max(12, top), left })
  }, [open, anchorEl])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target as Node | null
      if (popRef.current?.contains(target) || anchorEl?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, anchorEl, onClose])

  if (!open) return null

  const scopeLabel = (s: 'all' | MemoryLayer): string => {
    if (s === 'all') return t('memory.filter.allScopes')
    if (s === 'global') return t('memory.layer.personal')
    return t(`memory.layer.${s}`)
  }

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={t('memory.filter.title')}
      data-memory-workspace=""
      className={css.popover}
      style={{ top: pos.top, left: pos.left, width: 284 }}
    >
      <div className={css.popoverHead}>
        <h3 className={css.popoverTitle}>{t('memory.filter.title')}</h3>
        {hasActiveFilters(sel) && (
          <button
            type="button"
            className={css.popoverLinkBtn}
            onClick={() => { selectionStore.resetFilters() }}
          >
            {t('memory.filter.reset')}
          </button>
        )}
      </div>

      <div className={css.filterSection}>
        <span className={css.filterLabel}>{t('memory.filter.type')}</span>
        {MEMORY_TYPES.map((cat) => {
          const checked = sel.selectedTypes.includes(cat)
          return (
            <button
              key={cat}
              type="button"
              role="checkbox"
              aria-checked={checked}
              className={css.filterCheckRow}
              onClick={() => { selectionStore.toggleType(cat) }}
            >
              <span className={css.checkBox} data-checked={checked || undefined}>
                {checked && <LucideIcon name="check" size={11} strokeWidth={2.5} />}
              </span>
              <LucideIcon name={iconForObjectKind(cat)} size={14} />
              <span className={css.filterRowName}>{t(`memory.kind.${cat}`)}</span>
              <span className={css.filterRowCount}>{typeCounts[cat].toLocaleString()}</span>
            </button>
          )
        })}
      </div>

      <div className={css.filterSection}>
        <label className={css.filterLabel} htmlFor="mem-filter-scope">{t('memory.filter.scope')}</label>
        <select
          id="mem-filter-scope"
          className={css.nativeSelect}
          value={sel.scopeFilter}
          onChange={(e) => { selectionStore.setScopeFilter(e.target.value as 'all' | MemoryLayer) }}
        >
          {SCOPES.map((sc) => (
            <option key={sc} value={sc}>{scopeLabel(sc)}</option>
          ))}
        </select>
      </div>

      <div className={css.filterSection}>
        <label className={css.filterLabel} htmlFor="mem-filter-rel">{t('memory.filter.relation')}</label>
        <select
          id="mem-filter-rel"
          className={css.nativeSelect}
          value={sel.relationFilter}
          onChange={(e) => { selectionStore.setRelationFilter(e.target.value as 'all' | MemoryRelationKind) }}
        >
          {RELATIONS.map((rel) => (
            <option key={rel} value={rel}>
              {rel === 'all' ? t('memory.filter.allRelations') : t(`memory.rel.${rel}`)}
            </option>
          ))}
        </select>
      </div>

      <div className={css.popoverFoot}>
        <span>{t('memory.filter.selectedTypes', { n: sel.selectedTypes.length })}</span>
        <span>{t('memory.filter.live')}</span>
      </div>
    </div>,
    document.body,
  )
}
