/** Pure heartbeat rank and autonomy peak shared by the Host controller and client tests. */

import type { OrgAutonomyLevel, OrgHeartbeat } from './types.ts'

const HEARTBEAT_RANK: Readonly<Record<OrgHeartbeat, number>> = { idle: 0, running: 1, warning: 2 }

/**
 * Pick the worse of two heartbeat states: warning, then running, then idle.
 * @param left - first state.
 * @param right - second state.
 * @returns the state with the higher rank.
 */
export function worseHeartbeat(left: OrgHeartbeat, right: OrgHeartbeat): OrgHeartbeat {
  return HEARTBEAT_RANK[left] >= HEARTBEAT_RANK[right] ? left : right
}

/**
 * Highest autonomy level in a charter matrix. An empty matrix has no level.
 * @param matrix - action category to level.
 * @returns the maximum level, or `undefined` when the matrix is empty.
 */
export function peakAutonomy(matrix: Readonly<Record<string, number>> | undefined): OrgAutonomyLevel | undefined {
  const values = Object.values(matrix ?? {})
  if (values.length === 0) return undefined
  return Math.max(...values) as OrgAutonomyLevel
}
