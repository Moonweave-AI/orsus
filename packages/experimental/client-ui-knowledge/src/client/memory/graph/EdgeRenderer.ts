/** LOD-aware batched edge renderer and hit-tester supporting PPR path highlights and historical dashed edges. */

import type { MemoryGraphEdge } from '../state/model.ts'
import type { GraphViewport } from './GraphViewport.ts'
import type { PlacedEdgeLabel } from './LabelLayoutEngine.ts'
import { computeScreenRadius, type LodLevel } from './SemanticZoomManager.ts'

/** Resolved theme strokes and pill colors sampled from canonical `--dsw-*` CSS tokens. */
export interface EdgeThemePalette {
  readonly baseStroke: string
  readonly dimStroke: string
  readonly activeStroke: string
  readonly historicalStroke: string
  readonly labelText: string
  readonly labelActive: string
  readonly labelBg: string
}

/**
 * Draw active, historical, and focused graph edges with batched background strokes and crisp focus arrowheads.
 * @param ctx - Canvas 2D context.
 * @param viewport - active camera viewport.
 * @param edges - visible graph edges.
 * @param posX - node world X array.
 * @param posY - node world Y array.
 * @param baseRadii - node base radii array.
 * @param idToIndex - node id to buffer index map.
 * @param palette - resolved theme colors.
 * @param options - focus, hover, PPR highlight, and opacity options.
 */
export function drawEdges(
  ctx: CanvasRenderingContext2D,
  viewport: GraphViewport,
  edges: readonly MemoryGraphEdge[],
  posX: Float64Array,
  posY: Float64Array,
  baseRadii: Float64Array,
  idToIndex: ReadonlyMap<string, number>,
  palette: EdgeThemePalette,
  options: {
    readonly globalLod: LodLevel
    readonly edgeOpacity: number
    readonly selectedIds: ReadonlySet<string>
    readonly selectedEdgeId: string | null
    readonly hoverNodeId: string | null
    readonly hoverEdgeId: string | null
    readonly highlightedEdgeIds: ReadonlySet<string>
  },
): void {
  const W = viewport.width
  const H = viewport.height
  const zoom = viewport.zoom
  const margin = 40
  const hasFocus = options.hoverNodeId !== null
    || options.selectedEdgeId !== null
    || options.hoverEdgeId !== null
    || options.highlightedEdgeIds.size > 0

  const highlighted: number[] = []
  const historical: number[] = []

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineWidth = options.globalLod >= 2 ? 1.35 : 1.15
  ctx.strokeStyle = hasFocus ? palette.dimStroke : palette.baseStroke
  ctx.globalAlpha = hasFocus
    ? Math.max(0.24, Math.min(0.46, options.edgeOpacity * 0.45))
    : Math.max(0.34, Math.min(0.92, options.edgeOpacity * 0.94))
  ctx.beginPath()

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    if (e === undefined) continue
    const si = idToIndex.get(e.source)
    const ti = idToIndex.get(e.target)
    if (si === undefined || ti === undefined) continue
    const x1 = viewport.worldToScreenX(posX[si] ?? 0)
    const y1 = viewport.worldToScreenY(posY[si] ?? 0)
    const x2 = viewport.worldToScreenX(posX[ti] ?? 0)
    const y2 = viewport.worldToScreenY(posY[ti] ?? 0)
    if ((x1 < -margin && x2 < -margin) || (x1 > W + margin && x2 > W + margin)) continue
    if ((y1 < -margin && y2 < -margin) || (y1 > H + margin && y2 > H + margin)) continue

    const isActive = options.selectedEdgeId === e.id
      || options.hoverEdgeId === e.id
      || options.highlightedEdgeIds.has(e.id)
      || (options.hoverNodeId !== null && (e.source === options.hoverNodeId || e.target === options.hoverNodeId))
      || (options.selectedIds.size > 0 && (options.selectedIds.has(e.source) || options.selectedIds.has(e.target)))

    if (isActive) {
      highlighted.push(i)
      continue
    }
    if (!e.active) {
      historical.push(i)
      continue
    }

    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
  }
  ctx.stroke()

  if (historical.length > 0) {
    ctx.save()
    ctx.setLineDash([5, 4])
    ctx.strokeStyle = palette.historicalStroke
    ctx.globalAlpha = hasFocus ? 0.30 : 0.62
    ctx.lineWidth = 1.15
    ctx.beginPath()
    for (let k = 0; k < historical.length; k++) {
      const idx = historical[k] ?? 0
      const e = edges[idx]
      if (e === undefined) continue
      const si = idToIndex.get(e.source)
      const ti = idToIndex.get(e.target)
      if (si === undefined || ti === undefined) continue
      ctx.moveTo(viewport.worldToScreenX(posX[si] ?? 0), viewport.worldToScreenY(posY[si] ?? 0))
      ctx.lineTo(viewport.worldToScreenX(posX[ti] ?? 0), viewport.worldToScreenY(posY[ti] ?? 0))
    }
    ctx.stroke()
    ctx.restore()
  }

  if (highlighted.length > 0) {
    ctx.globalAlpha = 0.96
    ctx.strokeStyle = palette.activeStroke
    ctx.fillStyle = palette.activeStroke
    ctx.lineWidth = 1.95

    for (let k = 0; k < highlighted.length; k++) {
      const idx = highlighted[k] ?? 0
      const e = edges[idx]
      if (e === undefined) continue
      const si = idToIndex.get(e.source)
      const ti = idToIndex.get(e.target)
      if (si === undefined || ti === undefined) continue
      const x1 = viewport.worldToScreenX(posX[si] ?? 0)
      const y1 = viewport.worldToScreenY(posY[si] ?? 0)
      const x2 = viewport.worldToScreenX(posX[ti] ?? 0)
      const y2 = viewport.worldToScreenY(posY[ti] ?? 0)
      const dx = x2 - x1
      const dy = y2 - y1
      const dist = Math.hypot(dx, dy)
      if (dist < 1) continue

      const r1 = computeScreenRadius(baseRadii[si] ?? 8, zoom) + 2
      const r2 = computeScreenRadius(baseRadii[ti] ?? 8, zoom) + 3
      const ux = dx / dist
      const uy = dy / dist
      const sx = x1 + ux * r1
      const sy = y1 + uy * r1
      const tx = x2 - ux * r2
      const ty = y2 - uy * r2

      ctx.save()
      if (!e.active) ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.lineTo(tx, ty)
      ctx.stroke()
      ctx.restore()

      if (dist > r1 + r2 + 14) {
        const head = 6
        const angle = Math.atan2(dy, dx)
        ctx.beginPath()
        ctx.moveTo(tx, ty)
        ctx.lineTo(tx - head * Math.cos(angle - 0.42), ty - head * Math.sin(angle - 0.42))
        ctx.lineTo(tx - head * Math.cos(angle + 0.42), ty - head * Math.sin(angle + 0.42))
        ctx.closePath()
        ctx.fill()
      }
    }
  }

  ctx.restore()
}

