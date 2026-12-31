/**
 * Browser-safe canonical data types for Orsus multi-harness discovery,
 * scheduling, worktree fan-out, normalized event streaming, and fleet RPC.
 *
 * @module @moonweaveai/orsus-subagent/harness-types
 */

/** Canonical harness family identifier: one per catalogued command-line agent, plus user-added ones. */
export type HarnessFamily =
  | 'orsus' | 'claude-code' | 'codex' | 'gemini-cli' | 'antigravity' | 'opencode' | 'cursor' | 'grok' | 'copilot'
  | 'qwen' | 'kimi' | 'goose' | 'amp' | 'cline' | 'auggie' | 'crush' | 'droid' | 'pi' | 'aider' | 'acp-custom'

/** All canonical harness family identifiers in display order. */
export const HARNESS_FAMILIES: readonly HarnessFamily[] = [
  'orsus', 'claude-code', 'codex', 'gemini-cli', 'antigravity', 'opencode', 'cursor', 'grok', 'copilot',
  'qwen', 'kimi', 'goose', 'amp', 'cline', 'auggie', 'crush', 'droid', 'pi', 'aider', 'acp-custom',
] as const

/** Health state reported by live harness probing. */
export type HarnessHealthState = 'ready' | 'unauthenticated' | 'missing' | 'degraded'

/** Pre-task readiness state surfaced before starting a worker on a CLI agent. */
export type HarnessReadinessState = 'ready' | 'not-installed' | 'wsl-only' | 'needs-sign-in' | 'needs-update' | 'degraded'

/** Underlying transport protocol used to execute a harness. */
export type HarnessProtocol = 'native' | 'claude-sdk' | 'codex-app-server' | 'acp' | 'stream-json' | 'cli'

/** Individual capability flags advertised by a harness descriptor. */
export type HarnessCapabilityKey =
  | 'streaming'
  | 'worktree'
  | 'steer'
  | 'approvalForwarding'
  | 'mcp'
  | 'structuredDiff'

/** All capability keys in canonical display order. */
export const HARNESS_CAPABILITY_KEYS: readonly HarnessCapabilityKey[] = [
  'streaming',
  'worktree',
  'steer',
  'approvalForwarding',
  'mcp',
  'structuredDiff',
] as const

/** Capability matrix exposed by every discovered or custom harness. */
export interface HarnessCapabilities {
  /** Emits incremental output chunks during execution. */
  readonly streaming: boolean
  /** Runs cleanly inside an isolated Git worktree directory. */
  readonly worktree: boolean
  /** Accepts mid-run steering messages. */
  readonly steer: boolean
  /** Forwards permission/approval prompts to Orsus `ctx.approval`. */
  readonly approvalForwarding: boolean
  /** Supports MCP tool/server integration. */
  readonly mcp: boolean
  /** Captures structured patch/diff telemetry. */
  readonly structuredDiff: boolean
}

/** Redacted authentication readiness metadata (never exposes secret values). */
export interface HarnessAuthStatus {
  /** Whether the harness has usable credentials or native session access. */
  readonly ready: boolean
  /** Redacted mechanism by which auth readiness was detected. */
  readonly method: 'native' | 'env' | 'cli-session' | 'none'
  /** Safe human-readable summary naming only the mechanism or env var key. */
  readonly detail?: string | undefined
}

/** One model a CLI offers. */
export interface HarnessModelOption {
  readonly id: string
  readonly name: string
}

