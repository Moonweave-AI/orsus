/** Browser view of the authenticated Goals Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { GoalsView } from './types.ts'

/** Read-only browser port. */
export interface GoalsPort {
  /**
   * Read the north star and objectives without triggering binding refreshes.
   * @param signal - cancels an obsolete request.
   * @returns the view or an authentication, authorization, or query failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<GoalsView>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Goals in the explicitly configured Space. */
    goalsPage: GoalsPort
  }
}
