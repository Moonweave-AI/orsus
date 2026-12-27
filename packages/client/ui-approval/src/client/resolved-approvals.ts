/** Live record of the latest answered approval per Session, shown as a folded row. */
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ApprovalDecision, ApprovalGrantScope } from './contract/slots.ts'

/** One answered approval. The Session log already records the outcome; this record only keeps the card visible until reload. */
export interface ResolvedApproval {
  /** Render identity of the answered request. */
  readonly key: string
  /** Tool that asked. */
  readonly toolName: string
  /** Decision given. */
  readonly outcome: ApprovalDecision
  /** Unix epoch ms when the decision was given. */
  readonly time: number
  /** How far the answer reaches; `not-kept` when the Host did not store the standing answer the person chose. */
  readonly scope: ApprovalGrantScope | 'not-kept'
}

/** Latest resolved approval per Session. */
export type ResolvedApprovalSnapshot = ReadonlyMap<SessionId, ResolvedApproval>

/** Observable holder of {@link ResolvedApprovalSnapshot}; entries live only for this Client lifetime. */
export class ResolvedApprovals implements HostObservable<ResolvedApprovalSnapshot> {
  #value: ResolvedApprovalSnapshot = new Map()
  readonly #listeners = new Set<() => void>()

  /** @returns the current map; identity changes on every update. */
  getSnapshot = (): ResolvedApprovalSnapshot => this.#value

  /**
   * @param listener - called after each update.
   * @returns unsubscribe function.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /**
   * Replace the Session's folded row with a newly answered approval.
   * @param sessionId - owning Session.
   * @param entry - the answered approval.
   */
  record(sessionId: SessionId, entry: ResolvedApproval): void {
    this.#publish(new Map(this.#value).set(sessionId, entry))
  }

  /**
   * Remove the Session's folded row.
   * @param sessionId - owning Session.
   */
  dismiss(sessionId: SessionId): void {
    if (!this.#value.has(sessionId)) return
    const next = new Map(this.#value)
    next.delete(sessionId)
    this.#publish(next)
  }

  #publish(next: ResolvedApprovalSnapshot): void {
    this.#value = next
    for (const listener of this.#listeners) listener()
  }
}
