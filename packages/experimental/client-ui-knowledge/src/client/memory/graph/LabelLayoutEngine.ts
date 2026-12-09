/**
 * Space-aware collision-free label placement engine for nodes, edges, and topic clusters.
 * Computes exact text metrics via cached `measureText`, enforces zero overlap via a spatial-hash
 * bounding-box index, applies hysteresis fade transitions, and degrades tiers cleanly without truncation.
 */

import { MOTION, prefersReducedMotion } from '../design/motion.ts'
import type { MemoryGraphCommunity, MemoryGraphEdge, MemoryGraphNode } from '../state/model.ts'
import type { GraphViewport } from './GraphViewport.ts'
import { computeScreenRadius, evaluateNodeLod, type LodLevel } from './SemanticZoomManager.ts'

/** Axis-aligned rectangle in CSS screen coordinates. */
export interface ScreenRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** Placed node label guaranteed free of overlaps against nodes, controls, and other labels. */
export interface PlacedNodeLabel {
  readonly nodeIndex: number
  readonly nodeId: string
  readonly x: number
  readonly y: number
  readonly align: 'center' | 'left' | 'right'
  readonly rect: ScreenRect
  readonly title: string
  readonly typeLabel?: string | undefined
  readonly attrLabel?: string | undefined
  readonly tier: 1 | 2 | 3
  readonly opacity: number
  readonly emphasized: boolean
}

/** Placed relation label centered along a legible segment of its edge. */
export interface PlacedEdgeLabel {
  readonly edgeIndex: number
  readonly edgeId: string
  readonly x: number
  readonly y: number
  readonly rect: ScreenRect
  readonly text: string
  readonly opacity: number
  readonly emphasized: boolean
}

/** Placed macro cluster label shown at overview zoom levels. */
export interface PlacedCommunityLabel {
  readonly communityId: string
  readonly x: number
  readonly y: number
  readonly rect: ScreenRect
  readonly text: string
  readonly count: number
  readonly opacity: number
}

/** Output of one frame's label layout computation. */
export interface LabelLayoutResult {
  readonly nodeLabels: readonly PlacedNodeLabel[]
  readonly edgeLabels: readonly PlacedEdgeLabel[]
  readonly communityLabels: readonly PlacedCommunityLabel[]
  readonly animating: boolean
  readonly layoutMs: number
  readonly overlapCount: number
}

/** Frame inputs consumed by {@link LabelLayoutEngine.compute}. */
export interface LabelLayoutInput {
  readonly ctx: CanvasRenderingContext2D
  readonly viewport: GraphViewport
  readonly nodes: readonly MemoryGraphNode[]
  readonly edges: readonly MemoryGraphEdge[]
  readonly communities: readonly MemoryGraphCommunity[]
  readonly posX: Float64Array
  readonly posY: Float64Array
  readonly baseRadii: Float64Array
  readonly idToIndex: ReadonlyMap<string, number>
  readonly selectedIds: ReadonlySet<string>
  readonly selectedEdgeId: string | null
  readonly hoverNodeId: string | null
  readonly hoverEdgeId: string | null
  readonly hoverNeighbors: ReadonlySet<string> | null
  readonly matchedIds: ReadonlySet<string>
  readonly highlightedEdgeIds: ReadonlySet<string>
  readonly showRelationLabels: boolean
  readonly scope: 'global' | 'local'
  readonly localFocusId: string | null
  readonly globalLod: LodLevel
  readonly exclusionRects: readonly ScreenRect[]
  readonly kindLabel: (kind: string) => string
  readonly scopeLabel: (layer: string) => string
  readonly nowMs: number
}

class ScreenRectIndex {
  private readonly invCell = 1 / 64
  private readonly cells = new Map<number, ScreenRect[]>()
  private readonly placedLabels: ScreenRect[] = []

  clear(): void {
    this.cells.clear()
    this.placedLabels.length = 0
  }

  private key(cx: number, cy: number): number {
    return ((cx + 16384) << 15) ^ (cy + 16384)
  }

