/**
 * Thin React host for the imperative Canvas 2D Knowledge Graph.
 * Zero per-frame React state updates; mounts {@link GraphController}, floating {@link GraphControls},
 * hover tooltip, and {@link GraphContextMenu}.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import type {
  CameraSnapshot,
  GraphAppearancePrefs,
  GraphPhysicsPrefs,
  GraphScopeMode,
  MemoryGraphEdge,
  MemoryGraphNode,
  MemoryWorkspaceModel,
} from '../state/model.ts'
import {
  GraphController,
  type GraphContextTarget,
  type GraphHoverTarget,
} from './GraphController.ts'
import { GraphControls } from './GraphControls.tsx'
import { GraphContextMenu } from './GraphContextMenu.tsx'
import css from '../components/MemoryWorkspace.module.css'

/** Imperative command dispatched from Workspace or Settings to the Canvas controller. */
export interface GraphCommand {
  readonly seq: number
  readonly kind: 'focus-node' | 'fit' | 'reheat'
  readonly nodeId?: string | undefined
}

/** Props for {@link GraphCanvas}. */
export interface GraphCanvasProps {
  readonly t: KnowledgeTranslate
  readonly model: MemoryWorkspaceModel
  readonly nodes: readonly MemoryGraphNode[]
  readonly edges: readonly MemoryGraphEdge[]
  readonly scope: GraphScopeMode
  readonly localFocusId: string | null
  readonly localHops: 1 | 2 | 3
  readonly fullscreen: boolean
  readonly savedCamera: CameraSnapshot | null
  readonly selectedNodeIds: ReadonlySet<string>
  readonly selectedEdgeId: string | null
  readonly matchedNodeIds: ReadonlySet<string>
  readonly highlightedEdgeIds: ReadonlySet<string>
  readonly appearance: GraphAppearancePrefs
  readonly physics: GraphPhysicsPrefs
  readonly filtering: boolean
  readonly command: GraphCommand | null
  readonly timeTravelOpen: boolean
  readonly timeTravelTimestamps: readonly string[]
  readonly timeTravelIndex: number
  readonly onSelectNode: (id: string, multiToggle: boolean) => void
  readonly onSelectMultipleNodes: (ids: readonly string[]) => void
  readonly onSelectEdge: (id: string) => void
  readonly onSelectCommunity: (id: string) => void
  readonly onClearSelection: () => void
  readonly onSetScope: (scope: GraphScopeMode, focusId: string | null, cam?: CameraSnapshot) => void
  readonly onReturnGlobal: () => void
  readonly onSetLocalHops: (hops: 1 | 2 | 3) => void
  readonly onExpandNeighbors: (nodeId: string, neighborIds: readonly string[], cam?: CameraSnapshot) => void
  readonly onSaveCamera: (scope: GraphScopeMode, snap: CameraSnapshot) => void
  readonly onToggleFullscreen: () => void
  readonly onToggleTimeTravel: () => void
  readonly onChangeTimeTravelIndex: (index: number) => void
  readonly onJumpLiveTime: () => void
  readonly onClearFilters: () => void
  readonly onInvalidateEdge?: ((edgeId: string) => void) | undefined
}

const ENTITY_TYPE_KEYS: Readonly<Record<string, KnowledgeKey>> = {
  person: 'memory.entityType.person',
  agent: 'memory.entityType.agent',
  project: 'memory.entityType.project',
  document: 'memory.entityType.document',
  technology: 'memory.entityType.technology',
  concept: 'memory.entityType.concept',
}

const LAYER_KEYS: Readonly<Record<string, KnowledgeKey>> = {
  global: 'memory.layer.global',
  space: 'memory.layer.space',
  project: 'memory.layer.project',
  agent: 'memory.layer.agent',
  session: 'memory.layer.session',
}

/**
 * Render the interactive Knowledge Graph stage with Canvas 2D force physics and semantic zoom.
 * @param props - filtered graph data, selection state, preferences, and callbacks.
 * @returns interactive graph stage element.
 */
