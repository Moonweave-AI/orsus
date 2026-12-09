/**
 * Imperative Graph Canvas Controller (`GraphController.ts`).
 *
 * Orchestrates ForceSimulation, GraphViewport, SemanticZoomManager, LabelLayoutEngine,
 * EdgeRenderer, NodeRenderer, pointer/wheel/marquee/drag/hit-test events, and zero-waste
 * on-demand RAF rendering completely outside React state (zero per-frame setState!).
 */
import { MOTION } from '../design/motion.ts'
import type {
  CommunityData,
  GraphEdgeData,
  GraphNodeData,
} from '../state/memoryStore.ts'
import type {
  CameraSnapshot,
  GraphAppearancePrefs,
  GraphPhysicsPrefs,
  GraphScope,
} from '../state/graphStore.ts'
import { ForceSimulation, type SimEdgeInput, type SimNodeInput } from './ForceSimulation.ts'
import { GraphViewport } from './GraphViewport.ts'
import { computeGlobalLod, computeScreenRadius, type LodLevel } from './SemanticZoomManager.ts'
import {
  LabelLayoutEngine,
  type PlacedCommunityLabel,
  type ScreenRect,
} from './LabelLayoutEngine.ts'
import { drawEdgeLabels, drawEdges, hitTestEdge, type EdgeThemePalette } from './EdgeRenderer.ts'
import { drawLabels, drawNodes, type NodeThemePalette } from './NodeRenderer.ts'

export interface GraphHoverTarget {
  readonly kind: 'node' | 'edge'
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly x: number
  readonly y: number
}

export interface GraphContextTarget {
  readonly kind: 'node' | 'edge'
  readonly id: string
  readonly clientX: number
  readonly clientY: number
}

export interface GraphPerfTelemetry {
  readonly nodeCount: number
  readonly edgeCount: number
  readonly fps: number
  readonly renderMs: number
  readonly labelLayoutMs: number
  readonly simSleeping: boolean
  readonly simAlpha: number
  readonly zoom: number
  readonly lodLevel: LodLevel
  readonly visibleNodeLabels: number
  readonly visibleEdgeLabels: number
  readonly overlapCount: number
}

declare global {
  interface Window {
    __memoryPerf?: GraphPerfTelemetry
  }
}

export interface GraphControllerCallbacks {
  readonly onSelectNode: (id: string, multiToggle: boolean) => void
  readonly onSelectMultiple: (ids: readonly string[]) => void
  readonly onSelectEdge: (id: string) => void
  readonly onSelectCommunity: (id: string) => void
  readonly onClearSelection: () => void
  readonly onEnterLocal: (nodeId: string, globalCamera: CameraSnapshot) => void
  readonly onHoverChange: (target: GraphHoverTarget | null) => void
  readonly onContextMenu: (target: GraphContextTarget | null) => void
  readonly onZoomPercentChange: (pct: number) => void
  readonly onCameraIdle: (scope: GraphScope, snap: CameraSnapshot) => void
  readonly kindLabel: (kind: string) => string
  readonly scopeLabel: (layer: string) => string
}

export interface GraphSyncInput {
  readonly nodes: readonly GraphNodeData[]
  readonly edges: readonly GraphEdgeData[]
  readonly communities: readonly CommunityData[]
  readonly scope: GraphScope
  readonly localFocusId: string | null
  readonly localHops: 1 | 2 | 3
  readonly savedCamera: CameraSnapshot | null
  readonly selectedIds: ReadonlySet<string>
  readonly selectedEdgeId: string | null
  readonly matchedIds: ReadonlySet<string>
  readonly appearance: GraphAppearancePrefs
  readonly physics: GraphPhysicsPrefs
}

export class GraphController {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly hostEl: HTMLElement
  private readonly cb: GraphControllerCallbacks

  private readonly sim = new ForceSimulation()
  private readonly viewport = new GraphViewport()
  private readonly labels = new LabelLayoutEngine()

  private nodes: readonly GraphNodeData[] = []
  private edges: readonly GraphEdgeData[] = []
  private communities: readonly CommunityData[] = []
  private scope: GraphScope = 'global'
  private localFocusId: string | null = null
  private selectedIds: ReadonlySet<string> = new Set()
  private selectedEdgeId: string | null = null
  private matchedIds: ReadonlySet<string> = new Set()
  private appearance: GraphAppearancePrefs = { colorMode: 'community', nodeScale: 'degree', edgeOpacity: 0.72 }

