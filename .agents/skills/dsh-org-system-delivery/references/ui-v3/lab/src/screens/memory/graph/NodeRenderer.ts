/**
 * LOD-Aware Node, Lucide Object Icon & Label Renderer (`NodeRenderer.ts`).
 * Draws crisp monochrome/restrained-community nodes with embedded Lucide icons at L2/L3,
 * subtle hover dimming, restrained violet selection rings, and collision-free labels.
 */
import { drawLucideIconOnCanvas } from '../design/icons.tsx'
import type { GraphColorMode } from '../state/graphStore.ts'
import type { GraphNodeData } from '../state/memoryStore.ts'
import type { GraphViewport } from './GraphViewport.ts'
import type { PlacedCommunityLabel, PlacedNodeLabel } from './LabelLayoutEngine.ts'
import { computeScreenRadius } from './SemanticZoomManager.ts'

export interface NodeThemePalette {
  readonly bg: string
  readonly surface: string
  readonly neutralNode: string
  readonly accent: string
  readonly border: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly labelHalo: string
  readonly iconInk: string
  readonly commColors: readonly string[]
}

export function drawNodes(
  ctx: CanvasRenderingContext2D,
  viewport: GraphViewport,
  nodes: readonly GraphNodeData[],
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
  const hasHover = options.hoverNodeId !== null && options.hoverNeighbors !== null

  ctx.save()

  for (let i = 0; i < nodes.length; i++) {
    const sx = viewport.worldToScreenX(posX[i]!)
    const sy = viewport.worldToScreenY(posY[i]!)
    if (sx < -margin || sx > W + margin || sy < -margin || sy > H + margin) continue

    const node = nodes[i]!
    const sr = computeScreenRadius(baseRadii[i]!, zoom)
    const isSel = options.selectedIds.has(node.id)
    const isHov = options.hoverNodeId === node.id
    const isMatch = options.matchedIds.has(node.id)
    const isFocus = options.localFocusId === node.id
    const dimmed = hasHover && !isHov && !isSel && !options.hoverNeighbors!.has(node.id)

    const baseFill = options.colorMode === 'community'
      ? (palette.commColors[node.communityIndex % palette.commColors.length] ?? palette.neutralNode)
      : palette.neutralNode

    ctx.globalAlpha = dimmed ? 0.16 : 1

    // Selection or focus ring (single restrained violet accent — no neon glow!)
    if (isSel || isHov || isFocus || isMatch) {
      ctx.beginPath()
      ctx.arc(sx, sy, sr + (isSel || isFocus ? 3.5 : 2.5), 0, Math.PI * 2)
      ctx.strokeStyle = palette.accent
      ctx.lineWidth = isSel || isFocus ? 2 : 1.35
      ctx.stroke()
    }

    // L2/L3 detailed object node with embedded Lucide vector icon
    if (sr >= 10.5) {
      ctx.beginPath()
      ctx.arc(sx, sy, sr, 0, Math.PI * 2)
      ctx.fillStyle = palette.surface
      ctx.fill()
      ctx.lineWidth = isSel || isHov ? 1.8 : 1.25
      ctx.strokeStyle = isSel || isHov ? palette.accent : baseFill
      ctx.stroke()

      const iconSize = Math.max(10, Math.min(18, sr * 1.05))
      drawLucideIconOnCanvas(
        ctx,
        node.icon,
        sx,
        sy,
        iconSize,
        isSel || isHov ? palette.accent : baseFill,
        1.85,
      )
    } else {
      // L0/L1 clean dot node
      ctx.beginPath()
      ctx.arc(sx, sy, sr, 0, Math.PI * 2)
      ctx.fillStyle = isSel || isHov ? palette.accent : baseFill
      ctx.fill()
    }
  }

  ctx.restore()
}

/** Draw collision-free community & node labels computed by LabelLayoutEngine. */
export function drawLabels(
  ctx: CanvasRenderingContext2D,
  nodeLabels: readonly PlacedNodeLabel[],
  communityLabels: readonly PlacedCommunityLabel[],
  palette: NodeThemePalette,
): void {
  ctx.save()

  // 1. Macro Community Labels (L0/L1)
  if (communityLabels.length > 0) {
    ctx.font = '600 12px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let i = 0; i < communityLabels.length; i++) {
      const c = communityLabels[i]!
      if (c.opacity <= 0.02) continue
      ctx.globalAlpha = c.opacity * 0.85
      ctx.lineWidth = 3.5
      ctx.strokeStyle = palette.labelHalo
      ctx.strokeText(c.text, c.x, c.y)
      ctx.fillStyle = palette.textSecondary
      ctx.fillText(c.text, c.x, c.y)
    }
  }

  // 2. Progressive Node Labels (Tier 1: Title, Tier 2: +Type, Tier 3: +Type · Scope)
  ctx.textBaseline = 'top'
  for (let i = 0; i < nodeLabels.length; i++) {
    const lbl = nodeLabels[i]!
    if (lbl.opacity <= 0.02) continue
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
    ctx.fillStyle = lbl.emphasized ? palette.textPrimary : palette.textPrimary
    ctx.fillText(lbl.title, tx, ty)

    const sub = lbl.attrLabel ?? lbl.typeLabel
    if (sub) {
      ctx.font = '400 11px Inter, "PingFang SC", "Noto Sans SC", system-ui, sans-serif'
      ctx.strokeText(sub, tx, ty + 15)
      ctx.fillStyle = palette.textSecondary
      ctx.fillText(sub, tx, ty + 15)
    }
  }

  ctx.restore()
}
