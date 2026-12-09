/**
 * Memory Workspace (`MemoryWorkspace.tsx`).
 * Top-level Workspace + Contextual Inspector workbench:
 * - Left collapsible 216px -> 48px MemorySidebar (auto-collapses first on narrow screens)
 * - Center 48px single-row MemoryToolbar + List / Graph stage wrapped in StateGate
 * - Right resizable 320px (280-400px) MemoryInspector (default closed until selection)
 * - Unified ⌘K MemoryCommandPalette, Settings dialog, and New Memory dialog
 */
import { useEffect, useMemo } from 'react'
import { SkeletonRows } from '../../../ds/index.ts'
import { StateGate } from '../../../app/StateGate.tsx'
import { clearForcedState } from '../../../app/screenState.tsx'
import type { ScreenProps } from '../../../app/registry.ts'
import { useLang, useT } from '../../../i18n/index.ts'
import '../design/tokens.css'
import '../design/typography.css'
import { LucideIcon } from '../design/icons.tsx'
import { useMemoryDataset } from '../state/memoryStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import { graphStore, useGraphStore } from '../state/graphStore.ts'
import { deriveFilteredView } from '../state/filteredData.ts'
import { MemorySidebar } from './MemorySidebar.tsx'
import { MemoryToolbar } from './MemoryToolbar.tsx'
import { MemoryList } from './MemoryList.tsx'
import { MemoryInspector } from './MemoryInspector.tsx'
import { MemoryCommandPalette } from './MemoryCommandPalette.tsx'
import { MemorySettingsDialog } from './MemorySettingsDialog.tsx'
import { MemoryCreateDialog } from './MemoryCreateDialog.tsx'
import { GraphCanvas } from '../graph/GraphCanvas.tsx'
import css from './workspace.module.css'

export function MemoryWorkspace({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const sel = useSelectionStore((s) => s)
  const graph = useGraphStore((s) => s)
  const dataset = useMemoryDataset(sel.datasetScale, lang)

  // Sync URL query parameters on route mount/update
  useEffect(() => {
    selectionStore.applyRouteQuery(query, params['id'])
  }, [query, params])

  // Auto-collapse left sidebar first on narrower screens before squeezing Graph
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1080px)')
    const sync = (): void => {
      if (mq.matches) selectionStore.setSidebarCollapsed(true)
    }
    sync()
    mq.addEventListener('change', sync)
    return () => { mq.removeEventListener('change', sync) }
  }, [])

  // Workspace keyboard shortcuts: ⌘K (Memory search), ] (Inspector), Escape (exit fullscreen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        selectionStore.setPaletteOpen(!selectionStore.getState().paletteOpen)
        return
      }
      const tag = (document.activeElement?.tagName ?? '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      if (e.key === ']') {
        e.preventDefault()
        selectionStore.toggleInspector()
      } else if (e.key === 'Escape' && graphStore.getState().fullscreen) {
        e.preventDefault()
        graphStore.setFullscreen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [])

  const filtered = useMemo(
    () => deriveFilteredView(dataset, sel, graph),
    [dataset, sel, graph],
  )

  const pinnedCount = useMemo(
    () => dataset.memories.filter((m) => m.pinned).length,
    [dataset.memories],
  )
  const agentSharedCount = useMemo(
    () => dataset.memories.filter((m) => m.scopeLayer === 'agent' || m.scopeLayer === 'space').length,
    [dataset.memories],
  )

  const toolbarTitle = useMemo(() => {
    if (sel.section === 'all') return t('memory.nav.all')
    if (sel.section === 'pinned') return t('memory.nav.pinned')
    if (sel.section === 'review') return t('memory.nav.review')
    if (sel.section === 'agent-shared') return t('memory.nav.agentShared')
    if (sel.section.startsWith('comm:')) {
      const cid = sel.section.slice(5)
      return dataset.communityById.get(cid)?.label ?? t('memory.nav.collections')
    }
    return t('memory.nav.all')
  }, [sel.section, dataset.communityById, t])

  const toolbarCount = sel.section === 'review'
    ? dataset.conflicts.length
    : sel.view === 'list'
      ? filtered.listMemories.length
      : filtered.graphNodes.length

  return (
    <div
      data-memory-workspace=""
      data-fullscreen={graph.fullscreen || undefined}
      className={css.workspace}
    >
      <MemorySidebar
        allCount={dataset.memories.length}
        pinnedCount={pinnedCount}
        reviewCount={dataset.conflicts.length}
        agentSharedCount={agentSharedCount}
        communities={dataset.communities}
      />

      <div className={css.main}>
        <MemoryToolbar
          title={toolbarTitle}
          itemCount={toolbarCount}
          typeCounts={filtered.typeCounts}
          exportMemories={filtered.listMemories}
        />

        <div className={css.stage} key={sel.section === 'review' ? 'review' : sel.view}>
          <StateGate
            isEmpty={dataset.nodes.length === 0}
            skeleton={
              <div style={{ padding: '20px 24px', maxWidth: 920, width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
                <SkeletonRows rows={8} label={t('common.loading')} />
              </div>
            }
            empty={
              <div className={css.emptyCenter}>
                <span className={css.emptyIcon}><LucideIcon name="brain-circuit" size={28} /></span>
                <h2 className={css.emptyTitle}>{t('memory.empty.allTitle')}</h2>
                <p className={css.emptyBody}>{t('memory.empty.allBody')}</p>
                <button
                  type="button"
                  className={`${css.actionBtn} ${css.actionBtnAccent}`}
                  onClick={() => { selectionStore.setCreateOpen(true) }}
                >
                  <LucideIcon name="plus" size={14} />
                  <span>{t('memory.toolbar.newMemory')}</span>
                </button>
              </div>
            }
            onRetry={clearForcedState}
            onReload={clearForcedState}
            onKeepMine={clearForcedState}
          >
            {sel.section === 'review' || sel.view === 'list' ? (
              <MemoryList items={filtered.listMemories} conflicts={dataset.conflicts} />
            ) : (
              <GraphCanvas
                dataset={dataset}
                nodes={filtered.graphNodes}
                edges={filtered.graphEdges}
                matchedIds={filtered.matchedIds}
              />
            )}
          </StateGate>
        </div>
      </div>

      <MemoryInspector
        dataset={dataset}
        visibleNodeCount={filtered.graphNodes.length}
        visibleEdgeCount={filtered.graphEdges.length}
      />

      <MemoryCommandPalette dataset={dataset} />
      <MemorySettingsDialog />
      <MemoryCreateDialog />
    </div>
  )
}
