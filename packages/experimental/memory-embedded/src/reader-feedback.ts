/** Typed effects of a reader feedback event after exact Context Pack attribution. */
import type { FsrsMemoryState, QualifiedNamespace } from './types.ts'

/** A presented, used version eligible for task utility or an explicit review. */
export interface ReaderFeedbackTarget {
  readonly memory_type: 'fact' | 'episode' | 'procedure'
  readonly memory_id: string
  readonly version_id: string
  readonly revision: number
  readonly namespace: QualifiedNamespace
  readonly reward: number | null
  readonly rating?: 1 | 2 | 3 | 4 | undefined
}

/** Candidate effects and the read epochs to recheck inside the feedback transaction. */
export interface ReaderFeedbackEffects {
  readonly targets: readonly ReaderFeedbackTarget[]
  readonly scope_epochs: Readonly<Record<string, number>>
  readonly writable_namespaces: readonly QualifiedNamespace[]
  /** Deterministic transition for a trusted explicit probe. */
  readonly review: (before: FsrsMemoryState | null, rating: 1 | 2 | 3 | 4, reviewedAt: string) => FsrsMemoryState
}

/** A previously admitted review with a stable logical identity. */
export interface ReaderProbe {
  readonly feedbackId: string
  readonly revision: number
  readonly occurredAt: string
  readonly rating: 1 | 2 | 3 | 4
}

/**
 * Estimate utility from observed rewards in the stable ledger order.
 * @param rewards - active individual rewards ordered by logical feedback ID.
 * @param eta - configured EMA learning rate.
 * @returns Estimate, or null when every observation was withdrawn.
 */
export function replayReaderUtility(rewards: readonly number[], eta: number): number | null {
  return rewards.reduce<number | null>((estimate, reward) => estimate === null ? reward : (1 - eta) * estimate + eta * reward, null)
}
