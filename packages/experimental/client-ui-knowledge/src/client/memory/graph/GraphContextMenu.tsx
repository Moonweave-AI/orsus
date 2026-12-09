/**
 * Right-click Graph Context Menu rendered inside the shared translucent {@link MenuSurface}.
 */

import { useEffect } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import type { CameraSnapshot, MemoryWorkspaceModel } from '../state/model.ts'
import type { GraphContextTarget } from './GraphController.ts'
import css from '../components/MemoryWorkspace.module.css'

/** Props for {@link GraphContextMenu}. */
export interface GraphContextMenuProps {
  readonly t: KnowledgeTranslate
  readonly target: GraphContextTarget | null
  readonly model: MemoryWorkspaceModel
  readonly getCamera: () => CameraSnapshot | undefined
  readonly onInspectNode: (nodeId: string) => void
  readonly onInspectEdge: (edgeId: string) => void
  readonly onSelectEndpoints: (ids: readonly string[]) => void
  readonly onFocusLocal: (nodeId: string, cam?: CameraSnapshot) => void
  readonly onExpandNeighbors: (nodeId: string, neighborIds: readonly string[], cam?: CameraSnapshot) => void
  readonly onInvalidateEdge?: ((edgeId: string) => void) | undefined
  readonly onClose: () => void
}

/**
 * Render an on-demand context menu for right-clicked graph nodes or edges.
 * @param props - context target, model lookup, and graph actions.
 * @returns portaled MenuSurface or null when closed.
 */
export function GraphContextMenu({
  t,
  target,
  model,
  getCamera,
  onInspectNode,
  onInspectEdge,
  onSelectEndpoints,
  onFocusLocal,
  onExpandNeighbors,
  onInvalidateEdge,
  onClose,
}: GraphContextMenuProps): ReactElement | null {
  useEffect(() => {
    if (target === null) return
    const onDown = (): void => { onClose() }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [target, onClose])

  if (target === null) return null

  const x = Math.max(8, Math.min((typeof window !== 'undefined' ? window.innerWidth : 1024) - 216, target.clientX))
  const y = Math.max(8, Math.min((typeof window !== 'undefined' ? window.innerHeight : 768) - 220, target.clientY))

  if (target.kind === 'edge') {
    const edge = model.edgeById.get(target.id)
    if (edge === undefined) return null
    return createPortal(
      <MenuSurface
        role="menu"
        aria-label={t('memory.graph.ctx.inspect')}
        className={css.contextMenuSurface}
        style={{ top: y, left: x }}
        onPointerDown={(e) => { e.stopPropagation() }}
      >
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => { onInspectEdge(edge.id); onClose() }}
        >
          <MemoryIcon name="panel-right" size={14} />
          <span>{t('memory.graph.ctx.inspect')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => { onSelectEndpoints([edge.source, edge.target]); onClose() }}
        >
          <MemoryIcon name="git-branch" size={14} />
          <span>{t('memory.graph.ctx.selectEndpoints')}</span>
        </button>
        {edge.active && onInvalidateEdge !== undefined && (
          <>
            <div className={css.menuSep} role="separator" />
            <button
              type="button"
              role="menuitem"
              className={`${css.menuItem} ${css.menuItemDanger}`}
              onClick={() => { onInvalidateEdge(edge.id); onClose() }}
            >
              <MemoryIcon name="archive" size={14} />
              <span>{t('memory.graph.ctx.invalidateEdge')}</span>
            </button>
          </>
        )}
      </MenuSurface>,
      document.body,
    )
  }

  const node = model.nodeById.get(target.id)
  if (node === undefined) return null
  const neighbors = (model.adjacency.get(node.id) ?? []).map(link => link.neighborId)

  return createPortal(
    <MenuSurface
      role="menu"
      aria-label={t('memory.graph.ctx.inspect')}
      className={css.contextMenuSurface}
      style={{ top: y, left: x }}
      onPointerDown={(e) => { e.stopPropagation() }}
    >
      <button
        type="button"
        role="menuitem"
        className={css.menuItem}
        onClick={() => { onInspectNode(node.id); onClose() }}
      >
        <MemoryIcon name="panel-right" size={14} />
        <span>{t('memory.graph.ctx.inspect')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={css.menuItem}
        onClick={() => { onFocusLocal(node.id, getCamera()); onClose() }}
      >
        <MemoryIcon name="crosshair" size={14} />
        <span>{t('memory.graph.ctx.focusLocal')}</span>
      </button>
      {neighbors.length > 0 && (
        <button
          type="button"
          role="menuitem"
          className={css.menuItem}
          onClick={() => { onExpandNeighbors(node.id, neighbors, getCamera()); onClose() }}
        >
          <MemoryIcon name="expand" size={14} />
          <span>{t('memory.graph.ctx.expand')}</span>
        </button>
      )}
    </MenuSurface>,
    document.body,
  )
}
