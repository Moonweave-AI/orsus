/**
 * What a command-line agent asks for, and the answer of the autonomy rules.
 * @module @moonweaveai/orsus-experimental-autonomy/harness-action-types
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import type { ApprovalDecisionOrigin, ApprovalDetails } from '@moonweaveai/orsus-user-approval'
import type { PermissionMode } from './risk-policy.ts'

/** What a command-line agent wants to do. Structurally the `HarnessAction` of `orsus-subagent`, which this package does not depend on. */
export type HarnessActionInput =
  | { readonly kind: 'command'; readonly command: string; readonly cwd?: string }
  | { readonly kind: 'write'; readonly paths: readonly string[] }
  | { readonly kind: 'read'; readonly paths: readonly string[] }
  | { readonly kind: 'fetch'; readonly url: string }
  | { readonly kind: 'other'; readonly input?: unknown }

/** A command-line agent that no Session started, such as one a person started on the Agents page. */
export interface HarnessWorkerRun {
  /** Id of the run; answers "for this session" last as long as it. */
  readonly id: string
  /** Permission mode of the run. */
  readonly permissionMode: PermissionMode
  /** Folder chosen for the run, which "from now on" answers belong to; defaults to the directory it works in. */
  readonly folder?: string
  /** What a person wrote to this worker, oldest first. The reviewer takes each entry as a human instruction. */
  readonly task: readonly string[]
}

/** What every permission question of a command-line agent says. */
interface HarnessActionQuestion {
  /** Id of the command-line agent, for example `codex`. */
  readonly harnessId: string
  /** Name that the command-line agent gives the action. */
  readonly toolName: string
  /** The action itself. */
  readonly action: HarnessActionInput
  /** Directory the command-line agent works in; it may write there. */
  readonly cwd?: string
  /** Reason shown when a person is asked. */
  readonly reason: string
  /** Cancels the review. */
  readonly signal?: AbortSignal
}

/** One permission question of a command-line agent, asked for a Session or for a run without one. */
export type HarnessActionRequest = HarnessActionQuestion & (
  | {
    /** Agent whose Session started the command-line agent. */
    readonly agent: Agent
    /** Input of the running turn that the Session log does not hold yet; the reviewer reads it after the log. */
    readonly pendingInput?: readonly UserMessage[]
    readonly run?: never
  }
  | {
    /** The run itself, when no Session started it. */
    readonly run: HarnessWorkerRun
    readonly agent?: never
  }
)

/** The answer to a {@link HarnessActionRequest}. */
export type HarnessActionDecision =
  | { readonly action: 'allow'; readonly reason: string; readonly origin: ApprovalDecisionOrigin }
  | { readonly action: 'deny'; readonly reason: string }
  | {
    readonly action: 'ask'
    /** Fields for the approval card. */
    readonly details: Pick<ApprovalDetails,
      | 'displayReason' | 'riskTier' | 'riskLevel' | 'riskReason' | 'impactScope' | 'matchedRule' | 'similar' | 'capability'
      | 'freshApproval'>
    /**
     * Store the person's lasting answer; it does nothing for a question without `similar`.
     * @param scope - lifetime the person chose.
     * @param grantedBy - principal id of the person, when known.
     */
    remember(scope: 'session' | 'always', grantedBy?: string): Promise<void>
  }
