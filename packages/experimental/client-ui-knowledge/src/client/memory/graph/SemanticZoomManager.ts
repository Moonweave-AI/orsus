/** Space-aware continuous semantic zoom and level-of-detail (LOD) helpers for the Knowledge Graph. */

/** Continuous semantic zoom level from macro overview (0) to detailed reading (3). */
export type LodLevel = 0 | 1 | 2 | 3

/** Per-node LOD evaluation result driven by projected screen size and local neighbor spacing. */
export interface NodeLodMetrics {
  readonly screenRadius: number
  readonly lod: LodLevel
  readonly showIcon: boolean
  readonly maxLabelTier: 0 | 1 | 2 | 3
}

/**
 * Compute sub-linear screen radius so nodes stay legible at low zoom without exploding at high zoom.
 * @param baseRadius - unscaled node radius in world units.
 * @param zoom - current viewport zoom factor.
 * @returns clamped screen radius in CSS pixels.
 */
export function computeScreenRadius(baseRadius: number, zoom: number): number {
  const scaled = baseRadius * Math.pow(Math.max(0.05, zoom), 0.56)
  return Math.max(2.4, Math.min(28, scaled))
}

/**
 * Evaluate per-node LOD tier based on projected screen radius, nearest-neighbor spacing, and focus state.
 * @param screenRadius - projected node radius in CSS pixels.
 * @param nearestNeighborDistPx - distance in CSS pixels to the closest visible neighbor.
 * @param isFocused - true when selected, hovered, matched, or directly adjacent to focus.
 * @returns node LOD metrics controlling icon and label tier rendering.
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
  if (screenRadius >= 18 && nearestNeighborDistPx >= 96) {
    return { screenRadius, lod: 3, showIcon: true, maxLabelTier: 3 }
  }
  if (screenRadius >= 11.5 && nearestNeighborDistPx >= 56) {
    return { screenRadius, lod: 2, showIcon: true, maxLabelTier: 2 }
  }
  if (screenRadius >= 5.5 && nearestNeighborDistPx >= 26) {
    return { screenRadius, lod: 1, showIcon: false, maxLabelTier: 1 }
  }
  return { screenRadius, lod: 0, showIcon: false, maxLabelTier: 0 }
}

/**
 * Evaluate representative global LOD for coarse edge batching and macro cluster labels.
 * @param zoom - active viewport zoom.
 * @param visibleNodeCount - number of nodes in view.
 * @param viewportAreaPx - viewport width multiplied by height in CSS pixels.
 * @returns global LOD tier.
 */
export function computeGlobalLod(zoom: number, visibleNodeCount: number, viewportAreaPx: number): LodLevel {
  const avgAreaPerNode = viewportAreaPx / Math.max(1, visibleNodeCount)
  if (zoom >= 2.1 && avgAreaPerNode >= 18_000) return 3
  if (zoom >= 0.95 && avgAreaPerNode >= 5_500) return 2
  if (zoom >= 0.42 && avgAreaPerNode >= 1_600) return 1
  return 0
}