/** Authoritative snapshot of one built-in or user-registered harness. */
export interface HarnessDescriptor {
  /** True when the Host has a launcher for this protocol, independent of CLI installation. */
  readonly launcherAvailable?: boolean | undefined
  /** Unique harness identifier (e.g. `orsus`, `claude-code`, `codex`, `opencode`, `antigravity`, `gemini-cli`, or custom). */
  readonly id: string
  /** Canonical family classification. */
  readonly family: HarnessFamily
  /** Human-readable display label. */
  readonly displayName: string
  /** Concise summary of the harness runtime. */
  readonly description: string
  /** Transport protocol used to drive runs. */
  readonly protocol: HarnessProtocol
  /** Executable command name or path (`orsus`, `claude`, `codex`, `opencode`, `agy`, `gemini`, or custom). */
  readonly command: string
  /** Fixed CLI arguments appended when launching the harness. */
  readonly args: readonly string[]
  /** Matching `ctx.subagents` provider name when mounted as a subagent backend. */
  readonly providerName: string
  /** True for user-registered custom ACP/CLI harnesses. */
  readonly custom: boolean
  /** Feature capability matrix. */
  readonly capabilities: HarnessCapabilities
  /** Latest probed health state. */
  readonly health: HarnessHealthState
  /** What the person has to do before a task, if anything; `wsl-only` is a copy inside WSL, which is not started. */
  readonly readiness?: HarnessReadinessState | undefined
  /** Whether the installed CLI lacks the mode Orsus connects through. */
  readonly needsUpdate?: boolean | undefined
  /** Terminal command the vendor documents to update the CLI. */
  readonly updateCommand?: string | undefined
  /** Whether the binary or native runtime is installed and executable. */
  readonly installed: boolean
  /** Resolved executable path on disk when discovered via `PATH`. */
  readonly resolvedBinary?: string | undefined
  /** Parsed CLI or runtime version string. */
  readonly version?: string | undefined
  /** Redacted credential readiness state. */
  readonly auth: HarnessAuthStatus
  /** Probe round-trip latency in milliseconds. */
  readonly latencyMs?: number | undefined
  /** Safe diagnostic explaining missing, unauthenticated, or degraded status. */
  readonly diagnostic?: string | undefined
  /** Epoch timestamp (ms) of the latest probe. */
  readonly lastProbedAt?: number | undefined
  /** Active concurrent runs currently occupying slots on this harness. */
  readonly activeSlots: number
  /** Maximum concurrent run slots configured for this harness. */
  readonly maxSlots: number
  /** False when the member switched this CLI off; a switched-off CLI is never started. */
  readonly enabled: boolean
  /** Model passed to the CLI, when the member chose one. */
  readonly model?: string | undefined
  /** Whether this CLI can be told which model to use. */
  /**
   * A program that runs once under its own rules (protocol `cli` or `stream-json`) has a documented mode that only
   * reads; it runs in that mode unless the member's permission setting is `full`.
   */
  readonly canOnlyRead?: boolean | undefined
  readonly takesModel?: boolean | undefined
  /** The models the CLI offered in its last session, when it lists them. */
  readonly models?: readonly HarnessModelOption[] | undefined
  /** The member's default: new workers of this CLI may read the conversation they belong to. */
  readonly readConversation?: boolean | undefined
  /** Permission mode of this CLI's workers, when the member chose one. */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** Command the person runs in a terminal to sign in. */
  readonly signInCommand?: string | undefined
  /** Vendor documentation page. */
  readonly docsUrl?: string | undefined
}

/** Member-owned settings of one CLI agent; an omitted field keeps its value, `null` clears it. */
export interface HarnessSettings {
  readonly enabled?: boolean | undefined
  readonly model?: string | null | undefined
  readonly permissionMode?: HarnessPermissionMode | null | undefined
  /** New workers of this CLI may read the conversation they belong to. */
  readonly readConversation?: boolean | undefined
}