/**
 * Render collision-free edge relation pills computed by {@link LabelLayoutEngine}.
 * @param ctx - Canvas 2D context.
 * @param labels - placed edge labels.
 * @param palette - resolved edge theme colors.
 */
export function drawEdgeLabels(
  ctx: CanvasRenderingContext2D,
  labels: readonly PlacedEdgeLabel[],
  palette: EdgeThemePalette,
): void {
  if (labels.length === 0) return
  ctx.save()
  ctx.font = '400 11px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (let i = 0; i < labels.length; i++) {
    const lbl = labels[i]
    if (lbl === undefined || lbl.opacity <= 0.02) continue
    ctx.globalAlpha = lbl.opacity
    ctx.fillStyle = palette.labelBg
    const r = lbl.rect
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(r.x, r.y, r.w, r.h, 4)
    } else {
      ctx.rect(r.x, r.y, r.w, r.h)
    }
    ctx.fill()
    ctx.fillStyle = lbl.emphasized ? palette.labelActive : palette.labelText
    ctx.fillText(lbl.text, lbl.x, lbl.y + 0.5)
  }

  ctx.restore()
}

/**
 * Hit-test a screen point against visible edges within a 7px perpendicular radius.
 * @param sx - screen x coordinate.
 * @param sy - screen y coordinate.
 * @param viewport - active viewport.
 * @param edges - visible graph edges.
 * @param posX - node world X array.
 * @param posY - node world Y array.
 * @param idToIndex - node id to buffer index map.
 * @returns closest edge id or null.
 */
export function hitTestEdge(
  sx: number,
  sy: number,
  viewport: GraphViewport,
  edges: readonly MemoryGraphEdge[],
  posX: Float64Array,
  posY: Float64Array,
  idToIndex: ReadonlyMap<string, number>,
): string | null {
  if (edges.length > 4000 && viewport.zoom < 0.8) return null
  let bestId: string | null = null
  let bestD2 = 7 * 7

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    if (e === undefined) continue
    const si = idToIndex.get(e.source)
    const ti = idToIndex.get(e.target)
    if (si === undefined || ti === undefined) continue
    const x1 = viewport.worldToScreenX(posX[si] ?? 0)
    const y1 = viewport.worldToScreenY(posY[si] ?? 0)
    const x2 = viewport.worldToScreenX(posX[ti] ?? 0)
    const y2 = viewport.worldToScreenY(posY[ti] ?? 0)
    if (sx < Math.min(x1, x2) - 8 || sx > Math.max(x1, x2) + 8) continue
    if (sy < Math.min(y1, y2) - 8 || sy > Math.max(y1, y2) + 8) continue

    const dx = x2 - x1
    const dy = y2 - y1
    const len2 = dx * dx + dy * dy
    if (len2 < 1) continue
    const t = Math.max(0.08, Math.min(0.92, ((sx - x1) * dx + (sy - y1) * dy) / len2))
    const px = x1 + t * dx
    const py = y1 + t * dy
    const d2 = (sx - px) * (sx - px) + (sy - py) * (sy - py)
    if (d2 < bestD2) {
      bestD2 = d2
      bestId = e.id
    }
  }
  return bestId
}
