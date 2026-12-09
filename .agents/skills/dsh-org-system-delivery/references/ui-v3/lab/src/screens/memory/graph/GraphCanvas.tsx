/**
 * Thin React Graph Canvas Host (`GraphCanvas.tsx`).
 * Mounts the imperative GraphController (zero per-frame React state updates!),
 * floating Global/Local + Zoom controls, right-click Context Menu, and Hover Tooltip.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type {
  GraphEdgeData,
  GraphNodeData,
  MemoryDataset,
} from '../state/memoryStore.ts'
import { graphStore, useGraphStore } from '../state/graphStore.ts'
import { hasActiveFilters, selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import {
  GraphController,
  type GraphContextTarget,
  type GraphHoverTarget,
} from './GraphController.ts'
import { GraphControls } from './GraphControls.tsx'
import { GraphContextMenu } from './GraphContextMenu.tsx'
import css from '../components/workspace.module.css'

export interface GraphCanvasProps {
  readonly dataset: MemoryDataset
  readonly nodes: readonly GraphNodeData[]
  readonly edges: readonly GraphEdgeData[]
  readonly matchedIds: ReadonlySet<string>
}

export function GraphCanvas({ dataset, nodes, edges, matchedIds }: GraphCanvasProps) {
  const t = useT()
  const sel = useSelectionStore((s) => s)
  const graph = useGraphStore((s) => s)

  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ctrlRef = useRef<GraphController | null>(null)
  const lastCmdSeq = useRef(0)

  const [zoomPct, setZoomPct] = useState(100)
  const [hover, setHover] = useState<GraphHoverTarget | null>(null)
  const [ctxTarget, setCtxTarget] = useState<GraphContextTarget | null>(null)

  const tRef = useRef(t)
  tRef.current = t

  const kindLabel = useCallback((kind: string): string => tRef.current(`memory.kind.${kind}`), [])
  const scopeLabel = useCallback((layer: string): string => {
    return tRef.current(layer === 'global' ? 'memory.layer.personal' : `memory.layer.${layer}`)
  }, [])

  // Instantiate imperative GraphController once
  useEffect(() => {
    const canvas = canvasRef.current
    const host = hostRef.current
    if (!canvas || !host) return

    const ctrl = new GraphController(canvas, host, {
      onSelectNode: (id, multiToggle) => {
        if (multiToggle) selectionStore.toggleMultiNode(id)
        else selectionStore.selectNode(id, true)
      },
      onSelectMultiple: (ids) => { selectionStore.selectMultiple(ids) },
      onSelectEdge: (id) => { selectionStore.selectEdge(id) },
      onSelectCommunity: (id) => { selectionStore.selectCommunity(id) },
      onClearSelection: () => { selectionStore.clearSelection(false) },
      onEnterLocal: (nodeId, globalCam) => {
        selectionStore.selectNode(nodeId, true)
        graphStore.enterLocal(nodeId, globalCam)
      },
      onHoverChange: setHover,
      onContextMenu: setCtxTarget,
      onZoomPercentChange: setZoomPct,
      onCameraIdle: (sc, snap) => { graphStore.saveCamera(sc, snap) },
      kindLabel,
      scopeLabel,
    })
    ctrlRef.current = ctrl
    return () => {
      ctrl.destroy()
      ctrlRef.current = null
    }
  }, [kindLabel, scopeLabel])

  const selectedIds = useMemo(() => {
    if (sel.selection.kind === 'node') return new Set([sel.selection.id])
    if (sel.selection.kind === 'multi') return new Set(sel.selection.ids)
    return new Set<string>()
  }, [sel.selection])

  const selectedEdgeId = sel.selection.kind === 'edge' ? sel.selection.id : null

  // Push declarative data/selection/appearance updates into imperative controller
  useEffect(() => {
    ctrlRef.current?.sync({
      nodes,
      edges,
      communities: dataset.communities,
      scope: graph.scope,
      localFocusId: graph.localFocusId,
      localHops: graph.localHops,
      savedCamera: graph.scope === 'global' ? graph.savedGlobalCamera : graph.savedLocalCamera,
      selectedIds,
      selectedEdgeId,
      matchedIds,
      appearance: graph.appearance,
      physics: graph.physics,
    })
  }, [
    nodes,
    edges,
    dataset.communities,
    graph.scope,
    graph.localFocusId,
    graph.localHops,
    graph.savedGlobalCamera,
    graph.savedLocalCamera,
    graph.appearance,
    graph.physics,
    selectedIds,
    selectedEdgeId,
    matchedIds,
  ])

  // Handle imperative camera / simulation commands
  useEffect(() => {
    const cmd = graph.command
    if (!cmd || cmd.seq === lastCmdSeq.current) return
    lastCmdSeq.current = cmd.seq
    const ctrl = ctrlRef.current
    if (!ctrl) return
    if (cmd.kind === 'focus-node' && cmd.nodeId) ctrl.focusNode(cmd.nodeId)
    else if (cmd.kind === 'fit') ctrl.fitToCanvas(true)
    else if (cmd.kind === 'zoom-by') ctrl.zoomBy(cmd.factor ?? 1.2)
    else if (cmd.kind === 'reheat') ctrl.reheat()
  }, [graph.command])

  const fallbackFocusId = sel.selection.kind === 'node'
    ? sel.selection.id
    : nodes[0]?.id ?? null

  const filtering = hasActiveFilters(sel)

  return (
    <div ref={hostRef} className={css.graphStage}>
      <canvas
        ref={canvasRef}
        className={css.graphCanvas}
        role="img"
        aria-label={t('memory.view.graph')}
      />

      {nodes.length === 0 && (
        <div
          className={css.emptyCenter}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'auto' }}
        >
          <span className={css.emptyIcon}><LucideIcon name="network" size={28} /></span>
          <h2 className={css.emptyTitle}>
            {filtering ? t('memory.empty.filteredTitle') : t('memory.empty.allTitle')}
          </h2>
          <p className={css.emptyBody}>
            {filtering ? t('memory.empty.filteredBody') : t('memory.empty.allBody')}
          </p>
          {filtering && (
            <button
              type="button"
              className={css.actionBtn}
              onClick={() => { selectionStore.resetFilters() }}
            >
              {t('memory.empty.clearFilters')}
            </button>
          )}
        </div>
      )}

      <GraphControls
        nodeCount={nodes.length}
        edgeCount={edges.length}
        zoomPct={zoomPct}
        fallbackFocusId={fallbackFocusId}
        getCurrentCamera={() => ctrlRef.current?.getCameraSnapshot()}
        onZoomOut={() => { ctrlRef.current?.zoomBy(0.78) }}
        onZoomIn={() => { ctrlRef.current?.zoomBy(1.28) }}
        onFit={() => { ctrlRef.current?.fitToCanvas(true) }}
      />

      {hover && (
        <div
          className={css.hoverTip}
          style={{
            left: Math.min((hostRef.current?.clientWidth ?? 800) - 292, Math.max(12, hover.x + 14)),
            top: Math.min((hostRef.current?.clientHeight ?? 600) - 72, Math.max(12, hover.y - 14)),
          }}
        >
          <span className={css.hoverTipTitle}>{hover.title}</span>
          <span className={css.hoverTipMeta}>{hover.subtitle}</span>
        </div>
      )}

      <GraphContextMenu
        target={ctxTarget}
        dataset={dataset}
        getCamera={() => ctrlRef.current?.getCameraSnapshot()}
        onClose={() => { setCtxTarget(null) }}
      />
    </div>
  )
}
