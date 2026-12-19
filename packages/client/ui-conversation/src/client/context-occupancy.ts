import type { ContextPressureProjection } from '@moonweaveai/orsus-token-meter/client'

/** Context usage rendered by conversation and Chat status surfaces. */
export interface ContextOccupancy {
  percent: number
  usedTokens: number
  contextWindow: number
}

/**
 * Resolve bounded display occupancy from independently updated pressure fields.
 * @param pressure - latest token-meter projection.
 * @returns occupancy, or null until numerator and capacity are known.
 */
export function contextOccupancy(
  pressure: ContextPressureProjection | undefined,
): ContextOccupancy | null {
  const rawUsed = pressure?.projectedTokens ?? pressure?.pressureTokens
  const contextWindow = pressure?.contextWindow
  if (
    rawUsed === undefined
    || contextWindow === undefined
    || !Number.isFinite(rawUsed)
    || !Number.isFinite(contextWindow)
    || contextWindow <= 0
  ) {
    return null
  }
  const usedTokens = Math.max(0, rawUsed)
  return {
    percent: Math.min(100, Math.round(usedTokens / contextWindow * 100)),
    usedTokens,
    contextWindow,
  }
}
