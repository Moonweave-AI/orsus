import type { TurnBoundaryProjection } from './types.ts'
import type {} from '@moonweaveai/cantilune-session-projection'

declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    /** The agent session's open/last turn and step boundary facts (whole value). */
    turnBoundary: TurnBoundaryProjection
  }
}

export {}
