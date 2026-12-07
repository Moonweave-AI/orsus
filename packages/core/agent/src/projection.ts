import type { TurnBoundaryProjection } from './types.ts'
import type {} from '@moonweaveai/orsus-session-projection'

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    /** The agent session's open/last turn and step boundary facts (whole value). */
    turnBoundary: TurnBoundaryProjection
  }
}

export {}