/** User-registered generic ACP or CLI harness specification. */
export interface CustomHarnessSpec {
  /** Unique harness slug (lowercase alphanumeric, `-`, `_`, not a built-in id). */
  readonly id: string
  /** Display name shown in tools and Console UI. */
  readonly displayName: string
  /** Optional concise description. */
  readonly description?: string | undefined
  /** Execution protocol (`acp` default, or `cli`). */
  readonly protocol?: 'acp' | 'cli' | undefined
  /** Executable binary name or absolute path. */
  readonly command: string
  /** Optional default CLI arguments. */
  readonly args?: readonly string[] | undefined
  /** Optional explicit environment variable overrides. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Optional CLI arguments used to probe version (defaults to `['--version']`). */
  readonly versionArgs?: readonly string[] | undefined
  /** Optional environment variable names checked for auth readiness (values are never exposed). */
  readonly authEnvVars?: readonly string[] | undefined
  /** Optional capability overrides. */
  readonly capabilities?: Partial<HarnessCapabilities> | undefined
  /** Optional explicit `ctx.subagents` provider name (defaults to `id`). */
  readonly providerName?: string | undefined
  /** Optional per-harness concurrency cap override. */
  readonly maxConcurrent?: number | undefined
}

/** Priority levels for queued harness execution slots. */
export type HarnessRunPriority = 'urgent' | 'high' | 'normal' | 'low'

/** High-level collaboration intent for Paradev/Paseo-style orchestration. */
export type HarnessCollaborationMode = 'auto' | 'compare' | 'advisor'

/** Permission mode governing tool approvals for UI-dispatched and delegated harness runs. */
export type HarnessPermissionMode = 'ask' | 'auto' | 'full'

/**
 * Operator decision resolving one pending interactive Fleet approval prompt. `allow` answers this request only.
 * `allow-session` and `allow-always` also store the standing answer the request names in `similar`; on a request
 * without `similar` they count as `allow`. `allow-worker` allows the same kind of action for the rest of this
 * worker's run.
 */
export type HarnessApprovalDecision = 'allow' | 'allow-session' | 'allow-always' | 'allow-worker' | 'deny'

/** One short text in the languages the Host supplies; `en` is always present. */
export interface HarnessLocalizedText {
  /** English text. */
  readonly en: string
  /** Text per other locale, for example `zh`. */
  readonly [locale: string]: string
}

/** Lifecycle state of a scheduled harness run. */
export type HarnessRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

/** Pending human-in-the-loop approval prompt raised by a UI-dispatched Fleet run. */
export interface HarnessPendingApproval {
  /** Unique pending approval identifier. */
  readonly approvalId: string
  /** Run that raised the permission prompt. */
  readonly runId: string
  /** Harness requesting permission. */
  readonly harnessId: string
  /** Requested tool or command name. */
  readonly toolName: string
  /** Normalized action kind (`read`, `edit`, `execute`, `delete`, etc.). */
  readonly kind?: string | undefined
  /** Classified risk tier. */
  readonly riskLevel: 'low' | 'medium' | 'high'
  /** Safe concise explanation shown to the operator. */
  readonly reason: string
  /** What the harness is about to do, in the operator's language. */
  readonly displayReason?: HarnessLocalizedText | undefined
  /** What a standing answer also allows; present only when one can be stored. */
  readonly similar?: HarnessLocalizedText | undefined
  /** Four-tier risk classification of the rules that asked. */
  readonly riskTier?: 0 | 1 | 2 | 3 | undefined
  /** Why the rules asked. */
  readonly riskReason?: string | undefined
  /** Label of the surface the action affects. */
  readonly impactScope?: string | undefined
  /** Identifier of the rule that asked. */
  readonly matchedRule?: string | undefined
  /** Capability the action needs. */
  readonly capability?: string | undefined
  /** True when this exact call needs a fresh decision; no standing answer applies. */
  readonly freshApproval?: boolean | undefined
  /** False when `allow-worker` does not apply because Orsus rules decided to ask; it then counts as `allow`. */
  readonly workerAllowance?: false | undefined
  /** Epoch timestamp (ms) when the prompt entered the queue. */
  readonly createdAt: number
}

/** Recorded tool call telemetry item attached to one harness run for drawer inspection. */
export interface HarnessRunToolCallRecord {
  readonly toolName: string
  readonly callId?: string | undefined
  readonly status: 'started' | 'completed' | 'denied' | 'failed'
  readonly summary?: string | undefined
  readonly timestamp: number
}

