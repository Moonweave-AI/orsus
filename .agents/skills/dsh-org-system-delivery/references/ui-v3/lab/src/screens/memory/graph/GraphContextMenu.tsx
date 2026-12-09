/**
 * Graph Right-Click Context Menu (`GraphContextMenu.tsx`).
 * Surfaces low-frequency node/edge actions (Explore local, Expand neighbors, Pin, Pause, Archive)
 * cleanly on demand without crowding the canvas.
 */
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { toast } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { actions } from '../../../store/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { MemoryDataset } from '../state/memoryStore.ts'
import { graphStore, type CameraSnapshot } from '../state/graphStore.ts'
import { selectionStore } from '../state/selectionStore.ts'
import type { GraphContextTarget } from './GraphController.ts'
import css from '../components/workspace.module.css'

export interface GraphContextMenuProps {
  readonly target: GraphContextTarget | null
  readonly dataset: MemoryDataset
  readonly getCamera: () => CameraSnapshot | undefined
  readonly onClose: () => void
}

export function GraphContextMenu({ target, dataset, getCamera, onClose }: GraphContextMenuProps) {
  const t = useT()

  useEffect(() => {
    if (!target) return
    const onDown = (): void => { onClose() }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose() }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [target, onClose])

  if (!target) return null

  const x = Math.max(8, Math.min(window.innerWidth - 216, target.clientX))
  const y = Math.max(8, Math.min(window.innerHeight - 240, target.clientY))

  if (target.kind === 'edge') {
    const edge = dataset.edgeById.get(target.id)
    if (!edge) return null
    return createPortal(
      <div
        role="menu"
        data-memory-workspace=""
        className={css.contextMenu}
        style={{ top: y, left: x }}
        onPointerDown={(e) => { e.stopPropagation() }}
      >
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => { selectionStore.selectEdge(edge.id); onClose() }}
        >
          <LucideIcon name="panel-right" size={14} />
          <span>{t('memory.graph.ctx.inspect')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => { selectionStore.selectMultiple([edge.source, edge.target]); onClose() }}
        >
          <LucideIcon name="git-branch" size={14} />
          <span>{t('memory.graph.ctx.selectEndpoints')}</span>
        </button>
      </div>,
      document.body,
    )
  }

  const node = dataset.nodeById.get(target.id)
  if (!node) return null

  const neighbors = (dataset.adjacency.get(node.id) ?? []).map((x) => x.neighborId)

  return createPortal(
    <div
      role="menu"
      data-memory-workspace=""
      className={css.contextMenu}
      style={{ top: y, left: x }}
      onPointerDown={(e) => { e.stopPropagation() }}
    >
      <button
        type="button"
        role="menuitem"
        className={css.menuItem}
        onClick={() => {
          selectionStore.selectNode(node.id, true)
          onClose()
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
          selectionStore.selectNode(node.id, true)
          graphStore.enterLocal(node.id, getCamera())
          onClose()
        }}
      >
        <LucideIcon name="crosshair" size={14} />
        <span>{t('memory.graph.ctx.focusLocal')}</span>
      </button>
      {neighbors.length > 0 && (
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => {
            if (graphStore.getState().scope !== 'local') {
              graphStore.enterLocal(node.id, getCamera())
            }
            graphStore.expandNodeNeighbors(node.id, neighbors)
            onClose()
          }}
        >
          <LucideIcon name="expand" size={14} />
          <span>{t('memory.graph.ctx.expand')}</span>
        </button>
      )}
      {node.recordId && (
        <>
          <div className={css.menuSep} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              void actions.memoryStudio.togglePin(node.recordId!)
              onClose()
            }}
          >
            <LucideIcon name="pin" size={14} />
            <span>{node.pinned ? t('memory.graph.ctx.unpin') : t('memory.graph.ctx.pin')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              void actions.memoryStudio.togglePause(node.recordId!)
              onClose()
            }}
          >
            <LucideIcon name={node.paused ? 'play' : 'pause'} size={14} />
            <span>{node.paused ? t('memory.graph.ctx.resume') : t('memory.graph.ctx.pause')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={`${css.menuItem} ${css.menuItemDanger}`}
            onClick={() => {
              void actions.memoryStudio.archiveMemory(node.recordId!).then(() => {
                toast({ title: t('memory.toast.archived'), tone: 'info' })
              })
              selectionStore.clearSelection(true)
              onClose()
            }}
          >
            <LucideIcon name="archive" size={14} />
            <span>{t('memory.graph.ctx.archive')}</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  )
}
