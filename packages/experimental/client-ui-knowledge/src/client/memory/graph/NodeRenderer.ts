/** LOD-aware node, embedded Lucide icon, and collision-free label renderer for the Knowledge Graph. */

import { drawNodeIconOnCanvas } from '../design/icons.tsx'
import type { GraphColorMode, MemoryGraphNode } from '../state/model.ts'
import type { GraphViewport } from './GraphViewport.ts'
import type { PlacedCommunityLabel, PlacedNodeLabel } from './LabelLayoutEngine.ts'
import { computeScreenRadius } from './SemanticZoomManager.ts'

/** Resolved node colors sampled from canonical `--dsw-*` and `--dsx-*` CSS tokens. */
export interface NodeThemePalette {
  readonly bg: string
  readonly surface: string
  readonly neutralNode: string
  readonly accent: string
  readonly border: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly labelHalo: string
  readonly commColors: readonly string[]
}

/**
 * Render visible graph nodes with embedded vector object icons at L2/L3 and restrained accent focus rings.
 * @param ctx - Canvas 2D context.
 * @param viewport - active camera viewport.
 * @param nodes - visible graph nodes.
 * @param posX - node world X array.
 * @param posY - node world Y array.
 * @param baseRadii - node base radii array.
 * @param palette - resolved theme palette.
 * @param options - selection, hover, search/PPR match, and Local focus options.
 */
export function drawNodes(
  ctx: CanvasRenderingContext2D,
  viewport: GraphViewport,
  nodes: readonly MemoryGraphNode[],
  posX: Float64Array,
  posY: Float64Array,
  baseRadii: Float64Array,
  palette: NodeThemePalette,
  options: {
    readonly colorMode: GraphColorMode
    readonly selectedIds: ReadonlySet<string>
    readonly hoverNodeId: string | null
    readonly hoverNeighbors: ReadonlySet<string> | null
    readonly matchedIds: ReadonlySet<string>
    readonly localFocusId: string | null
  },
): void {
  const W = viewport.width
  const H = viewport.height
  const zoom = viewport.zoom
  const margin = 36
  const hoverNeighbors = options.hoverNeighbors
  const hasHover = options.hoverNodeId !== null && hoverNeighbors !== null

  ctx.save()

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node === undefined) continue
    const sx = viewport.worldToScreenX(posX[i] ?? 0)
    const sy = viewport.worldToScreenY(posY[i] ?? 0)
    if (sx < -margin || sx > W + margin || sy < -margin || sy > H + margin) continue

    const sr = computeScreenRadius(baseRadii[i] ?? 8, zoom)
    const isSel = options.selectedIds.has(node.id)
    const isHov = options.hoverNodeId === node.id
    const isMatch = options.matchedIds.has(node.id)
    const isFocus = options.localFocusId === node.id
    const dimmed = hasHover && !isHov && !isSel && !hoverNeighbors.has(node.id)

    const baseFill = options.colorMode === 'community'
      ? (palette.commColors[node.communityIndex % palette.commColors.length] ?? palette.neutralNode)
      : palette.neutralNode

    ctx.globalAlpha = dimmed ? 0.16 : 1

    if (isSel || isHov || isFocus || isMatch) {
      ctx.beginPath()
      ctx.arc(sx, sy, sr + (isSel || isFocus ? 3.5 : 2.5), 0, Math.PI * 2)
      ctx.strokeStyle = palette.accent
      ctx.lineWidth = isSel || isFocus ? 2 : 1.35
      ctx.stroke()
    }

    if (sr >= 10.5) {
      ctx.beginPath()
      ctx.arc(sx, sy, sr, 0, Math.PI * 2)
      ctx.fillStyle = palette.surface
      ctx.fill()
      ctx.lineWidth = isSel || isHov ? 1.8 : 1.25
      ctx.strokeStyle = isSel || isHov ? palette.accent : baseFill
      ctx.stroke()

      const iconSize = Math.max(10, Math.min(18, sr * 1.05))
      drawNodeIconOnCanvas(
        ctx,
        node.icon,
        sx,
        sy,
        iconSize,
        isSel || isHov ? palette.accent : baseFill,
        1.85,
      )
    } else {
      ctx.beginPath()
      ctx.arc(sx, sy, sr, 0, Math.PI * 2)
      ctx.fillStyle = isSel || isHov ? palette.accent : baseFill
      ctx.fill()
    }
  }

  ctx.restore()
}

/**
 * Draw collision-free community macro labels and progressive node labels.
 * @param ctx - Canvas 2D context.
 * @param nodeLabels - placed node labels.
 * @param communityLabels - placed community labels.
 * @param palette - resolved theme palette.
 */
export function drawLabels(
  ctx: CanvasRenderingContext2D,
  nodeLabels: readonly PlacedNodeLabel[],
  communityLabels: readonly PlacedCommunityLabel[],
  palette: NodeThemePalette,
): void {
  ctx.save()

  if (communityLabels.length > 0) {
    ctx.font = '500 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let i = 0; i < communityLabels.length; i++) {
      const c = communityLabels[i]
      if (c === undefined || c.opacity <= 0.02) continue
      ctx.globalAlpha = c.opacity * 0.85
      ctx.lineWidth = 3.5
      ctx.strokeStyle = palette.labelHalo
      ctx.strokeText(c.text, c.x, c.y)
      ctx.fillStyle = palette.textSecondary
      ctx.fillText(c.text, c.x, c.y)
    }
  }

  ctx.textBaseline = 'top'
  for (let i = 0; i < nodeLabels.length; i++) {
    const lbl = nodeLabels[i]
    if (lbl === undefined || lbl.opacity <= 0.02) continue
    ctx.globalAlpha = lbl.opacity
    ctx.textAlign = lbl.align

    const tx = lbl.align === 'center' ? lbl.x : lbl.align === 'left' ? lbl.x + 2 : lbl.x - 2
    const ty = lbl.y + 2

    ctx.font = lbl.emphasized
      ? '500 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
      : '400 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
    ctx.lineWidth = 3.5
    ctx.lineJoin = 'round'
    ctx.strokeStyle = palette.labelHalo
    ctx.strokeText(lbl.title, tx, ty)
    ctx.fillStyle = palette.textPrimary
    ctx.fillText(lbl.title, tx, ty)

    const sub = lbl.attrLabel ?? lbl.typeLabel
    if (sub !== undefined) {
      ctx.font = '400 11px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
      ctx.strokeText(sub, tx, ty + 15)
      ctx.fillStyle = palette.textSecondary
      ctx.fillText(sub, tx, ty + 15)
    }
  }

  ctx.restore()
}