/** Selectable workspace/repository directory surfaced in the Harness Fleet Console. */
export interface HarnessWorkspaceOption {
  /** Stable workspace option identifier. */
  readonly id: string
  /** Human-readable project/workspace label (never raw internal path). */
  readonly label: string
  /** Canonical filesystem directory path. */
  readonly cwd: string
  /** Whether the directory resides inside a Git repository. */
  readonly isGitRepo?: boolean | undefined
  /** Detected default/current Git branch when {@link isGitRepo} is true. */
  readonly defaultBranch?: string | undefined
}

/** Normalized token and cost telemetry accumulated for a run or harness. */
export interface HarnessTelemetry {
  /** Input/prompt tokens consumed. */
  readonly inputTokens: number
  /** Output/completion tokens generated. */
  readonly outputTokens: number
  /** Combined input + output tokens. */
  readonly totalTokens: number
  /** Estimated or reported USD cost. */
  readonly costUsd: number
  /** Elapsed execution duration in milliseconds once started. */
  readonly durationMs?: number | undefined
}

/** Per-file diff entry captured from an isolated worktree. */
export interface HarnessDiffFile {
  /** Repository-relative file path. */
  readonly path: string
  /** Added line count. */
  readonly insertions: number
  /** Removed line count. */
  readonly deletions: number
  /** Change category. */
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
}

/** Structured Git diff summary captured for a worktree-backed run. */
export interface HarnessDiffSummary {
  /** Number of modified, added, deleted, or untracked files. */
  readonly filesChanged: number
  /** Total inserted lines across all changed files. */
  readonly insertions: number
  /** Total deleted lines across all changed files. */
  readonly deletions: number
  /** Per-file change summary. */
  readonly files: readonly HarnessDiffFile[]
  /** Unified diff patch text (bounded to avoid unbounded memory payloads). */
  readonly patch: string
  /** Worktree branch name, when present. */
  readonly branch?: string | undefined
  /** Base commit SHA from which the worktree diverged. */
  readonly baseCommit?: string | undefined
  /** Absolute worktree path on disk, when retained. */
  readonly worktreePath?: string | undefined
}

/** Normalized event stream emitted across Orsus, Claude Code, Codex, and ACP harnesses. */
export type HarnessRunEvent =
  | {
    readonly kind: 'output-chunk'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly text: string
  }
  | {
    readonly kind: 'tool-call'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly toolName: string
    readonly callId?: string | undefined
    readonly status: 'started' | 'completed' | 'denied' | 'failed'
    readonly summary?: string | undefined
    readonly input?: string | undefined
    readonly output?: string | undefined
  }
  | {
    readonly kind: 'thinking'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly text: string
  }
  | {
    readonly kind: 'session'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    /** The CLI's own conversation id, used to continue it later. */
    readonly cliSessionId?: string | undefined
    /** Model the CLI reports. */
    readonly model?: string | undefined
    /** Models the CLI offers, when it lists them. */
    readonly models?: readonly HarnessModelOption[] | undefined
  }
  | {
    readonly kind: 'approval'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly toolName: string
    readonly decision: 'allowed' | 'denied' | 'cancelled'
    readonly mode: string
  }
  | {
    readonly kind: 'telemetry'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly telemetry: HarnessTelemetry
  }
  | {
    readonly kind: 'diff'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly diff: HarnessDiffSummary
  }
  | {
    readonly kind: 'status'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly status: HarnessRunStatus
    readonly reason?: string | undefined
    /** The member changed a choice of this worker; nothing settled. */
    readonly settingsOnly?: boolean | undefined
  }
  | {
    readonly kind: 'steer'
    readonly runId: string
    readonly harnessId: string
    readonly timestamp: number
    readonly message: string
  }