  insertObstacle(r: ScreenRect): void {
    const x0 = Math.floor(r.x * this.invCell)
    const x1 = Math.floor((r.x + r.w) * this.invCell)
    const y0 = Math.floor(r.y * this.invCell)
    const y1 = Math.floor((r.y + r.h) * this.invCell)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = this.key(cx, cy)
        const arr = this.cells.get(k)
        if (arr !== undefined) arr.push(r)
        else this.cells.set(k, [r])
      }
    }
  }

  insertLabel(r: ScreenRect): void {
    this.placedLabels.push(r)
    this.insertObstacle(r)
  }

  collides(r: ScreenRect, pad = 2): boolean {
    const rx = r.x - pad
    const ry = r.y - pad
    const rw = r.w + pad * 2
    const rh = r.h + pad * 2
    const x0 = Math.floor(rx * this.invCell)
    const x1 = Math.floor((rx + rw) * this.invCell)
    const y0 = Math.floor(ry * this.invCell)
    const y1 = Math.floor((ry + rh) * this.invCell)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = this.cells.get(this.key(cx, cy))
        if (arr === undefined) continue
        for (let i = 0; i < arr.length; i++) {
          const o = arr[i]
          if (o !== undefined && rx < o.x + o.w && rx + rw > o.x && ry < o.y + o.h && ry + rh > o.y) {
            return true
          }
        }
      }
    }
    return false
  }

  countLabelOverlaps(): number {
    let overlaps = 0
    const list = this.placedLabels
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      if (a === undefined) continue
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        if (b !== undefined && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
          overlaps++
        }
      }
    }
    return overlaps
  }
}

interface HysteresisEntry {
  visible: boolean
  opacity: number
  lastMs: number
  lastTier: 1 | 2 | 3
}

const FONT_NODE = '500 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
const FONT_SUB = '400 11px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
const FONT_EDGE = '400 11px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
const FONT_COMM = '500 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'

const ENTER_MARGIN = 1.25
const EXIT_MARGIN = 1.05
const MAX_NODE_CANDIDATES = 240
const MAX_EDGE_CANDIDATES = 130

/** Space-aware label deconfliction engine with hysteresis opacity transitions. */
export class LabelLayoutEngine {
  private readonly textWidthCache = new Map<string, number>()
  private readonly rectIndex = new ScreenRectIndex()
  private readonly hysteresis = new Map<string, HysteresisEntry>()

  /** Clear cached hysteresis state (for example on dataset reset). */
  reset(): void {
    this.hysteresis.clear()
  }

