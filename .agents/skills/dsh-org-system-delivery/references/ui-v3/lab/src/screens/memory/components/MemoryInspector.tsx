/**
 * Resizable Right Contextual Inspector Shell (`MemoryInspector.tsx`).
 * Section 02 & 05.2: Default closed until selection; 320px default (resizable 280-400px);
 * converts to floating drawer under 1120px without squeezing the Graph.
 */
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip, toast } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { MemoryDataset } from '../state/memoryStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import { NodeInspector } from './NodeInspector.tsx'
import { EdgeInspector } from './EdgeInspector.tsx'
import { CommunityInspector } from './CommunityInspector.tsx'
import { SelectionInspector } from './SelectionInspector.tsx'
import css from './workspace.module.css'

export interface MemoryInspectorProps {
  readonly dataset: MemoryDataset
  readonly visibleNodeCount: number
  readonly visibleEdgeCount: number
}

export function MemoryInspector({
  dataset,
  visibleNodeCount,
  visibleEdgeCount,
}: MemoryInspectorProps) {
  const t = useT()
  const open = useSelectionStore((s) => s.inspectorOpen)
  const width = useSelectionStore((s) => s.inspectorWidth)
  const selection = useSelectionStore((s) => s.selection)
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const moreRef = useRef<HTMLButtonElement>(null)

  if (!open) return null

  const startResize = (e: React.PointerEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const onMove = (ev: PointerEvent): void => {
      selectionStore.setInspectorWidth(startW + (startX - ev.clientX))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const selectedNode = selection.kind === 'node' ? dataset.nodeById.get(selection.id) : undefined
  const selectedEdge = selection.kind === 'edge' ? dataset.edgeById.get(selection.id) : undefined
  const selectedComm = selection.kind === 'community' ? dataset.communityById.get(selection.id) : undefined

  const headerTitle = selectedNode
    ? (selectedNode.isMemory ? t('memory.inspector.details') : t('memory.inspector.entityDetails'))
    : selectedEdge
      ? t('memory.inspector.edgeDetails')
      : selectedComm
        ? t('memory.inspector.communityDetails')
        : selection.kind === 'multi'
          ? t('memory.inspector.selectionDetails', { n: selection.ids.length })
          : t('memory.inspector.overviewTitle')

  return (
    <>
      <div
        className={css.inspectorBackdrop}
        aria-hidden="true"
        onClick={() => { selectionStore.setInspectorOpen(false) }}
      />
      <aside
        className={css.inspector}
        style={{ width }}
        aria-label={headerTitle}
      >
        <div
          className={css.resizeHandle}
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startResize}
        />

        <header className={css.inspectorHead}>
          <h2 className={css.inspectorHeadTitle}>{headerTitle}</h2>
          <div className={css.inspectorHeadActions}>
            {selectedNode?.recordId && (
              <Tooltip label={t('memory.toolbar.more')}>
                <button
                  ref={moreRef}
                  type="button"
                  className={css.iconBtnSm}
                  aria-label={t('memory.toolbar.more')}
                  onClick={() => {
                    if (menuPos) {
                      setMenuPos(null)
                    } else if (moreRef.current) {
                      const r = moreRef.current.getBoundingClientRect()
                      setMenuPos({ x: Math.max(12, r.right - 196), y: r.bottom + 6 })
                    }
                  }}
                >
                  <LucideIcon name="more-horizontal" size={16} />
                </button>
              </Tooltip>
            )}
            <Tooltip label={t('memory.action.close')}>
              <button
                type="button"
                className={css.iconBtnSm}
                aria-label={t('memory.action.close')}
                onClick={() => { selectionStore.setInspectorOpen(false) }}
              >
                <LucideIcon name="x" size={16} />
              </button>
            </Tooltip>
          </div>
        </header>

        {selectedNode ? (
          <NodeInspector node={selectedNode} dataset={dataset} />
        ) : selectedEdge ? (
          <EdgeInspector edge={selectedEdge} dataset={dataset} />
        ) : selectedComm ? (
          <CommunityInspector community={selectedComm} dataset={dataset} />
        ) : selection.kind === 'multi' ? (
          <SelectionInspector ids={selection.ids} dataset={dataset} />
        ) : (
          <div className={css.inspectorScroll}>
            <p className={css.inspBody} style={{ color: 'var(--mem-secondary)' }}>
              {t('memory.inspector.overviewBody')}
            </p>
            <section className={css.inspSection}>
              <dl className={css.propList}>
                <div className={css.propRow}>
                  <dt className={css.propKey}>{t('memory.inspector.prop.nodes')}</dt>
                  <dd className={`${css.propVal} ${css.propMono}`}>{visibleNodeCount.toLocaleString()}</dd>
                </div>
                <div className={css.propRow}>
                  <dt className={css.propKey}>{t('memory.inspector.prop.connections')}</dt>
                  <dd className={`${css.propVal} ${css.propMono}`}>{visibleEdgeCount.toLocaleString()}</dd>
                </div>
              </dl>
            </section>
            <section className={css.inspSection}>
              <div className={css.inspSectionHead}>
                <h3 className={css.inspSectionTitle}>{t('memory.nav.collections')}</h3>
                <span className={css.inspSectionCount}>{dataset.communities.length}</span>
              </div>
              <div className={css.connList}>
                {dataset.communities.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={css.connRow}
                    onClick={() => { selectionStore.selectCommunity(c.id) }}
                  >
                    <span className={css.connName}>
                      <LucideIcon name="folder" size={14} />
                      <span className={css.connNameText}>{c.label}</span>
                    </span>
                    <span className={css.connRel}>{c.nodeIds.length}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}
      </aside>

      {menuPos && selectedNode?.recordId && createPortal(
        <div
          role="menu"
          data-memory-workspace=""
          className={css.contextMenu}
          style={{ top: menuPos.y, left: menuPos.x }}
          onPointerDown={(e) => { e.stopPropagation() }}
        >
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              void actions.memoryStudio.togglePin(selectedNode.recordId!)
              setMenuPos(null)
            }}
          >
            <LucideIcon name="pin" size={14} />
            <span>{selectedNode.pinned ? t('memory.graph.ctx.unpin') : t('memory.graph.ctx.pin')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              void actions.memoryStudio.togglePause(selectedNode.recordId!)
              setMenuPos(null)
            }}
          >
            <LucideIcon name={selectedNode.paused ? 'play' : 'pause'} size={14} />
            <span>{selectedNode.paused ? t('memory.graph.ctx.resume') : t('memory.graph.ctx.pause')}</span>
          </button>
          <div className={css.menuSep} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={`${css.menuItem} ${css.menuItemDanger}`}
            onClick={() => {
              void actions.memoryStudio.archiveMemory(selectedNode.recordId!).then(() => {
                toast({ title: t('memory.toast.archived'), tone: 'info' })
              })
              selectionStore.clearSelection(true)
              setMenuPos(null)
            }}
          >
            <LucideIcon name="archive" size={14} />
            <span>{t('memory.graph.ctx.archive')}</span>
          </button>
        </div>,
        document.body,
      )}
    </>
  )
}