/** Serializable snapshot of one scheduled harness run. */
export interface HarnessRunRecord {
  /** Originating conversation for presentation only. Never grants Session or channel access. */
  readonly conversation?: string | undefined
  /** Messages channel whose message started the worker, for the channel row's marks. */
  readonly channelId?: string | undefined
  /** Unique run identifier. */
  readonly runId: string
  /** Parent fan-out comparison group identifier, when part of a fan-out. */
  readonly fanOutId?: string | undefined
  /** Harness executing or assigned to this run. */
  readonly harnessId: string
  /** Canonical family of the assigned harness. */
  readonly family: HarnessFamily
  /** Underlying provider name used for execution. */
  readonly providerName: string
  /** Short human-readable task label. */
  readonly label: string
  /** Full prompt text dispatched to the harness. */
  readonly prompt: string
  /** Queue scheduling priority. */
  readonly priority: HarnessRunPriority
  /** Current lifecycle status. */
  readonly status: HarnessRunStatus
  /** Creation epoch timestamp (ms). */
  readonly createdAt: number
  /** Execution start epoch timestamp (ms). */
  readonly startedAt?: number | undefined
  /** Settlement epoch timestamp (ms). */
  readonly endedAt?: number | undefined
  /** Effective execution working directory (worktree path when isolated). */
  readonly cwd: string
  /** Folder chosen for the run, when it works in another one, such as an isolated worktree. */
  readonly requestedCwd?: string | undefined
  /** `true` when the run works in its own copy of the folder, also before that copy exists and after it was merged. */
  readonly isolateWorktree?: boolean | undefined
  /** Attached isolated Git worktree path, when provisioned. */
  readonly worktreePath?: string | undefined
  /** Attached isolated Git worktree branch, when provisioned. */
  readonly worktreeBranch?: string | undefined
  /** Base Git commit SHA for the isolated worktree. */
  readonly baseCommit?: string | undefined
  /** Source Git repository root for worktree merge/cleanup. */
  readonly repositoryRoot?: string | undefined
  /** Tail preview of live streaming assistant output. */
  readonly outputPreview: string
  /** Accumulated assistant output text. */
  readonly output: string
  /** Accumulated token and cost telemetry. */
  readonly telemetry: HarnessTelemetry
  /** Captured structured Git diff summary once available. */
  readonly diff?: HarnessDiffSummary | undefined
  /** Safe failure or failover diagnostic text. */
  readonly diagnostic?: string | undefined
  /** Prior harness id when automatic failover rerouted this run. */
  readonly failoverFrom?: string | undefined
  /** Number of steering messages delivered to this run. */
  readonly steeredCount: number
  /** Whether the run is currently paused. */
  readonly paused: boolean
  /** Permission mode governing approvals for this run (`ask`, `auto`, or `full`). */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** Recorded tool call timeline emitted during this run. */
  readonly toolCalls?: readonly HarnessRunToolCallRecord[] | undefined
  /** Worktree lifecycle resolution once accepted or discarded on single runs. */
  readonly worktreeResolution?: 'accepted' | 'discarded' | undefined
  /** Durable Orsus Session identifier backing this run, when available. */
  readonly sessionId?: string | undefined
  /** Collaboration intent (`auto`, `compare`, or `advisor`). */
  readonly mode?: HarnessCollaborationMode | undefined
  /** Human-readable workspace/project name for card badges. */
  readonly workspaceLabel?: string | undefined
  /** Model the CLI reported for this run. */
  readonly model?: string | undefined
  /** Model the member chose for this worker; absent for the CLI's own default. */
  readonly requestedModel?: string | undefined
  /** The CLI refused {@link requestedModel}. */
  readonly modelRefused?: boolean | undefined
  /** The member allowed this worker to read the conversation it belongs to. */
  readonly readConversation?: boolean | undefined
  /** The CLI's own conversation id. */
  readonly cliSessionId?: string | undefined
  /** Git branch of the folder the worker runs in. */
  readonly branch?: string | undefined
  /** Who started the worker: the member or an agent. */
  readonly startedBy?: 'member' | 'agent' | undefined
  /** Who ended a cancelled turn that its conversation did not stop itself. */
  readonly stoppedBy?: 'person' | 'restart' | undefined
  /** The settled turn still has to appear in its conversation's Session log. */
  readonly resultOwed?: boolean | undefined
}

