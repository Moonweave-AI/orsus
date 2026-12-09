/**
 * Single 56px Memory List Row (`MemoryListItem.tsx`).
 * Section 07 (Linear + Raycast): icon + title + single-line summary + quiet time.
 * Zero colorful type badges; hover reveals quick actions; multi-select reveals checkbox.
 */
import type { MouseEvent } from 'react'
import { Tooltip } from '../../../ds/index.ts'
import { useLang, useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { GraphNodeData } from '../state/memoryStore.ts'
import css from './workspace.module.css'

export interface MemoryListItemProps {
  readonly item: GraphNodeData
  readonly selected: boolean
  readonly multiMode: boolean
  readonly onSelect: (multiToggle: boolean) => void
  readonly onToggleCheck: () => void
  readonly onFocusInGraph: () => void
  readonly onTogglePin: () => void
  readonly onContextMenu: (e: MouseEvent) => void
}

function formatCompactTime(ts: number, lang: 'en' | 'zh'): string {
  const d = new Date(ts)
  const now = new Date()
  const diffDay = Math.floor((now.setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86_400_000)
  if (diffDay <= 1) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return d.toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' })
}

export function MemoryListItem({
  item,
  selected,
  multiMode,
  onSelect,
  onToggleCheck,
  onFocusInGraph,
  onTogglePin,
  onContextMenu,
}: MemoryListItemProps) {
  const t = useT()
  const lang = useLang()

  return (
    <div
      role="option"
      tabIndex={0}
      aria-selected={selected}
      data-selected={selected || undefined}
      className={css.listRow}
      onClick={(e) => { onSelect(e.metaKey || e.ctrlKey || e.shiftKey) }}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onSelect(e.metaKey || e.ctrlKey || e.shiftKey)
        } else if (e.key === ' ') {
          e.preventDefault()
          onToggleCheck()
        }
      }}
    >
      <span
        className={css.rowLead}
        onClick={(e) => {
          e.stopPropagation()
          onToggleCheck()
        }}
        title={t(`memory.kind.${item.objectType}`)}
      >
        {multiMode ? (
          <span className={css.checkBox} data-checked={selected || undefined}>
            {selected && <LucideIcon name="check" size={11} strokeWidth={2.5} />}
          </span>
        ) : (
          <LucideIcon name={item.icon} size={16} />
        )}
      </span>

      <div className={css.rowBody}>
        <div className={css.rowTitleLine}>
          <span className={css.rowTitle}>{item.title}</span>
          {item.pinned && (
            <span className={css.rowPin} aria-label={t('memory.status.pinned')}>
              <LucideIcon name="pin" size={12} />
            </span>
          )}
        </div>
        <span className={css.rowSummary}>{item.summary}</span>
      </div>

      <div className={css.rowTrail}>
        <span className={css.rowTime}>{formatCompactTime(item.updatedAt, lang)}</span>
        <div className={css.rowActions} onClick={(e) => { e.stopPropagation() }}>
          <Tooltip label={t('memory.inspector.showInGraph')}>
            <button
              type="button"
              className={css.iconBtnSm}
              aria-label={t('memory.inspector.showInGraph')}
              onClick={onFocusInGraph}
            >
              <LucideIcon name="network" size={14} />
            </button>
          </Tooltip>
          <Tooltip label={item.pinned ? t('memory.action.unpin') : t('memory.action.pin')}>
            <button
              type="button"
              className={css.iconBtnSm}
              aria-label={item.pinned ? t('memory.action.unpin') : t('memory.action.pin')}
              onClick={onTogglePin}
            >
              <LucideIcon name="pin" size={14} />
            </button>
          </Tooltip>
          <Tooltip label={t('memory.toolbar.more')}>
            <button
              type="button"
              className={css.iconBtnSm}
              aria-label={t('memory.toolbar.more')}
              onClick={onContextMenu}
            >
              <LucideIcon name="more-horizontal" size={14} />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