  private measure(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}|${text}`
    const cached = this.textWidthCache.get(key)
    if (cached !== undefined) return cached
    if (this.textWidthCache.size > 4000) this.textWidthCache.clear()
    ctx.font = font
    const w = Math.ceil(ctx.measureText(text).width)
    this.textWidthCache.set(key, w)
    return w
  }

  private stepOpacity(key: string, wantVisible: boolean, nowMs: number, tier: 1 | 2 | 3): { opacity: number; animating: boolean } {
    const prev = this.hysteresis.get(key)
    const fadeDur = prefersReducedMotion() ? 1 : MOTION.labelFadeMs
    if (prev === undefined) {
      const startOp = wantVisible ? 1 : 0
      this.hysteresis.set(key, { visible: wantVisible, opacity: startOp, lastMs: nowMs, lastTier: tier })
      return { opacity: startOp, animating: false }
    }
    const dt = Math.max(0, Math.min(100, nowMs - prev.lastMs))
    const delta = dt / fadeDur
    const nextOp = wantVisible
      ? Math.min(1, prev.opacity + delta)
      : Math.max(0, prev.opacity - delta)
    prev.visible = wantVisible
    prev.opacity = nextOp
    prev.lastMs = nowMs
    prev.lastTier = tier
    const animating = wantVisible ? nextOp < 0.99 : nextOp > 0.01
    return { opacity: nextOp, animating }
  }

  /**
   * Compute collision-free community, node, and edge label placements for one frame.
   * @param input - current graph geometry, selection/hover state, and exclusion zones.
   * @returns placed label arrays and telemetry.
   */
  compute(input: LabelLayoutInput): LabelLayoutResult {
    const t0 = performance.now()
    const {
      ctx, viewport, nodes, edges, communities, posX, posY, baseRadii, idToIndex,
      selectedIds, selectedEdgeId, hoverNodeId, hoverEdgeId, hoverNeighbors,
      matchedIds, highlightedEdgeIds, showRelationLabels, scope, localFocusId,
      globalLod, exclusionRects, kindLabel, scopeLabel, nowMs,
    } = input

    const W = viewport.width
    const H = viewport.height
    const zoom = viewport.zoom
    const margin = 48

    this.rectIndex.clear()
    for (const ex of exclusionRects) this.rectIndex.insertObstacle(ex)

    const densityCell = 72
    const invDensity = 1 / densityCell
    const nodeGrid = new Map<number, number[]>()
    const visibleIndices: number[] = []
    const screenX = new Float64Array(nodes.length)
    const screenY = new Float64Array(nodes.length)
    const screenR = new Float64Array(nodes.length)

    for (let i = 0; i < nodes.length; i++) {
      const sx = viewport.worldToScreenX(posX[i] ?? 0)
      const sy = viewport.worldToScreenY(posY[i] ?? 0)
      if (sx < -margin || sx > W + margin || sy < -margin || sy > H + margin) continue
      const sr = computeScreenRadius(baseRadii[i] ?? 8, zoom)
      screenX[i] = sx
      screenY[i] = sy
      screenR[i] = sr
      visibleIndices.push(i)

      const gx = Math.floor(sx * invDensity)
      const gy = Math.floor(sy * invDensity)
      const k = ((gx + 8192) << 14) ^ (gy + 8192)
      const bucket = nodeGrid.get(k)
      if (bucket !== undefined) bucket.push(i)
      else nodeGrid.set(k, [i])

      if (visibleIndices.length <= 1200) {
        this.rectIndex.insertObstacle({
          x: sx - sr - 2,
          y: sy - sr - 2,
          w: (sr + 2) * 2,
          h: (sr + 2) * 2,
        })
      }
    }

    const scored: { idx: number; priority: number; forced: boolean }[] = []
    for (let v = 0; v < visibleIndices.length; v++) {
      const idx = visibleIndices[v] ?? 0
      const n = nodes[idx]
      if (n === undefined) continue
      const isSel = selectedIds.has(n.id)
      const isHover = hoverNodeId === n.id
      const isMatch = matchedIds.has(n.id)
      const isLocalFocus = localFocusId === n.id
      const isHoverNb = hoverNeighbors !== null && hoverNeighbors.has(n.id)

      let priority = n.importance * 180 + Math.min(80, n.degree * 6)
      let forced = false
      if (isSel) { priority = 1000; forced = true }
      else if (isHover) { priority = 950; forced = true }
      else if (isLocalFocus) { priority = 820; forced = true }
      else if (isMatch) { priority = 720; forced = true }
      else if (isHoverNb) { priority = 560 }

      scored.push({ idx, priority, forced })
    }
    scored.sort((a, b) => b.priority - a.priority)

    const limit = Math.min(scored.length, MAX_NODE_CANDIDATES)
    const nodeLabels: PlacedNodeLabel[] = []
    let anyAnimating = false

    const nearestDist = (idx: number): number => {
      const sx = screenX[idx] ?? 0
      const sy = screenY[idx] ?? 0
      const gx = Math.floor(sx * invDensity)
      const gy = Math.floor(sy * invDensity)
      let best2 = 220 * 220
      for (let ox = -2; ox <= 2; ox++) {
        for (let oy = -2; oy <= 2; oy++) {
          const bucket = nodeGrid.get(((gx + ox + 8192) << 14) ^ (gy + oy + 8192))
          if (bucket === undefined) continue
          for (let b = 0; b < bucket.length; b++) {
            const j = bucket[b] ?? -1
            if (j === idx || j < 0) continue
            const dx = (screenX[j] ?? 0) - sx
            const dy = (screenY[j] ?? 0) - sy
            const d2 = dx * dx + dy * dy
            if (d2 < best2) best2 = d2
          }
        }
      }
      return Math.sqrt(best2)
    }

    const communityLabels: PlacedCommunityLabel[] = []
    if (globalLod <= 1 && communities.length > 0 && visibleIndices.length >= 8) {
      const commSumX = new Map<string, number>()
      const commSumY = new Map<string, number>()
      const commVisCnt = new Map<string, number>()
      for (let v = 0; v < visibleIndices.length; v++) {
        const idx = visibleIndices[v] ?? 0
        const node = nodes[idx]
        if (node === undefined) continue
        const cid = node.communityId
        commSumX.set(cid, (commSumX.get(cid) ?? 0) + (screenX[idx] ?? 0))
        commSumY.set(cid, (commSumY.get(cid) ?? 0) + (screenY[idx] ?? 0))
        commVisCnt.set(cid, (commVisCnt.get(cid) ?? 0) + 1)
      }
      for (const comm of communities) {
        const cnt = commVisCnt.get(comm.id) ?? 0
        if (cnt < 3) continue
        const cx = (commSumX.get(comm.id) ?? 0) / cnt
        const cy = (commSumY.get(comm.id) ?? 0) / cnt - 18
        if (cx < 40 || cx > W - 40 || cy < 40 || cy > H - 40) continue
        const tw = this.measure(ctx, FONT_COMM, comm.label) + 14
        const th = 22
        const rect: ScreenRect = { x: cx - tw * 0.5, y: cy - th * 0.5, w: tw, h: th }
        if (!this.rectIndex.collides(rect, 6)) {
          const st = this.stepOpacity(`comm:${comm.id}`, true, nowMs, 1)
          if (st.animating) anyAnimating = true
          this.rectIndex.insertLabel(rect)
          communityLabels.push({
            communityId: comm.id,
            x: cx,
            y: cy,
            rect,
            text: comm.label,
            count: comm.nodeIds.length,
            opacity: st.opacity,
          })
        }
      }
    }

    const trySlots = (
      sx: number,
      sy: number,
      sr: number,
      w: number,
      h: number,
    ): { x: number; y: number; align: 'center' | 'left' | 'right'; rect: ScreenRect } | null => {
      const gap = 6
      const candidates: { x: number; y: number; align: 'center' | 'left' | 'right'; rect: ScreenRect }[] = [
        { x: sx, y: sy + sr + gap, align: 'center', rect: { x: sx - w * 0.5, y: sy + sr + gap, w, h } },
        { x: sx, y: sy - sr - gap - h, align: 'center', rect: { x: sx - w * 0.5, y: sy - sr - gap - h, w, h } },
        { x: sx + sr + gap, y: sy - h * 0.5, align: 'left', rect: { x: sx + sr + gap, y: sy - h * 0.5, w, h } },
        { x: sx - sr - gap, y: sy - h * 0.5, align: 'right', rect: { x: sx - sr - gap - w, y: sy - h * 0.5, w, h } },
      ]
      for (const c of candidates) {
        if (c.rect.x < 6 || c.rect.y < 6 || c.rect.x + c.rect.w > W - 6 || c.rect.y + c.rect.h > H - 6) continue
        if (!this.rectIndex.collides(c.rect, 3)) return c
      }
      return null
    }

    for (let s = 0; s < limit; s++) {
      const cand = scored[s]
      if (cand === undefined) continue
      const idx = cand.idx
      const node = nodes[idx]
      if (node === undefined) continue
      const sx = screenX[idx] ?? 0
      const sy = screenY[idx] ?? 0
      const sr = screenR[idx] ?? 8
      const nnDist = nearestDist(idx)

      const isFocused = cand.forced || (hoverNeighbors !== null && hoverNeighbors.has(node.id))
      const lodInfo = evaluateNodeLod(sr, nnDist, isFocused)
      if (lodInfo.maxLabelTier === 0 && !cand.forced) {
        this.stepOpacity(node.id, false, nowMs, 1)
        continue
      }

      const effRadius = Math.max(16, Math.min(180, nnDist * 0.62))
      const Ai = Math.PI * effRadius * effRadius

      const titleText = node.title
      const titleW = this.measure(ctx, FONT_NODE, titleText)
      const typeText = kindLabel(node.objectType)
      const typeW = this.measure(ctx, FONT_SUB, typeText)
      const attrText = `${typeText} · ${scopeLabel(node.scopeLayer)}`
      const attrW = this.measure(ctx, FONT_SUB, attrText)

      const prevState = this.hysteresis.get(node.id)
      const maxTier = Math.max(cand.forced ? 1 : 0, lodInfo.maxLabelTier) as 0 | 1 | 2 | 3

      let placed: {
        slot: { x: number; y: number; align: 'center' | 'left' | 'right'; rect: ScreenRect }
        tier: 1 | 2 | 3
      } | null = null

      for (let tier = maxTier; tier >= 1; tier--) {
        const boxW = (tier === 3 ? Math.max(titleW, attrW) : tier === 2 ? Math.max(titleW, typeW) : titleW) + 8
        const boxH = tier >= 2 ? 32 : 18
        const Bi = boxW * boxH
        const Si = Ai / (Bi + 1)

        const threshold = prevState?.visible ? EXIT_MARGIN : ENTER_MARGIN
        if (!cand.forced && Si < threshold) continue

        const slot = trySlots(sx, sy, sr, boxW, boxH)
        if (slot !== null) {
          placed = { slot, tier: tier as 1 | 2 | 3 }
          break
        }
      }

      if (placed !== null) {
        const st = this.stepOpacity(node.id, true, nowMs, placed.tier)
        if (st.animating) anyAnimating = true
        this.rectIndex.insertLabel(placed.slot.rect)
        nodeLabels.push({
          nodeIndex: idx,
          nodeId: node.id,
          x: placed.slot.x,
          y: placed.slot.y,
          align: placed.slot.align,
          rect: placed.slot.rect,
          title: titleText,
          typeLabel: placed.tier === 2 ? typeText : undefined,
          attrLabel: placed.tier === 3 ? attrText : undefined,
          tier: placed.tier,
          opacity: st.opacity,
          emphasized: cand.forced || isFocused,
        })
      } else {
        this.stepOpacity(node.id, false, nowMs, 1)
      }
    }

    const edgeLabels: PlacedEdgeLabel[] = []
    const ambientEdgesAllowed = showRelationLabels || scope === 'local' || (globalLod >= 2 && zoom >= 1.55)
    const allowEdgeLabels = ambientEdgesAllowed
      || hoverEdgeId !== null
      || selectedEdgeId !== null
      || hoverNodeId !== null
      || selectedIds.size > 0
      || highlightedEdgeIds.size > 0

    if (allowEdgeLabels) {
      const edgeCands: { edgeIdx: number; priority: number; forced: boolean }[] = []
      for (let e = 0; e < edges.length; e++) {
        const edge = edges[e]
        if (edge === undefined) continue
        const si = idToIndex.get(edge.source)
        const ti = idToIndex.get(edge.target)
        if (si === undefined || ti === undefined) continue
        const x1 = viewport.worldToScreenX(posX[si] ?? 0)
        const y1 = viewport.worldToScreenY(posY[si] ?? 0)
        const x2 = viewport.worldToScreenX(posX[ti] ?? 0)
        const y2 = viewport.worldToScreenY(posY[ti] ?? 0)
        if ((x1 < -margin && x2 < -margin) || (x1 > W + margin && x2 > W + margin)) continue
        if ((y1 < -margin && y2 < -margin) || (y1 > H + margin && y2 > H + margin)) continue

        const isSel = selectedEdgeId === edge.id
        const isHov = hoverEdgeId === edge.id
        const isPpr = highlightedEdgeIds.has(edge.id)
        const touchesFocus = selectedIds.has(edge.source)
          || selectedIds.has(edge.target)
          || hoverNodeId === edge.source
          || hoverNodeId === edge.target

        if (!isSel && !isHov && !isPpr && !touchesFocus && !ambientEdgesAllowed) continue
        const priority = isSel ? 1000 : isHov ? 950 : isPpr ? 850 : touchesFocus ? 600 : 120 + edge.weight * 80
        edgeCands.push({ edgeIdx: e, priority, forced: isSel || isHov || isPpr })
      }

      edgeCands.sort((a, b) => b.priority - a.priority)
      const eLimit = Math.min(edgeCands.length, MAX_EDGE_CANDIDATES)
      const safePad = 10

      for (let k = 0; k < eLimit; k++) {
        const ec = edgeCands[k]
        if (ec === undefined) continue
        const edge = edges[ec.edgeIdx]
        if (edge === undefined) continue
        const si = idToIndex.get(edge.source)
        const ti = idToIndex.get(edge.target)
        if (si === undefined || ti === undefined) continue
        const x1 = viewport.worldToScreenX(posX[si] ?? 0)
        const y1 = viewport.worldToScreenY(posY[si] ?? 0)
        const x2 = viewport.worldToScreenX(posX[ti] ?? 0)
        const y2 = viewport.worldToScreenY(posY[ti] ?? 0)
        const r1 = computeScreenRadius(baseRadii[si] ?? 8, zoom)
        const r2 = computeScreenRadius(baseRadii[ti] ?? 8, zoom)

        const fullLen = Math.hypot(x2 - x1, y2 - y1)
        const usableArcLen = fullLen - r1 - r2
        const labelText = edge.evidenceCount > 1 ? `${edge.predicate} ×${edge.evidenceCount}` : edge.predicate
        const labelW = this.measure(ctx, FONT_EDGE, labelText) + 10
        const labelH = 17

        if (!ec.forced && usableArcLen < labelW + safePad * 2) {
          this.stepOpacity(`edge:${edge.id}`, false, nowMs, 1)
          continue
        }

        const samples = [0.5, 0.42, 0.58, 0.34, 0.66]
        let chosen: { x: number; y: number; rect: ScreenRect } | null = null
        for (const t of samples) {
          const px = x1 + (x2 - x1) * t
          const py = y1 + (y2 - y1) * t
          const rect: ScreenRect = { x: px - labelW * 0.5, y: py - labelH * 0.5, w: labelW, h: labelH }
          if (rect.x < 8 || rect.y < 8 || rect.x + rect.w > W - 8 || rect.y + rect.h > H - 8) continue
          if (!this.rectIndex.collides(rect, 3)) {
            chosen = { x: px, y: py, rect }
            break
          }
        }

        if (chosen !== null) {
          const st = this.stepOpacity(`edge:${edge.id}`, true, nowMs, 1)
          if (st.animating) anyAnimating = true
          this.rectIndex.insertLabel(chosen.rect)
          edgeLabels.push({
            edgeIndex: ec.edgeIdx,
            edgeId: edge.id,
            x: chosen.x,
            y: chosen.y,
            rect: chosen.rect,
            text: labelText,
            opacity: st.opacity,
            emphasized: ec.forced
              || selectedIds.has(edge.source)
              || selectedIds.has(edge.target)
              || hoverNodeId === edge.source
              || hoverNodeId === edge.target,
          })
        } else {
          this.stepOpacity(`edge:${edge.id}`, false, nowMs, 1)
        }
      }
    }

    return {
      nodeLabels,
      edgeLabels,
      communityLabels,
      animating: anyAnimating,
      layoutMs: Number((performance.now() - t0).toFixed(2)),
      overlapCount: this.rectIndex.countLabelOverlaps(),
    }
  }
}