/** One entry of a worker's transcript. */
export type HarnessTranscriptItem =
  | {
    readonly kind: 'user'
    readonly text: string
    readonly at: number
    /** Set when a person wrote it for a worker without a Session, so the reviewer may take it as their instruction. */
    readonly fromPerson?: true | undefined
  }
  | { readonly kind: 'thinking'; readonly text: string; readonly at: number }
  | { readonly kind: 'text'; readonly text: string; readonly at: number }
  | {
    readonly kind: 'tool'
    readonly callId?: string | undefined
    readonly name: string
    readonly status: 'started' | 'completed' | 'denied' | 'failed'
    readonly input?: string | undefined
    readonly output?: string | undefined
    readonly at: number
  }
  | { readonly kind: 'files'; readonly files: readonly HarnessDiffFile[]; readonly at: number }
  | { readonly kind: 'error'; readonly text: string; readonly at: number }
  /** The worker was given the conversation it belongs to. */
  | { readonly kind: 'read'; readonly messages: number; readonly chars: number; readonly at: number }

/** Side-by-side multi-harness fan-out comparison group. */
export interface HarnessFanOutGroup {
  /** Unique fan-out group identifier. */
  readonly fanOutId: string
  /** Shared prompt dispatched to all selected harnesses. */
  readonly prompt: string
  /** Short group label. */
  readonly label: string
  /** Creation epoch timestamp (ms). */
  readonly createdAt: number
  /** Whether each branch runs inside an isolated Git worktree. */
  readonly isolateWorktree: boolean
  /** Child run identifiers belonging to this fan-out group. */
  readonly runIds: readonly string[]
  /** Winning run id once accepted. */
  readonly winnerRunId?: string | undefined
  /** Epoch timestamp (ms) when the winning branch was merged. */
  readonly mergedAt?: number | undefined
  /** Aggregate group review status. */
  readonly status: 'running' | 'ready-for-review' | 'accepted' | 'cancelled'
}

/** Request payload to dispatch a single scheduled harness run. */
export interface HarnessDispatchRequest {
  /** Originating conversation for presentation only. Never grants Session or channel access. */
  readonly conversation?: string | undefined
  /** Messages channel whose message started the worker. */
  readonly channelId?: string | undefined
  /** Task prompt text to execute. */
  readonly prompt: string
  /** Optional short label for display in UI and logs. */
  readonly label?: string | undefined
  /** Optional preferred harness id (e.g. `claude-code`, `codex`, `orsus`). */
  readonly preferredHarness?: string | undefined
  /** Optional required capabilities that candidate harnesses must satisfy. */
  readonly requiredCapabilities?: readonly HarnessCapabilityKey[] | undefined
  /** Queue priority (default `normal`). */
  readonly priority?: HarnessRunPriority | undefined
  /** Provision a dedicated isolated Git worktree before starting. */
  readonly isolateWorktree?: boolean | undefined
  /** Folder of a run without a conversation. A conversation's runs work in the conversation's folder. */
  readonly cwd?: string | undefined
  /** Allow another healthy harness when unavailable, at startup, or after a quota error (default `true`). */
  readonly allowFailover?: boolean | undefined
  /** Optional USD budget cap for this run. */
  readonly budgetUsd?: number | undefined
  /** Permission mode governing approvals (`ask`, `auto`, `full`; defaults to `auto`). */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** High-level collaboration intent (`auto`, `compare`, or `advisor`). */
  readonly mode?: HarnessCollaborationMode | undefined
  /** Run in read-only advisory review mode without editing files or creating worktrees. */
  readonly readOnly?: boolean | undefined
  /** Who started the worker. */
  readonly startedBy?: 'member' | 'agent' | undefined
}

