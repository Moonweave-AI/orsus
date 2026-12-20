/**
 * Imperative Knowledge Graph Canvas Controller.
 * Orchestrates ForceSimulation, GraphViewport, SemanticZoomManager, LabelLayoutEngine,
 * EdgeRenderer, NodeRenderer, pointer/wheel/marquee/drag/hit-test events, and on-demand
 * requestAnimationFrame rendering completely outside React state.
 */

import { MOTION } from '../design/motion.ts'
import type {
  CameraSnapshot,
  GraphAppearancePrefs,
  GraphPhysicsPrefs,
  GraphScopeMode,
  MemoryGraphCommunity,
  MemoryGraphEdge,
  MemoryGraphNode,
} from '../state/model.ts'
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

/** Hover preview payload surfaced to the lightweight DOM tooltip. */
export interface GraphHoverTarget {
  readonly kind: 'node' | 'edge'
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly x: number
  readonly y: number
}

/** Right-click context menu anchor target. */
export interface GraphContextTarget {
  readonly kind: 'node' | 'edge'
  readonly id: string
  readonly clientX: number
  readonly clientY: number
}

/** Per-frame performance and layout telemetry exposed via canvas `data-perf-*` attributes. */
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

/** Event callbacks bridging imperative Canvas interactions back to React state. */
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
  readonly onCameraIdle: (scope: GraphScopeMode, snap: CameraSnapshot) => void
  readonly kindLabel: (kind: string) => string
  readonly scopeLabel: (layer: string) => string
}

/** Declarative state snapshot synced into {@link GraphController.sync}. */
export interface GraphSyncInput {
  readonly nodes: readonly MemoryGraphNode[]
  readonly edges: readonly MemoryGraphEdge[]
  readonly communities: readonly MemoryGraphCommunity[]
  readonly scope: GraphScopeMode
  readonly localFocusId: string | null
  readonly localHops: 1 | 2 | 3
  readonly savedCamera: CameraSnapshot | null
  readonly selectedIds: ReadonlySet<string>
  readonly selectedEdgeId: string | null
  readonly matchedIds: ReadonlySet<string>
  readonly highlightedEdgeIds: ReadonlySet<string>
  readonly appearance: GraphAppearancePrefs
  readonly physics: GraphPhysicsPrefs
}

/** Zero-React-render-loop Canvas 2D Knowledge Graph controller. */
export class GraphController {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly hostEl: HTMLElement
  private readonly cb: GraphControllerCallbacks

  private readonly sim = new ForceSimulation()
  private readonly viewport = new GraphViewport()
  private readonly labels = new LabelLayoutEngine()

  private nodes: readonly MemoryGraphNode[] = []
  private edges: readonly MemoryGraphEdge[] = []
  private communities: readonly MemoryGraphCommunity[] = []
  private scope: GraphScopeMode = 'global'
  private localFocusId: string | null = null
  private selectedIds: ReadonlySet<string> = new Set()
  private selectedEdgeId: string | null = null
  private matchedIds: ReadonlySet<string> = new Set()
  private highlightedEdgeIds: ReadonlySet<string> = new Set()
  private appearance: GraphAppearancePrefs = {
    colorMode: 'community',
    nodeScale: 'degree',
    edgeOpacity: 0.72,
    showRelationLabels: false,
  }

  private hoverNodeId: string | null = null
  private hoverEdgeId: string | null = null
  private hoverNeighbors: Set<string> | null = null
  private lastCommunityLabels: readonly PlacedCommunityLabel[] = []
  private lastTopologySig = ''
  private lastScaleKey = ''
  private lastZoomPct = 100

  private dragNodeIdx = -1
  private dragMoved = false
  private panStart: { sx: number; sy: number; tx: number; ty: number; moved: boolean } | null = null
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null = null

  private rafId = 0
  private destroyed = false
  private readonly frameTimes: number[] = []
  private readonly ro: ResizeObserver | null
  private readonly themeObs: MutationObserver | null
  private readonly colorSchemeMq: MediaQueryList | null
  private readonly onColorSchemeChange: () => void
  private nodePalette: NodeThemePalette
  private edgePalette: EdgeThemePalette

