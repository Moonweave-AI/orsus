/**
 * Continuous Space-Aware Semantic Zoom & LOD Manager (`SemanticZoomManager.ts`).
 *
 * Implements Section 04.2 internal LOD tiers (L0 Overview -> L1 Identify -> L2 Explore -> L3 Read)
 * driven by actual projected screen dimensions and local node density rather than manual buttons
 * or a single brittle zoom threshold. Also implements Sigma.js-inspired sub-linear screen radius scaling.
 */

export type LodLevel = 0 | 1 | 2 | 3

export interface NodeLodMetrics {
  readonly screenRadius: number
  readonly lod: LodLevel
  readonly showIcon: boolean
  readonly maxLabelTier: 0 | 1 | 2 | 3
}

/**
 * Sigma.js-style sub-linear screen radius scaling:
 * prevents nodes from vanishing into sub-pixel dust at low zoom or exploding at high zoom.
 */
export function computeScreenRadius(baseRadius: number, zoom: number): number {
  const scaled = baseRadius * Math.pow(Math.max(0.05, zoom), 0.56)
  return Math.max(2.2, Math.min(28, scaled))
}

/**
 * Evaluate continuous screen-space LOD for an individual node based on its actual
 * projected screen radius AND local nearest-neighbor distance (density).
 */
export function evaluateNodeLod(
  screenRadius: number,
  nearestNeighborDistPx: number,
  isFocused: boolean,
): NodeLodMetrics {
  if (isFocused) {
    return {
      screenRadius,
      lod: screenRadius >= 18 ? 3 : screenRadius >= 11 ? 2 : 1,
      showIcon: screenRadius >= 10,
      maxLabelTier: screenRadius >= 18 ? 3 : screenRadius >= 12 ? 2 : 1,
    }
  }

  // L3 Read: node is large and locally uncrowded -> name + type + key attribute
  if (screenRadius >= 18 && nearestNeighborDistPx >= 96) {
    return { screenRadius, lod: 3, showIcon: true, maxLabelTier: 3 }
  }

  // L2 Explore: node fits crisp Lucide object icon + name + type subtitle
  if (screenRadius >= 11.5 && nearestNeighborDistPx >= 56) {
    return { screenRadius, lod: 2, showIcon: true, maxLabelTier: 2 }
  }

  // L1 Identify: readable dot + name when space permits
  if (screenRadius >= 5.5 && nearestNeighborDistPx >= 26) {
    return { screenRadius, lod: 1, showIcon: false, maxLabelTier: 1 }
  }

  // L0 Overview: macro structure & community labels only
  return { screenRadius, lod: 0, showIcon: false, maxLabelTier: 0 }
}

/** Global representative LOD (for telemetry and coarse edge rendering strategy). */
export function computeGlobalLod(zoom: number, visibleNodeCount: number, viewportAreaPx: number): LodLevel {
  const avgAreaPerNode = viewportAreaPx / Math.max(1, visibleNodeCount)
  if (zoom >= 2.1 && avgAreaPerNode >= 18_000) return 3
  if (zoom >= 0.95 && avgAreaPerNode >= 5_500) return 2
  if (zoom >= 0.42 && avgAreaPerNode >= 1_600) return 1
  return 0
}