/** Request payload to fan out one prompt across multiple harnesses in parallel. */
export interface HarnessFanOutRequest {
  /** Shared task prompt sent to every selected harness. */
  readonly prompt: string
  /** Optional short label for the fan-out comparison group. */
  readonly label?: string | undefined
  /** Selected harness ids to compare side by side. */
  readonly harnessIds: readonly string[]
  /** Queue priority applied to all spawned runs (default `normal`). */
  readonly priority?: HarnessRunPriority | undefined
  /** Provision an isolated worktree for each harness (default `true`). */
  readonly isolateWorktree?: boolean | undefined
  /** Folder of runs without a conversation. A conversation's runs work in the conversation's folder. */
  readonly cwd?: string | undefined
  /** Optional USD budget cap applied per spawned run. */
  readonly budgetUsd?: number | undefined
  /** Permission mode governing approvals across all fan-out branches (defaults to `auto`). */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** High-level collaboration intent (`auto`, `compare`, or `advisor`). */
  readonly mode?: HarnessCollaborationMode | undefined
}

/** Result returned after accepting and merging a winning fan-out run. */
export interface HarnessAcceptWinnerResult {
  /** Fan-out comparison group identifier. */
  readonly fanOutId: string
  /** Winning run identifier. */
  readonly winnerRunId: string
  /** Winning worktree branch merged into the source checkout, when worktree-isolated. */
  readonly mergedBranch?: string | undefined
  /** Worktree paths cleaned up for losing runs. */
  readonly disposedWorktrees: readonly string[]
  /** Final diff summary of the accepted winner. */
  readonly diff?: HarnessDiffSummary | undefined
}

/** Aggregated cross-harness token and USD cost accounting. */
export interface HarnessBudgetSummary {
  /** Sum of input tokens across all tracked runs. */
  readonly totalInputTokens: number
  /** Sum of output tokens across all tracked runs. */
  readonly totalOutputTokens: number
  /** Sum of total tokens across all tracked runs. */
  readonly totalTokens: number
  /** Sum of reported/estimated USD cost across all tracked runs. */
  readonly totalCostUsd: number
  /** Per-harness telemetry breakdown keyed by harness id. */
  readonly byHarness: Readonly<Record<string, HarnessTelemetry>>
}

/** Combined fleet state returned to Console UI clients. */
export interface HarnessFleetSnapshot {
  /** Discovered built-in and custom harnesses with live slot counts. */
  readonly harnesses: readonly HarnessDescriptor[]
  /** All tracked runs ordered newest-first. */
  readonly runs: readonly HarnessRunRecord[]
  /** Multi-harness fan-out groups ordered newest-first. */
  readonly fanOuts: readonly HarnessFanOutGroup[]
  /** Cross-harness token and USD budget totals. */
  readonly budget: HarnessBudgetSummary
  /** Pending interactive Fleet approvals awaiting operator decision. */
  readonly pendingApprovals?: readonly HarnessPendingApproval[] | undefined
  /** Default workspace/repository directory for new dispatches. */
  readonly defaultCwd?: string | undefined
  /** Discovered workspace/repository targets selectable in the Fleet Console. */
  readonly workspaces?: readonly HarnessWorkspaceOption[] | undefined
}

/** Live stream frame emitted by `harnessFleet/watchFleet`. */
export type HarnessFleetStreamEvent =
  | { readonly kind: 'snapshot'; readonly snapshot: HarnessFleetSnapshot }
  | { readonly kind: 'run-event'; readonly event: HarnessRunEvent }
  | { readonly kind: 'approvals'; readonly pendingApprovals: readonly HarnessPendingApproval[] }

