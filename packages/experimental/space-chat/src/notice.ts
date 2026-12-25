/** Message records the Host writes into a chat, shared by Host and browser: requests to a person and an Agent's steps. */

/**
 * A request the Host wrote to a person, typed so each reader renders it in their own language. The message
 * `content` stays the English text of the same facts, for agents and search.
 */
export interface ChatNotice {
  readonly verb: 'waveGate' | 'waveReview' | 'waveRequest'
  /** Display name of the person asked. */
  readonly actor: string
  /** Request text, the names whose findings to review, or a written prompt, by verb. */
  readonly title: string
  /** Results of the steps the request waited for. */
  readonly slices?: readonly {
    readonly who: string
    /** Result text; empty when a failed or stopped step left none. */
    readonly summary: string
    readonly state?: 'failed' | 'stopped' | undefined
  }[] | undefined
}

/** One persisted execution trace step attached to an Agent's chat reply. */
export interface ChatTraceStep {
  /** Tool or action name executed during the turn. */
  readonly tool: string
  /** Concise human-readable summary of what the step did or produced. */
  readonly summary?: string | undefined
  /** Referenced `orsus://` entity URIs touched or produced in this step. */
  readonly entityUris?: readonly string[] | undefined
  /** Step execution duration in milliseconds when measured. */
  readonly durationMs?: number | undefined
  /** Collaborating resident ids involved in this step, when applicable. */
  readonly collaboratingResidents?: readonly string[] | undefined
  /** Optional user-visible Work Session id (never an internal `resident-*` thread id). */
  readonly workSessionId?: string | undefined
  /** Optional durable message sequence or turn index inside `workSessionId`. */
  readonly turnSeq?: number | undefined
  /** Outcome status of this trace step. */
  readonly status?: 'done' | 'error' | undefined
}