  constructor(canvas: HTMLCanvasElement, hostEl: HTMLElement, cb: GraphControllerCallbacks) {
    this.canvas = canvas
    this.ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
    this.hostEl = hostEl
    this.cb = cb

    const initialTheme = this.resolveTheme()
    this.nodePalette = initialTheme.node
    this.edgePalette = initialTheme.edge
    this.updateCanvasSize()

    const refreshTheme = (): void => {
      const next = this.resolveTheme()
      this.nodePalette = next.node
      this.edgePalette = next.edge
      this.requestFrame()
    }
    this.onColorSchemeChange = refreshTheme

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.updateCanvasSize()
        this.requestFrame()
      })
      this.ro.observe(this.hostEl)
    } else {
      this.ro = null
    }

    if (typeof MutationObserver !== 'undefined') {
      this.themeObs = new MutationObserver(refreshTheme)
      const attrFilter = ['data-ds-dark-theme', 'data-theme', 'data-dsw-theme', 'data-accent', 'class', 'style']
      this.themeObs.observe(document.body, { attributes: true, attributeFilter: attrFilter })
      this.themeObs.observe(document.documentElement, { attributes: true, attributeFilter: attrFilter })
    } else {
      this.themeObs = null
    }

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.colorSchemeMq = window.matchMedia('(prefers-color-scheme: dark)')
      this.colorSchemeMq.addEventListener('change', this.onColorSchemeChange)
    } else {
      this.colorSchemeMq = null
    }

    this.attachEvents()
    this.requestFrame()
  }

  private cssVar(style: CSSStyleDeclaration, name: string, fallback: string): string {
    const val = style.getPropertyValue(name).trim()
    return val.length > 0 ? val : fallback
  }

  private parseRgb(cssColor: string, fallback: readonly [number, number, number]): readonly [number, number, number] {
    const trimmed = cssColor.trim()
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(trimmed)
    if (hex?.[1] !== undefined) {
      const h = hex[1]
      if (h.length === 3) {
        return [
          Number.parseInt((h[0] ?? '0') + (h[0] ?? '0'), 16),
          Number.parseInt((h[1] ?? '0') + (h[1] ?? '0'), 16),
          Number.parseInt((h[2] ?? '0') + (h[2] ?? '0'), 16),
        ]
      }
      return [
        Number.parseInt(h.slice(0, 2), 16),
        Number.parseInt(h.slice(2, 4), 16),
        Number.parseInt(h.slice(4, 6), 16),
      ]
    }
    const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/iu.exec(trimmed)
    if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
      return [
        Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
        Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
        Math.max(0, Math.min(255, Math.round(Number(rgb[3])))),
      ]
    }
    if (typeof document !== 'undefined') {
      const probe = document.createElement('canvas')
      probe.width = 1
      probe.height = 1
      const pctx = typeof probe.getContext === 'function' ? probe.getContext('2d') : null
      if (pctx !== null) {
        pctx.fillStyle = trimmed
        pctx.fillRect(0, 0, 1, 1)
        const data = pctx.getImageData(0, 0, 1, 1).data
        if ((data[3] ?? 0) > 0) {
          return [data[0] ?? fallback[0], data[1] ?? fallback[1], data[2] ?? fallback[2]]
        }
      }
    }
    return fallback
  }

  private mixRgb(
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    ratio: number,
  ): string {
    const t = Math.max(0, Math.min(1, ratio))
    const r = Math.round(a[0] + (b[0] - a[0]) * t)
    const g = Math.round(a[1] + (b[1] - a[1]) * t)
    const bl = Math.round(a[2] + (b[2] - a[2]) * t)
    return `rgb(${String(r)}, ${String(g)}, ${String(bl)})`
  }

  private resolveTheme(): { readonly node: NodeThemePalette; readonly edge: EdgeThemePalette } {
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(this.hostEl) : null
    const darkHint = document.body.hasAttribute('data-ds-dark-theme')
      || document.documentElement.getAttribute('data-theme') === 'dark'
      || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    const get = (name: string, fallback: string): string => (style === null ? fallback : this.cssVar(style, name, fallback))

    const bg = get('--dsw-bg-surface', darkHint ? '#0e0e11' : '#f7f7f9')
    const surface = get('--dsw-bg-raised', darkHint ? '#16161a' : '#ffffff')
    const accent = get('--dsw-accent', darkHint ? '#a78bfa' : '#7a3fbb')
    const accentText = get('--dsw-accent-text', accent)
    const border = get('--dsw-border-default', darkHint ? '#34343c' : '#d4d4dc')
    const textPrimary = get('--dsw-text-1', darkHint ? '#ffffff' : '#09090b')
    const textSecondary = get('--dsw-text-2', darkHint ? '#d4d4d8' : '#3f3f46')
    const neutralNode = get('--dsw-text-3', darkHint ? '#a1a1aa' : '#52525b')

    const bgRgb = this.parseRgb(bg, darkHint ? [14, 14, 17] : [247, 247, 249])
    const textRgb = this.parseRgb(textPrimary, darkHint ? [255, 255, 255] : [9, 9, 11])
    const bgLum = (0.2126 * bgRgb[0] + 0.7152 * bgRgb[1] + 0.0722 * bgRgb[2]) / 255
    const isDarkSurface = bgLum < 0.45

    // Derive solid, contrast-guaranteed edge strokes directly from the live canvas surface and primary ink
    // so edges never vanish when `--dsw-border-default` carries low alpha (e.g. rgba(..., 0.13)).
    const edgeBaseStroke = this.mixRgb(bgRgb, textRgb, isDarkSurface ? 0.42 : 0.36)
    const edgeDimStroke = this.mixRgb(bgRgb, textRgb, isDarkSurface ? 0.26 : 0.22)
    const edgeHistoricalStroke = this.mixRgb(bgRgb, textRgb, isDarkSurface ? 0.52 : 0.46)
    const edgeActiveStroke = isDarkSurface ? accentText : accent

    const info = get('--dsw-info-fg', isDarkSurface ? '#7ba7cc' : '#4a7ea6')
    const success = get('--dsw-success-fg', isDarkSurface ? '#73a895' : '#46826d')
    const warn = get('--dsw-warn-fg', isDarkSurface ? '#c2a06f' : '#967442')
    const agent = get('--dsw-agent-fg', isDarkSurface ? '#a691cf' : '#6f599c')
    const danger = get('--dsw-danger-fg', isDarkSurface ? '#c4838a' : '#9c5860')

    return {
      node: {
        bg,
        surface,
        neutralNode,
        accent: edgeActiveStroke,
        border,
        textPrimary,
        textSecondary,
        labelHalo: bg,
        commColors: [agent, info, success, warn, danger],
      },
      edge: {
        baseStroke: edgeBaseStroke,
        dimStroke: edgeDimStroke,
        activeStroke: edgeActiveStroke,
        historicalStroke: edgeHistoricalStroke,
        labelText: textSecondary,
        labelActive: textPrimary,
        labelBg: bg,
      },
    }
  }

  private updateCanvasSize(): void {
    const rect = this.hostEl.getBoundingClientRect()
    const w = Math.max(120, Math.round(rect.width || 800))
    const h = Math.max(120, Math.round(rect.height || 520))
    const dpr = Math.max(1, Math.min(3, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))
    this.viewport.setSize(w, h, dpr)
    const targetW = Math.round(w * dpr)
    const targetH = Math.round(h * dpr)
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }
  }

  /**
   * Capture the current camera transform.
   * @returns camera snapshot.
   */
  getCameraSnapshot(): CameraSnapshot {
    return this.viewport.getSnapshot()
  }

  /**
   * Synchronize graph topology, selection, search/PPR highlights, appearance, and physics into the simulation.
   * @param input - latest declarative graph state.
   */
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
    this.highlightedEdgeIds = input.highlightedEdgeIds
    this.appearance = input.appearance
    this.sim.setParams(input.physics, false)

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
          ? 10
          : Math.min(18, 7 + Math.sqrt(Math.max(0, n.degree)) * 2.1 + 1.4)
        return {
          id: n.id,
          radius: degR,
          mass: 1 + Math.min(3, n.degree * 0.12),
          communityIndex: n.communityIndex,
          degree: n.degree,
        }
      })
      const simEdges: SimEdgeInput[] = input.edges.map(e => ({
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

      if (scopeChanged && input.savedCamera !== null) {
        this.viewport.animateTo(input.savedCamera, MOTION.scopeTransitionMs)
      } else if (scopeChanged || localExpanded || majorDatasetSwitch || this.viewport.tx === 0) {
        const bounds = this.sim.getBounds()
        if (bounds !== null) {
          const pad = input.scope === 'local' ? 96 : 72
          const target = this.viewport.computeFit(bounds, pad, input.scope === 'local' ? 1.4 : 1.25)
          if (scopeChanged || localExpanded) this.viewport.animateTo(target, MOTION.scopeTransitionMs)
          else this.viewport.setSnapshot(target)
        }
      }
      this.notifyZoom()
    }

    this.canvas.dataset.perfNodes = String(input.nodes.length)
    this.canvas.dataset.perfEdges = String(input.edges.length)
    this.requestFrame()
  }

  /**
   * Smoothly pan and zoom the camera onto one node.
   * @param nodeId - target node id.
   */
  focusNode(nodeId: string): void {
    const idx = this.sim.idToIndex.get(nodeId)
    if (idx === undefined) return
    const targetZoom = Math.min(2.0, Math.max(1.25, this.viewport.zoom))
    const target = this.viewport.computeFocusPoint(this.sim.x[idx] ?? 0, this.sim.y[idx] ?? 0, targetZoom)
    this.viewport.animateTo(target, MOTION.cameraFocusMs)
    this.requestFrame()
  }

  /**
   * Frame all visible graph nodes neatly inside the canvas.
   * @param animate - whether to animate the transition.
   */
  fitToCanvas(animate = true): void {
    const bounds = this.sim.getBounds()
    if (bounds === null) return
    const target = this.viewport.computeFit(bounds, 72, this.scope === 'local' ? 1.55 : 1.3)
    if (animate) this.viewport.animateTo(target, MOTION.scopeTransitionMs)
    else this.viewport.setSnapshot(target)
    this.notifyZoom()
    this.requestFrame()
  }

  /**
   * Zoom relative to the viewport center by a multiplicative factor.
   * @param factor - zoom multiplier.
   */
  zoomBy(factor: number): void {
    this.viewport.zoomAt(this.viewport.width * 0.5, this.viewport.height * 0.5, factor)
    this.notifyZoom()
    this.cb.onCameraIdle(this.scope, this.viewport.getSnapshot())
    this.requestFrame()
  }

  /** Re-energize the force simulation to settle a fresh organic layout. */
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
      { x: 0, y: 0, w: Math.min(310, w * 0.45), h: 56 },
      { x: 0, y: h - 46, w: 220, h: 46 },
      { x: w - 240, y: h - 54, w: 240, h: 54 },
    ]
  }

  private hitTestNode(sx: number, sy: number): number {
    const zoom = this.viewport.zoom
    let best = -1
    let bestD2 = Infinity
    for (let i = this.sim.n - 1; i >= 0; i--) {
      const nx = this.viewport.worldToScreenX(this.sim.x[i] ?? 0)
      const ny = this.viewport.worldToScreenY(this.sim.y[i] ?? 0)
      const sr = computeScreenRadius(this.sim.radius[i] ?? 8, zoom) + 5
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
      if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) return c.communityId
    }
    return null
  }

  private computeHoverNeighbors(nodeId: string | null): Set<string> | null {
    if (nodeId === null) return null
    const set = new Set<string>([nodeId])
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i]
      if (e === undefined) continue
      if (e.source === nodeId) set.add(e.target)
      else if (e.target === nodeId) set.add(e.source)
    }
    return set
  }

  private localCoords(e: PointerEvent | WheelEvent | MouseEvent): { readonly sx: number; readonly sy: number } {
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
    if (typeof this.canvas.setPointerCapture === 'function') {
      try {
        this.canvas.setPointerCapture(e.pointerId)
      } catch (_captureErr: unknown) {
        // Synthetic pointer events in tests may lack an active OS pointer id.
      }
    }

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
      const curX = this.sim.x[this.dragNodeIdx] ?? 0
      const curY = this.sim.y[this.dragNodeIdx] ?? 0
      if (Math.hypot(wx - curX, wy - curY) > 2 / Math.max(0.2, this.viewport.zoom)) {
        this.dragMoved = true
      }
      this.sim.moveDrag(wx, wy)
      this.requestFrame()
      return
    }

    if (this.marquee !== null) {
      this.marquee.x1 = sx
      this.marquee.y1 = sy
      this.requestFrame()
      return
    }

    if (this.panStart !== null) {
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

    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      const node = this.nodes[hitNode]
      if (node !== undefined) {
        const changed = this.hoverNodeId !== node.id || this.hoverEdgeId !== null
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
        if (changed) this.requestFrame()
        return
      }
    }

    const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
    if (hitEdge !== null) {
      const edge = this.edges.find(x => x.id === hitEdge)
      if (edge !== undefined && (this.hoverEdgeId !== edge.id || this.hoverNodeId !== null)) {
        this.hoverNodeId = null
        this.hoverNeighbors = null
        this.hoverEdgeId = edge.id
        this.canvas.style.cursor = 'pointer'
        this.cb.onHoverChange({
          kind: 'edge',
          id: edge.id,
          title: edge.predicate,
          subtitle: this.cb.scopeLabel(edge.scopeLayer),
          x: sx,
          y: sy,
        })
        this.requestFrame()
      }
      return
    }

    const hitComm = this.hitTestCommunityLabel(sx, sy)
    this.canvas.style.cursor = hitComm !== null ? 'pointer' : 'grab'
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
    if (typeof this.canvas.hasPointerCapture === 'function' && this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId)
    }

    if (this.dragNodeIdx >= 0) {
      const idx = this.dragNodeIdx
      const moved = this.dragMoved
      this.dragNodeIdx = -1
      this.sim.endDrag()
      if (!moved) {
        const node = this.nodes[idx]
        if (node !== undefined) this.cb.onSelectNode(node.id, e.shiftKey || e.metaKey || e.ctrlKey)
      }
      this.requestFrame()
      return
    }

    if (this.marquee !== null) {
      const minX = Math.min(this.marquee.x0, this.marquee.x1)
      const maxX = Math.max(this.marquee.x0, this.marquee.x1)
      const minY = Math.min(this.marquee.y0, this.marquee.y1)
      const maxY = Math.max(this.marquee.y0, this.marquee.y1)
      this.marquee = null
      if (maxX - minX > 6 && maxY - minY > 6) {
        const hits: string[] = []
        for (let i = 0; i < this.sim.n; i++) {
          const nx = this.viewport.worldToScreenX(this.sim.x[i] ?? 0)
          const ny = this.viewport.worldToScreenY(this.sim.y[i] ?? 0)
          const node = this.nodes[i]
          if (node !== undefined && nx >= minX && nx <= maxX && ny >= minY && ny <= maxY) hits.push(node.id)
        }
        if (hits.length > 0) this.cb.onSelectMultiple(hits)
      }
      this.requestFrame()
      return
    }

    if (this.panStart !== null) {
      const moved = this.panStart.moved
      this.panStart = null
      if (moved) {
        this.cb.onCameraIdle(this.scope, this.viewport.getSnapshot())
      } else {
        const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
        if (hitEdge !== null) {
          this.cb.onSelectEdge(hitEdge)
        } else {
          const hitComm = this.hitTestCommunityLabel(sx, sy)
          if (hitComm !== null) this.cb.onSelectCommunity(hitComm)
          else this.cb.onClearSelection()
        }
      }
    }
  }

  private readonly onDoubleClick = (e: MouseEvent): void => {
    const { sx, sy } = this.localCoords(e)
    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      const node = this.nodes[hitNode]
      if (node !== undefined) this.cb.onEnterLocal(node.id, this.viewport.getSnapshot())
    }
  }

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault()
    const { sx, sy } = this.localCoords(e)
    const hitNode = this.hitTestNode(sx, sy)
    if (hitNode >= 0) {
      const node = this.nodes[hitNode]
      if (node !== undefined) {
        this.cb.onContextMenu({ kind: 'node', id: node.id, clientX: e.clientX, clientY: e.clientY })
      }
      return
    }
    const hitEdge = hitTestEdge(sx, sy, this.viewport, this.edges, this.sim.x, this.sim.y, this.sim.idToIndex)
    if (hitEdge !== null) {
      this.cb.onContextMenu({ kind: 'edge', id: hitEdge, clientX: e.clientX, clientY: e.clientY })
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
    if (this.ctx === null) return
    if (this.rafId === 0 && !this.destroyed && typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(this.frame)
    }
  }

  private readonly frame = (nowMs: number): void => {
    this.rafId = 0
    if (this.destroyed || this.ctx === null) return

    const frameStart = performance.now()
    this.frameTimes.push(nowMs)
    while (this.frameTimes.length > 0 && nowMs - (this.frameTimes[0] ?? nowMs) > 1000) {
      this.frameTimes.shift()
    }

    let simActive = false
    if (!this.sim.sleeping || this.sim.draggingIndex >= 0) {
      const budgetStart = performance.now()
      const maxSteps = this.sim.n > 2000 ? 1 : 2
      for (let s = 0; s < maxSteps; s++) {
        simActive = this.sim.tick()
        if (!simActive || performance.now() - budgetStart > 9) break
      }
    }

    const camAnimating = this.viewport.step(nowMs)
    if (camAnimating) this.notifyZoom()

    const ctx = this.ctx
    const W = this.viewport.width
    const H = this.viewport.height
    const dpr = this.viewport.dpr

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = this.nodePalette.bg
    ctx.fillRect(0, 0, W, H)

    const globalLod = computeGlobalLod(this.viewport.zoom, this.sim.n, W * H)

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
        highlightedEdgeIds: this.highlightedEdgeIds,
      },
    )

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
      highlightedEdgeIds: this.highlightedEdgeIds,
      showRelationLabels: this.appearance.showRelationLabels,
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

    if (this.marquee !== null) {
      const mx = Math.min(this.marquee.x0, this.marquee.x1)
      const my = Math.min(this.marquee.y0, this.marquee.y1)
      const mw = Math.abs(this.marquee.x1 - this.marquee.x0)
      const mh = Math.abs(this.marquee.y1 - this.marquee.y0)
      ctx.save()
      ctx.globalAlpha = 0.14
      ctx.fillStyle = this.nodePalette.accent
      ctx.fillRect(mx, my, mw, mh)
      ctx.globalAlpha = 0.85
      ctx.strokeStyle = this.nodePalette.accent
      ctx.lineWidth = 1
      ctx.strokeRect(mx + 0.5, my + 0.5, mw, mh)
      ctx.restore()
    }

    ctx.restore()

    const renderMs = Number((performance.now() - frameStart).toFixed(2))
    this.canvas.dataset.perfNodes = String(this.sim.n)
    this.canvas.dataset.perfEdges = String(this.edges.length)
    this.canvas.dataset.perfOverlaps = String(labelRes.overlapCount)
    this.canvas.dataset.perfSleeping = String(this.sim.sleeping)
    this.canvas.dataset.perfLod = String(globalLod)
    this.canvas.dataset.perfRenderMs = String(renderMs)
    this.canvas.dataset.perfLabelMs = String(labelRes.layoutMs)

    if (simActive || camAnimating || labelRes.animating || this.marquee !== null) {
      this.rafId = requestAnimationFrame(this.frame)
    }
  }

  /** Cancel scheduled frames, disconnect observers, and remove all DOM event listeners. */
  destroy(): void {
    this.destroyed = true
    if (this.rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId)
    this.ro?.disconnect()
    this.themeObs?.disconnect()
    this.colorSchemeMq?.removeEventListener('change', this.onColorSchemeChange)
    this.canvas.removeEventListener('wheel', this.onWheel)
    this.canvas.removeEventListener('pointerdown', this.onPointerDown)
    this.canvas.removeEventListener('pointermove', this.onPointerMove)
    this.canvas.removeEventListener('pointerup', this.onPointerUp)
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave)
    this.canvas.removeEventListener('dblclick', this.onDoubleClick)
    this.canvas.removeEventListener('contextmenu', this.onContextMenu)
  }
}