/** Result returned after accepting or discarding a single isolated-worktree run. */
export interface HarnessRunWorktreeActionResult {
  /** Target run identifier. */
  readonly runId: string
  /** Outcome of the worktree operation (`blocked` when the user checkout has uncommitted changes). */
  readonly action: 'accepted' | 'discarded' | 'blocked'
  /** Branch merged into the source checkout when `action === 'accepted'`. */
  readonly mergedBranch?: string | undefined
  /** Worktree branch retained for manual adoption when `action === 'blocked'`. */
  readonly retainedBranch?: string | undefined
  /** Structured explanation when merge was safely blocked. */
  readonly blockedReason?: string | undefined
  /** Removed worktree path on disk, when disposed. */
  readonly disposedWorktree?: string | undefined
  /** Captured diff summary of the run. */
  readonly diff?: HarnessDiffSummary | undefined
}

/** Remote response payload for resolving a pending interactive Fleet approval. */
export interface HarnessResolveApprovalResult {
  readonly resolved: boolean
}

/** Remote request payload for probing one or all harnesses. */
export interface HarnessProbeRequest {
  /** Optional single harness id to probe; omit to probe all registered harnesses. */
  readonly harnessId?: string | undefined
  /** Bypass the 60s probe TTL cache and force a fresh live check. */
  readonly force?: boolean | undefined
}

/** Remote response payload for removing a custom harness. */
export interface HarnessRemoveResult {
  /** True when a matching custom harness existed and was removed. */
  readonly removed: boolean
}

/** Remote response payload for steering a live run. */
export interface HarnessSteerResult {
  /** True when the steering message was delivered or queued. */
  readonly accepted: boolean
}

/** Remote response payload for cancelling a run. */
export interface HarnessCancelResult {
  /** True when the run was cancelled or already stopping. */
  readonly cancelled: boolean
}

/** Remote response payload for pausing or resuming a run. */
export interface HarnessPauseResult {
  /** Resulting paused state after the operation. */
  readonly paused: boolean
}

/** Other spellings people type after `@`. */
const MENTION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'claude-code': ['claude'],
  'gemini-cli': ['gemini'],
  antigravity: ['agy'],
  copilot: ['github copilot'],
  qwen: ['qwen code'],
}

/**
 * Match the ways a message names one CLI agent with `@`: its name, its id or a usual short form.
 * A following path or word character means the text names a file or another word, not the agent; a full stop may end the sentence.
 * @param agent - a CLI agent.
 * @returns a new global pattern, so its search position belongs to the caller.
 */
export function harnessMentionPattern(agent: Pick<HarnessDescriptor, 'id' | 'displayName'>): RegExp {
  // A person may give a command an id such as `constructor`, which every object inherits.
  const aliases = Object.hasOwn(MENTION_ALIASES, agent.id) ? MENTION_ALIASES[agent.id] ?? [] : []
  const spellings = [agent.displayName, agent.id, ...aliases]
    .toSorted((left, right) => right.length - left.length)
    .map(text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  return new RegExp(`(?<![\\w@/\\\\.])@(?:${spellings.join('|')})(?![\\w\\-/\\\\]|\\.\\w)`, 'giu')
}

/** What an external harness wants to do, read by its adapter from the harness's own protocol. */
export type HarnessAction =
  /** Run one shell command, in `cwd` when the harness names one. */
  | { readonly kind: 'command'; readonly command: string; readonly cwd?: string | undefined }
  /** Create, change, move, or delete these files. */
  | { readonly kind: 'write'; readonly paths: readonly string[] }
  /** Read these files or directories. */
  | { readonly kind: 'read'; readonly paths: readonly string[] }
  /** Fetch one address. */
  | { readonly kind: 'fetch'; readonly url: string }
  /** Anything the adapter cannot name; `input` is the harness's own arguments, when it sent any. */
  | { readonly kind: 'other'; readonly input?: unknown }