export function GraphCanvas({
  t,
  model,
  nodes,
  edges,
  scope,
  localFocusId,
  localHops,
  fullscreen,
  savedCamera,
  selectedNodeIds,
  selectedEdgeId,
  matchedNodeIds,
  highlightedEdgeIds,
  appearance,
  physics,
  filtering,
  command,
  timeTravelOpen,
  timeTravelTimestamps,
  timeTravelIndex,
  onSelectNode,
  onSelectMultipleNodes,
  onSelectEdge,
  onSelectCommunity,
  onClearSelection,
  onSetScope,
  onReturnGlobal,
  onSetLocalHops,
  onExpandNeighbors,
  onSaveCamera,
  onToggleFullscreen,
  onToggleTimeTravel,
  onChangeTimeTravelIndex,
  onJumpLiveTime,
  onClearFilters,
  onInvalidateEdge,
}: GraphCanvasProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ctrlRef = useRef<GraphController | null>(null)
  const lastCmdSeq = useRef(0)

  const [zoomPct, setZoomPct] = useState(100)
  const [hover, setHover] = useState<GraphHoverTarget | null>(null)
  const [ctxTarget, setCtxTarget] = useState<GraphContextTarget | null>(null)

  const cbRef = useRef({
    t,
    onSelectNode,
    onSelectMultipleNodes,
    onSelectEdge,
    onSelectCommunity,
    onClearSelection,
    onSetScope,
    onSaveCamera,
  })
  cbRef.current = {
    t,
    onSelectNode,
    onSelectMultipleNodes,
    onSelectEdge,
    onSelectCommunity,
    onClearSelection,
    onSetScope,
    onSaveCamera,
  }

  const kindLabel = useCallback((kind: string): string => {
    const key = ENTITY_TYPE_KEYS[kind.toLowerCase()] ?? 'memory.entityType.concept'
    return cbRef.current.t(key)
  }, [])

  const scopeLabel = useCallback((layer: string): string => {
    const key = LAYER_KEYS[layer] ?? 'memory.layer.space'
    return cbRef.current.t(key)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const host = hostRef.current
    if (canvas === null || host === null) return
    const ctrl = new GraphController(canvas, host, {
      onSelectNode: (id, multi) => { cbRef.current.onSelectNode(id, multi) },
      onSelectMultiple: (ids) => { cbRef.current.onSelectMultipleNodes(ids) },
      onSelectEdge: (id) => { cbRef.current.onSelectEdge(id) },
      onSelectCommunity: (id) => { cbRef.current.onSelectCommunity(id) },
      onClearSelection: () => { cbRef.current.onClearSelection() },
      onEnterLocal: (nodeId, globalCam) => {
        cbRef.current.onSelectNode(nodeId, false)
        cbRef.current.onSetScope('local', nodeId, globalCam)
      },
      onHoverChange: setHover,
      onContextMenu: setCtxTarget,
      onZoomPercentChange: setZoomPct,
      onCameraIdle: (sc, snap) => { cbRef.current.onSaveCamera(sc, snap) },
      kindLabel,
      scopeLabel,
    })
    ctrlRef.current = ctrl
    return () => {
      ctrl.destroy()
      ctrlRef.current = null
    }
  }, [kindLabel, scopeLabel])

  useEffect(() => {
    ctrlRef.current?.sync({
      nodes,
      edges,
      communities: model.communities,
      scope,
      localFocusId,
      localHops,
      savedCamera,
      selectedIds: selectedNodeIds,
      selectedEdgeId,
      matchedIds: matchedNodeIds,
      highlightedEdgeIds,
      appearance,
      physics,
    })
  }, [
    nodes,
    edges,
    model.communities,
    scope,
    localFocusId,
    localHops,
    savedCamera,
    selectedNodeIds,
    selectedEdgeId,
    matchedNodeIds,
    highlightedEdgeIds,
    appearance,
    physics,
  ])

  useEffect(() => {
    if (command === null || command.seq === lastCmdSeq.current) return
    lastCmdSeq.current = command.seq
    const ctrl = ctrlRef.current
    if (ctrl === null) return
    if (command.kind === 'focus-node' && command.nodeId !== undefined) ctrl.focusNode(command.nodeId)
    else if (command.kind === 'fit') ctrl.fitToCanvas(true)
    else if (command.kind === 'reheat') ctrl.reheat()
  }, [command])

  const fallbackFocusId = [...selectedNodeIds][0] ?? nodes[0]?.id ?? null

  return (
    <div ref={hostRef} className={css.graphStage} data-memory-graph-stage="">
      <canvas
        ref={canvasRef}
        className={css.graphCanvas}
        role="img"
        aria-label={t('memory.aria.graph')}
      />

      {nodes.length === 0 && (
        <div className={css.emptyCenter} style={{ position: 'absolute', inset: 0 }}>
          <span className={css.emptyIcon}><MemoryIcon name="network" size={28} /></span>
          <h2 className={css.emptyTitle}>
            {filtering ? t('memory.list.emptyFilteredTitle') : t('memory.aria.graph')}
          </h2>
          <p className={css.emptyBody}>
            {filtering ? t('memory.list.emptyFilteredBody') : t('memory.graph.empty')}
          </p>
          {filtering && (
            <button type="button" className={css.actionBtn} onClick={onClearFilters}>
              {t('memory.list.clearFilters')}
            </button>
          )}
        </div>
      )}

      <GraphControls
        t={t}
        scope={scope}
        localFocusId={localFocusId}
        localHops={localHops}
        fullscreen={fullscreen}
        nodeCount={nodes.length}
        edgeCount={edges.length}
        zoomPct={zoomPct}
        fallbackFocusId={fallbackFocusId}
        timeTravelOpen={timeTravelOpen}
        timeTravelTimestamps={timeTravelTimestamps}
        timeTravelIndex={timeTravelIndex}
        getCurrentCamera={() => ctrlRef.current?.getCameraSnapshot()}
        onSetScope={onSetScope}
        onReturnGlobal={onReturnGlobal}
        onSetLocalHops={onSetLocalHops}
        onZoomOut={() => { ctrlRef.current?.zoomBy(0.78) }}
        onZoomIn={() => { ctrlRef.current?.zoomBy(1.28) }}
        onFit={() => { ctrlRef.current?.fitToCanvas(true) }}
        onToggleFullscreen={onToggleFullscreen}
        onToggleTimeTravel={onToggleTimeTravel}
        onChangeTimeTravelIndex={onChangeTimeTravelIndex}
        onJumpLiveTime={onJumpLiveTime}
      />

      {hover !== null && (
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
        t={t}
        target={ctxTarget}
        model={model}
        getCamera={() => ctrlRef.current?.getCameraSnapshot()}
        onInspectNode={(id) => { onSelectNode(id, false) }}
        onInspectEdge={onSelectEdge}
        onSelectEndpoints={onSelectMultipleNodes}
        onFocusLocal={(nodeId, cam) => {
          onSelectNode(nodeId, false)
          onSetScope('local', nodeId, cam)
        }}
        onExpandNeighbors={onExpandNeighbors}
        onInvalidateEdge={onInvalidateEdge}
        onClose={() => { setCtxTarget(null) }}
      />
    </div>
  )
}
