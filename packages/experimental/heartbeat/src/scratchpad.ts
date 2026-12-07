/**
 * Ephemeral heartbeat cycle scratchpad: isolates every heartbeat cycle's intermediate agenda, observations,
 * and suppression traces from the user's primary conversation thread.
 * @module @moonweaveai/orsus-experimental-heartbeat/scratchpad
 */

import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { HeartbeatTickId } from './ids.ts'
import type { TickOutcome } from './types.ts'

/** Classification of one entry written inside an ephemeral cycle scratchpad. */
export type ScratchpadEntryKind = 'agenda' | 'observation' | 'model-reply' | 'suppression' | 'error'

/** One structured entry recorded inside a {@link HeartbeatCycleScratchpad}. */
export interface ScratchpadEntry {
  /** Epoch milliseconds when the entry was recorded. */
  readonly at: number
  /** Role of the entry inside the cycle. */
  readonly kind: ScratchpadEntryKind
  /** Concise text content kept strictly off the primary conversation thread. */
  readonly text: string
}

/** Immutable snapshot of a cycle scratchpad for telemetry and Ambient UI inspection. */
export interface HeartbeatCycleScratchpadSnapshot {
  /** Unique identifier of this isolated scratchpad. */
  readonly id: string
  /** Tick associated with this cycle. */
  readonly tickId: HeartbeatTickId
  /** Resident or personal agent target that owns the cycle. */
  readonly residentId: ResidentId
  /** Epoch milliseconds when the scratchpad was opened. */
  readonly startedAt: number
  /** Epoch milliseconds when the scratchpad closed, or `undefined` while active. */
  readonly closedAt?: number | undefined
  /** Always `true`: scratchpad content never enters the user's primary conversation thread. */
  readonly isolated: true
  /** Whether the cycle has settled and its working scratchpad is sealed. */
  readonly closed: boolean
  /** Final outcome recorded when closing the cycle. */
  readonly outcome?: TickOutcome | undefined
  /** Entries captured during this isolated cycle. */
  readonly entries: readonly ScratchpadEntry[]
}

const DEFAULT_MAX_ENTRIES = 64

/**
 * Isolated per-cycle scratchpad context. Each heartbeat tick allocates a fresh instance that holds intermediate
 * agenda items, model responses, and silent-suppression notes without mutating the user's primary conversation.
 */
export class HeartbeatCycleScratchpad {
  private readonly items: ScratchpadEntry[] = []
  private sealed = false
  private sealedAt: number | undefined
  private finalOutcome: TickOutcome | undefined

  /**
   * @param id - unique scratchpad identifier.
   * @param tickId - associated tick id.
   * @param residentId - resident or personal agent id.
   * @param startedAt - epoch milliseconds when the cycle began.
   * @param maxEntries - upper bound on retained entries per scratchpad.
   */
  constructor(
    readonly id: string,
    readonly tickId: HeartbeatTickId,
    readonly residentId: ResidentId,
    readonly startedAt: number,
    private readonly maxEntries: number = DEFAULT_MAX_ENTRIES,
  ) {}

  /** Whether this scratchpad has been closed and sealed. */
  get closed(): boolean {
    return this.sealed
  }

  /**
   * Record one isolated scratchpad entry while the cycle is open; ignored after {@link close}.
   * @param kind - entry category.
   * @param text - entry text.
   * @param at - epoch milliseconds when recorded.
   */
  append(kind: ScratchpadEntryKind, text: string, at: number): void {
    if (this.sealed) return
    if (this.items.length >= this.maxEntries) this.items.shift()
    this.items.push({ at, kind, text })
  }

  /**
   * Seal the scratchpad once its cycle settles. Subsequent appends are ignored.
   * @param outcome - final tick outcome.
   * @param at - epoch milliseconds when closed.
   * @returns immutable snapshot of the sealed scratchpad.
   */
  close(outcome: TickOutcome, at: number): HeartbeatCycleScratchpadSnapshot {
    if (!this.sealed) {
      this.sealed = true
      this.sealedAt = at
      this.finalOutcome = outcome
    }
    return this.snapshot()
  }

  /**
   * Capture an immutable snapshot of this scratchpad.
   * @returns current scratchpad state.
   */
  snapshot(): HeartbeatCycleScratchpadSnapshot {
    return {
      id: this.id,
      tickId: this.tickId,
      residentId: this.residentId,
      startedAt: this.startedAt,
      ...(this.sealedAt === undefined ? {} : { closedAt: this.sealedAt }),
      isolated: true,
      closed: this.sealed,
      ...(this.finalOutcome === undefined ? {} : { outcome: this.finalOutcome }),
      entries: [...this.items],
    }
  }
}
