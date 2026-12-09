/**
 * Raycast-style Memory Command Palette (`MemoryCommandPalette.tsx`).
 * Unified ⌘K search across memories, entities, and quick actions.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon, type LucideIconName } from '../design/icons.tsx'
import type { MemoryDataset } from '../state/memoryStore.ts'
import { graphStore } from '../state/graphStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

interface PaletteItem {
  readonly id: string
  readonly group: 'memories' | 'entities' | 'actions'
  readonly icon: LucideIconName
  readonly title: string
  readonly sub?: string | undefined
  readonly run: () => void
}

export function MemoryCommandPalette({ dataset }: { dataset: MemoryDataset }) {
  const t = useT()
  const open = useSelectionStore((s) => s.paletteOpen)
  const view = useSelectionStore((s) => s.view)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActive(0)
      requestAnimationFrame(() => { inputRef.current?.focus() })
    }
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase()
    const out: PaletteItem[] = []

    // Memories
    let memCount = 0
    for (const m of dataset.memories) {
      if (q && !m.title.toLowerCase().includes(q) && !m.summary.toLowerCase().includes(q)) continue
      out.push({
        id: m.id,
        group: 'memories',
        icon: m.icon,
        title: m.title,
        sub: t(`memory.kind.${m.objectType}`),
        run: () => {
          selectionStore.selectNode(m.id, true)
          if (view === 'graph') graphStore.focusNode(m.id)
          selectionStore.setPaletteOpen(false)
        },
      })
      memCount++
      if (memCount >= 8) break
    }

    // Entities
    let entCount = 0
    for (const n of dataset.nodes) {
      if (n.isMemory) continue
      if (q && !n.title.toLowerCase().includes(q) && !n.summary.toLowerCase().includes(q)) continue
      out.push({
        id: n.id,
        group: 'entities',
        icon: n.icon,
        title: n.title,
        sub: t(`memory.kind.${n.objectType}`),
        run: () => {
          selectionStore.selectNode(n.id, true)
          selectionStore.setView('graph')
          graphStore.focusNode(n.id)
          selectionStore.setPaletteOpen(false)
        },
      })
      entCount++
      if (entCount >= 6) break
    }

    // Actions
    const actionsList: PaletteItem[] = [
      {
        id: 'act-new',
        group: 'actions',
        icon: 'plus',
        title: t('memory.toolbar.newMemory'),
        run: () => { selectionStore.setPaletteOpen(false); selectionStore.setCreateOpen(true) },
      },
      {
        id: 'act-toggle-view',
        group: 'actions',
        icon: view === 'graph' ? 'list' : 'network',
        title: view === 'graph' ? t('memory.view.list') : t('memory.view.graph'),
        run: () => { selectionStore.setView(view === 'graph' ? 'list' : 'graph'); selectionStore.setPaletteOpen(false) },
      },
      {
        id: 'act-settings',
        group: 'actions',
        icon: 'settings',
        title: t('memory.nav.settings'),
        run: () => { selectionStore.setPaletteOpen(false); selectionStore.setSettingsOpen(true) },
      },
    ]
    for (const a of actionsList) {
      if (!q || a.title.toLowerCase().includes(q)) out.push(a)
    }

    return out
  }, [dataset, query, view, t])

  useEffect(() => { setActive(0) }, [query])

  if (!open) return null

  const close = (): void => { selectionStore.setPaletteOpen(false) }

  let lastGroup: PaletteItem['group'] | null = null

  return createPortal(
    <div
      className={css.paletteScrim}
      data-memory-workspace=""
      onPointerDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      <div
        className={css.paletteBox}
        role="dialog"
        aria-modal="true"
        aria-label={t('memory.nav.search')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); close(); return }
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); return }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); return }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (items[active]) {
              items[active]!.run()
            } else if (query.trim()) {
              selectionStore.setSearch(query.trim())
              close()
            }
          }
        }}
      >
        <div className={css.paletteInputRow}>
          <LucideIcon name="search" size={16} />
          <input
            ref={inputRef}
            className={css.paletteInput}
            value={query}
            onChange={(e) => { setQuery(e.target.value) }}
            placeholder={t('memory.palette.placeholder')}
            aria-label={t('memory.nav.search')}
          />
          <button type="button" className={css.iconBtnSm} aria-label={t('memory.action.close')} onClick={close}>
            <LucideIcon name="x" size={14} />
          </button>
        </div>

        <div className={css.paletteList} role="listbox">
          {items.length === 0 ? (
            <div className={css.emptyCenter} style={{ padding: 24 }}>
              <p className={css.emptyBody}>{t('memory.palette.empty', { q: query })}</p>
            </div>
          ) : (
            items.map((item, idx) => {
              const showGroup = item.group !== lastGroup
              lastGroup = item.group
              return (
                <div key={item.id}>
                  {showGroup && <div className={css.paletteSection}>{t(`memory.palette.section.${item.group}`)}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === active}
                    data-active={idx === active || undefined}
                    className={css.paletteRow}
                    onMouseMove={() => { if (active !== idx) setActive(idx) }}
                    onClick={item.run}
                  >
                    <LucideIcon name={item.icon} size={15} />
                    <span className={css.navLabel}>{item.title}</span>
                    {item.sub && <span className={css.navCount}>{item.sub}</span>}
                  </button>
                </div>
              )
            })
          )}
        </div>

        <div className={css.paletteFoot}>
          <span>↑↓ {t('memory.palette.hintNav')}</span>
          <span>↵ {t('memory.palette.hintSelect')}</span>
          <span>Esc {t('memory.palette.hintClose')}</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
