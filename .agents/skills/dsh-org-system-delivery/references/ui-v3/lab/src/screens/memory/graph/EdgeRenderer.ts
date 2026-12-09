/**
 * LOD-Aware Edge Renderer & Hit-Tester (`EdgeRenderer.ts`).
 * Supports fast single-path batched drawing for 10,000+ edges at L0, crisp directional arrowheads
 * at L2/L3, restrained accent focus highlights, and collision-free edge labels.
 */
import type { GraphEdgeData } from '../state/memoryStore.ts'
import type { GraphViewport } from './GraphViewport.ts'
import type { PlacedEdgeLabel } from './LabelLayoutEngine.ts'
import { computeScreenRadius, type LodLevel } from './SemanticZoomManager.ts'

export interface EdgeThemePalette {
  readonly baseStroke: string
  readonly dimStroke: string
  readonly activeStroke: string
  readonly labelText: string
  readonly labelActive: string
  readonly labelBg: string
}

export function drawEdges(
  ctx: CanvasRenderingContext2D,
  viewport: GraphViewport,
  edges: readonly GraphEdgeData[],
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
  },
): void {
  const W = viewport.width
  const H = viewport.height
  const zoom = viewport.zoom
  const margin = 40
  const hasFocus = options.hoverNodeId !== null || options.selectedEdgeId !== null || options.hoverEdgeId !== null

  // Fast batched path for background / normal edges (crucial for 10,000+ edges!)
  const highlighted: number[] = []
  ctx.save()
  ctx.lineWidth = options.globalLod >= 2 ? 1.15 : 0.85
  ctx.strokeStyle = hasFocus ? palette.dimStroke : palette.baseStroke
  ctx.globalAlpha = hasFocus ? Math.min(0.35, options.edgeOpacity * 0.45) : options.edgeOpacity
  ctx.beginPath()

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const si = idToIndex.get(e.source)
    const ti = idToIndex.get(e.target)
    if (si === undefined || ti === undefined) continue
    const x1 = viewport.worldToScreenX(posX[si]!)
    const y1 = viewport.worldToScreenY(posY[si]!)
    const x2 = viewport.worldToScreenX(posX[ti]!)
    const y2 = viewport.worldToScreenY(posY[ti]!)
    if ((x1 < -margin && x2 < -margin) || (x1 > W + margin && x2 > W + margin)) continue
    if ((y1 < -margin && y2 < -margin) || (y1 > H + margin && y2 > H + margin)) continue

    const isActive =
      options.selectedEdgeId === e.id ||
      options.hoverEdgeId === e.id ||
      (options.hoverNodeId !== null && (e.source === options.hoverNodeId || e.target === options.hoverNodeId)) ||
      (options.selectedIds.size > 0 && (options.selectedIds.has(e.source) || options.selectedIds.has(e.target)))

    if (isActive) {
      highlighted.push(i)
      continue
    }

    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
  }
  ctx.stroke()

  // Draw highlighted / focused edges with crisp accent & directional arrow when legible
  if (highlighted.length > 0) {
    ctx.globalAlpha = 0.92
    ctx.strokeStyle = palette.activeStroke
    ctx.fillStyle = palette.activeStroke
    ctx.lineWidth = 1.65

    for (let k = 0; k < highlighted.length; k++) {
      const e = edges[highlighted[k]!]!
      const si = idToIndex.get(e.source)!
      const ti = idToIndex.get(e.target)!
      const x1 = viewport.worldToScreenX(posX[si]!)
      const y1 = viewport.worldToScreenY(posY[si]!)
      const x2 = viewport.worldToScreenX(posX[ti]!)
      const y2 = viewport.worldToScreenY(posY[ti]!)
      const dx = x2 - x1
      const dy = y2 - y1
      const dist = Math.hypot(dx, dy)
      if (dist < 1) continue

      const r1 = computeScreenRadius(baseRadii[si]!, zoom) + 2
      const r2 = computeScreenRadius(baseRadii[ti]!, zoom) + 3
      const ux = dx / dist
      const uy = dy / dist
      const sx = x1 + ux * r1
      const sy = y1 + uy * r1
      const tx = x2 - ux * r2
      const ty = y2 - uy * r2

      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.lineTo(tx, ty)
      ctx.stroke()

      // Subtle directional arrowhead when line is long enough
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

/** Render deconflicted edge predicate pills computed by LabelLayoutEngine. */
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
    const lbl = labels[i]!
    if (lbl.opacity <= 0.02) continue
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

/** Hit-test screen point against visible edges (returns closest edge id within 7px). */
export function hitTestEdge(
  sx: number,
  sy: number,
  viewport: GraphViewport,
  edges: readonly GraphEdgeData[],
  posX: Float64Array,
  posY: Float64Array,
  idToIndex: ReadonlyMap<string, number>,
): string | null {
  let bestId: string | null = null
  let bestD2 = 7 * 7
  const maxCheck = edges.length > 4000 ? 0 : edges.length // avoid O(E) hit lag on extreme 10k edges unless zoomed
  const zoom = viewport.zoom
  const checkAll = maxCheck > 0 || zoom >= 0.8

  if (!checkAll) return null

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const si = idToIndex.get(e.source)
    const ti = idToIndex.get(e.target)
    if (si === undefined || ti === undefined) continue
    const x1 = viewport.worldToScreenX(posX[si]!)
    const y1 = viewport.worldToScreenY(posY[si]!)
    const x2 = viewport.worldToScreenX(posX[ti]!)
    const y2 = viewport.worldToScreenY(posY[ti]!)
    // Fast AABB reject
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