  private hoverNodeId: string | null = null
  private hoverEdgeId: string | null = null
  private hoverNeighbors: Set<string> | null = null
  private lastCommunityLabels: readonly PlacedCommunityLabel[] = []
  private lastTopologySig = ''
  private lastScaleKey = ''
  private lastZoomPct = 100

  // Pointer interaction state
  private dragNodeIdx = -1
  private dragMoved = false
  private panStart: { sx: number; sy: number; tx: number; ty: number; moved: boolean } | null = null
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null = null

  // RAF scheduling & theme observers
  private rafId = 0
  private dirty = true
  private destroyed = false
  private frameTimes: number[] = []
  private ro: ResizeObserver
  private themeObs: MutationObserver
  private nodePalette!: NodeThemePalette
  private edgePalette!: EdgeThemePalette

  constructor(canvas: HTMLCanvasElement, hostEl: HTMLElement, cb: GraphControllerCallbacks) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    this.canvas = canvas
    this.ctx = ctx
    this.hostEl = hostEl
    this.cb = cb

    this.refreshTheme()
    this.updateCanvasSize()

    this.ro = new ResizeObserver(() => {
      this.updateCanvasSize()
      this.requestFrame()
    })
    this.ro.observe(this.hostEl)

    this.themeObs = new MutationObserver(() => {
      this.refreshTheme()
      this.requestFrame()
    })
    this.themeObs.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })

    this.attachEvents()
    this.requestFrame()
  }

  private cssVar(name: string, fallback: string): string {
    const val = getComputedStyle(this.hostEl).getPropertyValue(name).trim()
    return val || fallback
  }

  private refreshTheme(): void {
    const dark = document.body.hasAttribute('data-ds-dark-theme')
    const accent = this.cssVar('--mem-accent', dark ? '#b6a0e3' : '#7458b8')
    this.nodePalette = {
      bg: this.cssVar('--mem-graph-bg', dark ? '#141416' : '#f6f6f8'),
      surface: this.cssVar('--mem-surface', dark ? '#222225' : '#ffffff'),
      neutralNode: this.cssVar('--mem-graph-node-neutral', dark ? '#9898a3' : '#6b6b76'),
      accent,
      border: this.cssVar('--mem-border', dark ? '#35353b' : '#e3e3e8'),
      textPrimary: this.cssVar('--mem-graph-label', dark ? '#e4e4e9' : '#27272a'),
      textSecondary: this.cssVar('--mem-graph-label-sub', dark ? '#8e8e98' : '#71717a'),
      labelHalo: this.cssVar('--mem-graph-label-halo', dark ? 'rgba(20, 20, 22, 0.88)' : 'rgba(246, 246, 248, 0.90)'),
      iconInk: this.cssVar('--mem-primary', dark ? '#ebebef' : '#18181b'),
      commColors: [
        this.cssVar('--mem-graph-comm-0', dark ? '#a695ce' : '#6f629c'),
        this.cssVar('--mem-graph-comm-1', dark ? '#82a4b8' : '#5a7a8c'),
        this.cssVar('--mem-graph-comm-2', dark ? '#7fa89a' : '#5b7e72'),
        this.cssVar('--mem-graph-comm-3', dark ? '#b89f7d' : '#8c7658'),
        this.cssVar('--mem-graph-comm-4', dark ? '#a88ca8' : '#7b667c'),
      ],
    }
    this.edgePalette = {
      baseStroke: this.cssVar('--mem-graph-edge', dark ? 'rgba(235, 235, 239, 0.14)' : 'rgba(24, 24, 27, 0.15)'),
      dimStroke: dark ? 'rgba(235, 235, 239, 0.08)' : 'rgba(24, 24, 27, 0.08)',
      activeStroke: this.cssVar('--mem-graph-edge-hover', dark ? 'rgba(182, 160, 227, 0.78)' : 'rgba(116, 88, 184, 0.72)'),
      labelText: this.cssVar('--mem-graph-label-sub', dark ? '#8e8e98' : '#71717a'),
      labelActive: this.cssVar('--mem-primary', dark ? '#ebebef' : '#18181b'),
      labelBg: this.cssVar('--mem-graph-label-halo', dark ? 'rgba(20, 20, 22, 0.88)' : 'rgba(246, 246, 248, 0.92)'),
    }
  }

  private updateCanvasSize(): void {
    const rect = this.hostEl.getBoundingClientRect()
    const w = Math.max(120, Math.round(rect.width))
    const h = Math.max(120, Math.round(rect.height))
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    this.viewport.setSize(w, h, dpr)
    const targetW = Math.round(w * dpr)
    const targetH = Math.round(h * dpr)
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }
  }

  getCameraSnapshot(): CameraSnapshot {
    return this.viewport.getSnapshot()
  }

  /** Sync data, scope, selection, appearance, and physics WITHOUT triggering unwanted relayouts. */
  sync(input: GraphSyncInput): void {
    const prevScope = this.scope
    const prevFocus = this.localFocusId
    this.nodes = input.nodes
    this.edges = input.edges
    this.communities = input.communities
    this.scope = input.scope
    this.localFocusId = input.localFocusId
    this.selectedIds = input.selectedIds
    this.selectedEdgeId = input.selectedEdgeId
    this.matchedIds = input.matchedIds
    this.appearance = input.appearance
    this.sim.setParams(input.physics, false)

    // Topology signature: ONLY rebuild simulation when actual graph nodes/edges or scale change
    const scaleKey = `${input.nodes.length}:${input.nodes[0]?.id ?? ''}:${input.nodes[input.nodes.length - 1]?.id ?? ''}`
    const topoSig = `${input.scope}|${input.localFocusId ?? ''}|${input.localHops}|${scaleKey}|${input.edges.length}|${input.appearance.nodeScale}`

    if (topoSig !== this.lastTopologySig) {
      const majorDatasetSwitch = scaleKey !== this.lastScaleKey && input.scope === prevScope
      const scopeChanged = input.scope !== prevScope || (input.scope === 'local' && input.localFocusId !== prevFocus)
      const localExpanded = input.scope === 'local' && prevScope === 'local' && scaleKey !== this.lastScaleKey
      this.lastTopologySig = topoSig
      this.lastScaleKey = scaleKey

      const simNodes: SimNodeInput[] = input.nodes.map((n) => {
        const degR = input.appearance.nodeScale === 'uniform'
          ? 9
          : Math.min(18, 6.5 + Math.sqrt(Math.max(0, n.degree)) * 2.1 + (n.isMemory ? 0 : 1.8))
        return {
          id: n.id,
          radius: degR,
          mass: 1 + Math.min(3, n.degree * 0.12),
          communityIndex: n.communityIndex,
          degree: n.degree,
        }
      })
      const simEdges: SimEdgeInput[] = input.edges.map((e) => ({
        source: e.source,
        target: e.target,
        weight: e.weight,
      }))

      this.sim.setGraph(simNodes, simEdges, {
        preservePositions: !majorDatasetSwitch,
        scope: input.scope,
        prevScope,
        centerNodeId: input.scope === 'local' ? input.localFocusId : null,
      })

      if (scopeChanged && input.savedCamera) {
        this.viewport.animateTo(input.savedCamera, MOTION.scopeTransitionMs)
      } else if (scopeChanged || localExpanded || majorDatasetSwitch || this.viewport.tx === 0) {
        const bounds = this.sim.getBounds()
        if (bounds) {
          const pad = input.scope === 'local' ? 96 : 72
          const target = this.viewport.computeFit(bounds, pad, input.scope === 'local' ? 1.4 : 1.25)
          if (scopeChanged || localExpanded) this.viewport.animateTo(target, MOTION.scopeTransitionMs)
          else this.viewport.setSnapshot(target)
        }
      }
      this.notifyZoom()
    }

    this.requestFrame()
  }

  focusNode(nodeId: string): void {
    const idx = this.sim.idToIndex.get(nodeId)
    if (idx === undefined) return
    const targetZoom = Math.min(2.0, Math.max(1.25, this.viewport.zoom))
    const target = this.viewport.computeFocusPoint(this.sim.x[idx]!, this.sim.y[idx]!, targetZoom)
    this.viewport.animateTo(target, MOTION.cameraFocusMs)
    this.requestFrame()
  }

  fitToCanvas(animate = true): void {
    const bounds = this.sim.getBounds()
    if (!bounds) return
    const target = this.viewport.computeFit(bounds, 72, this.scope === 'local' ? 1.55 : 1.3)
    if (animate) this.viewport.animateTo(target, MOTION.scopeTransitionMs)
    else this.viewport.setSnapshot(target)
    this.notifyZoom()
    this.requestFrame()
  }

  zoomBy(factor: number): void {
    this.viewport.zoomAt(this.viewport.width * 0.5, this.viewport.height * 0.5, factor)
    this.notifyZoom()
    this.cb.onCameraIdle(this.scope, this.viewport.getSnapshot())
    this.requestFrame()
  }

  reheat(): void {
    this.sim.reheat(0.85)
    this.requestFrame()
  }

  private notifyZoom(): void {
    const pct = Math.round(this.viewport.zoom * 100)
    if (pct !== this.lastZoomPct) {
      this.lastZoomPct = pct
      this.cb.onZoomPercentChange(pct)
    }
  }

  private computeExclusionRects(): ScreenRect[] {
    const w = this.viewport.width
    const h = this.viewport.height
    return [
      { x: 0, y: 0, w: Math.min(310, w * 0.45), h: 56 }, // Top-left Global/Local pill
      { x: 0, y: h - 46, w: 200, h: 46 },                // Bottom-left telemetry
      { x: w - 240, y: h - 54, w: 240, h: 54 },          // Bottom-right zoom controls
    ]
  }

  private hitTestNode(sx: number, sy: number): number {
    const zoom = this.viewport.zoom
    let best = -1
    let bestD2 = Infinity
    for (let i = this.sim.n - 1; i >= 0; i--) {
      const nx = this.viewport.worldToScreenX(this.sim.x[i]!)
      const ny = this.viewport.worldToScreenY(this.sim.y[i]!)
      const sr = computeScreenRadius(this.sim.radius[i]!, zoom) + 5
      const dx = sx - nx
      const dy = sy - ny
      const d2 = dx * dx + dy * dy
      if (d2 <= sr * sr && d2 < bestD2) {
        bestD2 = d2
        best = i
      }
    }
    return best
  }

  private hitTestCommunityLabel(sx: number, sy: number): string | null {
    for (const c of this.lastCommunityLabels) {
      const r = c.rect
      if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
        return c.communityId
      }
    }
    return null
  }

  private computeHoverNeighbors(nodeId: string | null): Set<string> | null {
    if (!nodeId) return null
    const set = new Set<string>([nodeId])
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i]!
      if (e.source === nodeId) set.add(e.target)
      else if (e.target === nodeId) set.add(e.source)
    }
    return set
  }

  private localCoords(e: PointerEvent | WheelEvent | MouseEvent): { sx: number; sy: number } {
    const r = this.canvas.getBoundingClientRect()
    return { sx: e.clientX - r.left, sy: e.clientY - r.top }
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const { sx, sy } = this.localCoords(e)
    const intensity = e.ctrlKey ? 0.0085 : 0.0022
    const factor = Math.exp(-e.deltaY * intensity)
    this.viewport.zoomAt(sx, sy, factor)
    this.notifyZoom()
    this.cb.onCameraIdle(this.scope, this.viewport.getSnapshot())
    this.requestFrame()
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.cb.onContextMenu(null)
    if (e.button === 2) return
    const { sx, sy } = this.localCoords(e)
    this.canvas.setPointerCapture(e.pointerId)

    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      this.dragNodeIdx = hitNode
      this.dragMoved = false
      this.sim.startDrag(hitNode, this.viewport.screenToWorldX(sx), this.viewport.screenToWorldY(sy))
      this.requestFrame()
      return
    }

    if (e.shiftKey) {
      this.marquee = { x0: sx, y0: sy, x1: sx, y1: sy }
      this.requestFrame()
      return
    }

    this.panStart = { sx, sy, tx: this.viewport.tx, ty: this.viewport.ty, moved: false }
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    const { sx, sy } = this.localCoords(e)

    if (this.dragNodeIdx >= 0) {
      const wx = this.viewport.screenToWorldX(sx)
      const wy = this.viewport.screenToWorldY(sy)
      if (Math.hypot(wx - this.sim.x[this.dragNodeIdx]!, wy - this.sim.y[this.dragNodeIdx]!) > 2 / Math.max(0.2, this.viewport.zoom)) {
        this.dragMoved = true
      }
      this.sim.moveDrag(wx, wy)
      this.requestFrame()
      return
    }

    if (this.marquee) {
      this.marquee.x1 = sx
      this.marquee.y1 = sy
      this.requestFrame()
      return
    }

    if (this.panStart) {
      const dx = sx - this.panStart.sx
      const dy = sy - this.panStart.sy
      if (Math.hypot(dx, dy) > 3) this.panStart.moved = true
      this.viewport.setSnapshot({
        tx: this.panStart.tx + dx,
        ty: this.panStart.ty + dy,
        zoom: this.viewport.zoom,
      })
      this.requestFrame()
      return
    }

    // Idle hover hit-testing
    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      const node = this.nodes[hitNode]!
      if (this.hoverNodeId !== node.id || this.hoverEdgeId !== null) {
        this.hoverNodeId = node.id
        this.hoverEdgeId = null
        this.hoverNeighbors = this.computeHoverNeighbors(node.id)
        this.canvas.style.cursor = 'pointer'
        this.cb.onHoverChange({
          kind: 'node',
          id: node.id,
          title: node.title,
          subtitle: this.cb.kindLabel(node.objectType),
          x: sx,
          y: sy,
        })
        this.requestFrame()
      } else {
        this.cb.onHoverChange({
          kind: 'node',
          id: node.id,
          title: node.title,
          subtitle: this.cb.kindLabel(node.objectType),
          x: sx,
          y: sy,
        })
      }
      return
    }

    const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
    if (hitEdge) {
      const edge = this.edges.find((x) => x.id === hitEdge)
      if (edge && (this.hoverEdgeId !== edge.id || this.hoverNodeId !== null)) {
        this.hoverNodeId = null
        this.hoverNeighbors = null
        this.hoverEdgeId = edge.id
        this.canvas.style.cursor = 'pointer'
        this.cb.onHoverChange({
          kind: 'edge',
          id: edge.id,
          title: edge.predicate,
          subtitle: this.cb.kindLabel(edge.relationKind),
          x: sx,
          y: sy,
        })
        this.requestFrame()
      }
      return
    }

    const hitComm = this.hitTestCommunityLabel(sx, sy)
    this.canvas.style.cursor = hitComm ? 'pointer' : 'grab'
    if (this.hoverNodeId !== null || this.hoverEdgeId !== null) {
      this.hoverNodeId = null
      this.hoverEdgeId = null
      this.hoverNeighbors = null
      this.cb.onHoverChange(null)
      this.requestFrame()
    }
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    const { sx, sy } = this.localCoords(e)
    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId)
    }

    if (this.dragNodeIdx >= 0) {
      const idx = this.dragNodeIdx
      const moved = this.dragMoved
      this.dragNodeIdx = -1
      this.sim.endDrag()
      if (!moved) {
        const node = this.nodes[idx]
        if (node) this.cb.onSelectNode(node.id, e.shiftKey || e.metaKey || e.ctrlKey)
      }
      this.requestFrame()
      return
    }

    if (this.marquee) {
      const minX = Math.min(this.marquee.x0, this.marquee.x1)
      const maxX = Math.max(this.marquee.x0, this.marquee.x1)
      const minY = Math.min(this.marquee.y0, this.marquee.y1)
      const maxY = Math.max(this.marquee.y0, this.marquee.y1)
      this.marquee = null
      if (maxX - minX > 6 && maxY - minY > 6) {
        const hits: string[] = []
        for (let i = 0; i < this.sim.n; i++) {
          const nx = this.viewport.worldToScreenX(this.sim.x[i]!)
          const ny = this.viewport.worldToScreenY(this.sim.y[i]!)
          if (nx >= minX && nx <= maxX && ny >= minY && ny <= maxY) {
            hits.push(this.nodes[i]!.id)
          }
        }
        if (hits.length > 0) this.cb.onSelectMultiple(hits)
      }
      this.requestFrame()
      return
    }

    if (this.panStart) {
      const moved = this.panStart.moved
      this.panStart = null
      if (moved) {
        this.cb.onCameraIdle(this.scope, this.viewport.getSnapshot())
      } else {
        const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
        if (hitEdge) {
          this.cb.onSelectEdge(hitEdge)
        } else {
          const hitComm = this.hitTestCommunityLabel(sx, sy)
          if (hitComm) {
            this.cb.onSelectCommunity(hitComm)
          } else {
            this.cb.onClearSelection()
          }
        }
      }
    }
  }

  private readonly onDoubleClick = (e: MouseEvent): void => {
    const { sx, sy } = this.localCoords(e)
    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      const node = this.nodes[hitNode]!
      this.cb.onEnterLocal(node.id, this.viewport.getSnapshot())
    }
  }

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault()
    const { sx, sy } = this.localCoords(e)
    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      this.cb.onContextMenu({
        kind: 'node',
        id: this.nodes[hitNode]!.id,
        clientX: e.clientX,
        clientY: e.clientY,
      })
      return
    }
    const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
    if (hitEdge) {
      this.cb.onContextMenu({
        kind: 'edge',
        id: hitEdge,
        clientX: e.clientX,
        clientY: e.clientY,
      })
      return
    }
    this.cb.onContextMenu(null)
  }

  private readonly onPointerLeave = (): void => {
    if (this.hoverNodeId !== null || this.hoverEdgeId !== null) {
      this.hoverNodeId = null
      this.hoverEdgeId = null
      this.hoverNeighbors = null
      this.cb.onHoverChange(null)
      this.requestFrame()
    }
  }

  private attachEvents(): void {
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false })
    this.canvas.addEventListener('pointerdown', this.onPointerDown)
    this.canvas.addEventListener('pointermove', this.onPointerMove)
    this.canvas.addEventListener('pointerup', this.onPointerUp)
    this.canvas.addEventListener('pointerleave', this.onPointerLeave)
    this.canvas.addEventListener('dblclick', this.onDoubleClick)
    this.canvas.addEventListener('contextmenu', this.onContextMenu)
  }

  private requestFrame(): void {
    this.dirty = true
    if (this.rafId === 0 && !this.destroyed) {
      this.rafId = requestAnimationFrame(this.frame)
    }
  }

  private readonly frame = (nowMs: number): void => {
    this.rafId = 0
    if (this.destroyed) return

    const frameStart = performance.now()
    this.frameTimes.push(nowMs)
    while (this.frameTimes.length > 0 && nowMs - this.frameTimes[0]! > 1000) {
      this.frameTimes.shift()
    }

    // 1. Time-budgeted physics stepping (never stalls UI even at 10,000 nodes)
    let simActive = false
    if (!this.sim.sleeping || this.sim.draggingIndex >= 0) {
      const budgetStart = performance.now()
      const maxSteps = this.sim.n > 2000 ? 1 : 2
      for (let s = 0; s < maxSteps; s++) {
        simActive = this.sim.tick()
        if (!simActive || performance.now() - budgetStart > 9) break
      }
    }

    // 2. Smooth camera transition
    const camAnimating = this.viewport.step(nowMs)
    if (camAnimating) this.notifyZoom()

    // 3. Render Canvas 2D
    const ctx = this.ctx
    const W = this.viewport.width
    const H = this.viewport.height
    const dpr = this.viewport.dpr

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = this.nodePalette.bg
    ctx.fillRect(0, 0, W, H)

    const globalLod = computeGlobalLod(this.viewport.zoom, this.sim.n, W * H)

    // Edges
    drawEdges(
      ctx,
      this.viewport,
      this.edges,
      this.sim.x,
      this.sim.y,
      this.sim.radius,
      this.sim.idToIndex,
      this.edgePalette,
      {
        globalLod,
        edgeOpacity: this.appearance.edgeOpacity,
        selectedIds: this.selectedIds,
        selectedEdgeId: this.selectedEdgeId,
        hoverNodeId: this.hoverNodeId,
        hoverEdgeId: this.hoverEdgeId,
      },
    )

    // Nodes & embedded Lucide icons
    drawNodes(
      ctx,
      this.viewport,
      this.nodes,
      this.sim.x,
      this.sim.y,
      this.sim.radius,
      this.nodePalette,
      {
        colorMode: this.appearance.colorMode,
        selectedIds: this.selectedIds,
        hoverNodeId: this.hoverNodeId,
        hoverNeighbors: this.hoverNeighbors,
        matchedIds: this.matchedIds,
        localFocusId: this.scope === 'local' ? this.localFocusId : null,
      },
    )

    // Space-Aware Semantic Zoom & Collision-Free Labels
    const labelRes = this.labels.compute({
      ctx,
      viewport: this.viewport,
      nodes: this.nodes,
      edges: this.edges,
      communities: this.communities,
      posX: this.sim.x,
      posY: this.sim.y,
      baseRadii: this.sim.radius,
      idToIndex: this.sim.idToIndex,
      selectedIds: this.selectedIds,
      selectedEdgeId: this.selectedEdgeId,
      hoverNodeId: this.hoverNodeId,
      hoverEdgeId: this.hoverEdgeId,
      hoverNeighbors: this.hoverNeighbors,
      matchedIds: this.matchedIds,
      scope: this.scope,
      localFocusId: this.scope === 'local' ? this.localFocusId : null,
      globalLod,
      exclusionRects: this.computeExclusionRects(),
      kindLabel: this.cb.kindLabel,
      scopeLabel: this.cb.scopeLabel,
      nowMs,
    })
    this.lastCommunityLabels = labelRes.communityLabels

    drawEdgeLabels(ctx, labelRes.edgeLabels, this.edgePalette)
    drawLabels(ctx, labelRes.nodeLabels, labelRes.communityLabels, this.nodePalette)

    // Shift+drag Marquee selection box
    if (this.marquee) {
      const mx = Math.min(this.marquee.x0, this.marquee.x1)
      const my = Math.min(this.marquee.y0, this.marquee.y1)
      const mw = Math.abs(this.marquee.x1 - this.marquee.x0)
      const mh = Math.abs(this.marquee.y1 - this.marquee.y0)
      ctx.fillStyle = 'rgba(182, 160, 227, 0.12)'
      ctx.strokeStyle = this.nodePalette.accent
      ctx.lineWidth = 1
      ctx.fillRect(mx, my, mw, mh)
      ctx.strokeRect(mx + 0.5, my + 0.5, mw, mh)
    }

    ctx.restore()

    const renderMs = Number((performance.now() - frameStart).toFixed(2))
    const perf: GraphPerfTelemetry = {
      nodeCount: this.sim.n,
      edgeCount: this.edges.length,
      fps: this.frameTimes.length,
      renderMs,
      labelLayoutMs: labelRes.layoutMs,
      simSleeping: this.sim.sleeping,
      simAlpha: Number(this.sim.alpha.toFixed(4)),
      zoom: Number(this.viewport.zoom.toFixed(3)),
      lodLevel: globalLod,
      visibleNodeLabels: labelRes.nodeLabels.length,
      visibleEdgeLabels: labelRes.edgeLabels.length,
      overlapCount: labelRes.overlapCount,
    }
    window.__memoryPerf = perf
    this.canvas.dataset.perfNodes = String(perf.nodeCount)
    this.canvas.dataset.perfEdges = String(perf.edgeCount)
    this.canvas.dataset.perfOverlaps = String(perf.overlapCount)
    this.canvas.dataset.perfSleeping = String(perf.simSleeping)
    this.canvas.dataset.perfLod = String(perf.lodLevel)
    this.canvas.dataset.perfRenderMs = String(perf.renderMs)
    this.canvas.dataset.perfLabelMs = String(perf.labelLayoutMs)

    this.dirty = false
    if (simActive || camAnimating || labelRes.animating || this.marquee !== null) {
      this.rafId = requestAnimationFrame(this.frame)
    }
  }

  destroy(): void {
    this.destroyed = true
    if (this.rafId !== 0) cancelAnimationFrame(this.rafId)
    this.ro.disconnect()
    this.themeObs.disconnect()
    this.canvas.removeEventListener('wheel', this.onWheel)
    this.canvas.removeEventListener('pointerdown', this.onPointerDown)
    this.canvas.removeEventListener('pointermove', this.onPointerMove)
    this.canvas.removeEventListener('pointerup', this.onPointerUp)
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave)
    this.canvas.removeEventListener('dblclick', this.onDoubleClick)
    this.canvas.removeEventListener('contextmenu', this.onContextMenu)
  }
}
