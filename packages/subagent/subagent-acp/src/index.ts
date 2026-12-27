/**
 * Out-of-process ACP subagent backend. Each child has its own process, session, model, and
 * tools, so it shares no Cordis context and advertises no parent-enforced start capabilities;
 * the subagent service supplies the captured child working directory. This plugin uses
 * named exports only; a default would hide its
 * loader metadata (see `docs/postmortem/0001-acp-default-export-drops-inject.md`).
 * @module @moonweaveai/orsus-subagent-acp
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {
  ResolvedSubagentStartRequest,
  SubagentCapabilities,
  SubagentProvider,
} from '@moonweaveai/orsus-subagent'
import { assertUsableCwd, forwardHarnessApproval } from '@moonweaveai/orsus-subagent'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import {
  acpConfigurationFailure,
  DEFAULT_DISPOSE_EOF_GRACE_MS,
  DEFAULT_DISPOSE_GRACE_MS,
  startAcpRun,
  type AcpApprovalPrompt,
  type AcpRunSpec,
  type AcpSubagentRun,
  type PermissionPolicy,
} from './run.ts'
import {
  ACP_HARNESS_PRESETS,
  createAcpHarnessAdapter,
  createAcpPresetConfig,
  createCustomAcpConfig,
  createDynamicAcpLauncher,
  launchAcpHarnessRun,
  type AcpHarnessPreset,
  type AcpHarnessPresetId,
  type AcpPresetConfig,
} from './presets.ts'

export {
  ACP_HARNESS_PRESETS,
  createAcpHarnessAdapter,
  createAcpPresetConfig,
  createCustomAcpConfig,
  createDynamicAcpLauncher,
  launchAcpHarnessRun,
}
export type {
  AcpApprovalPrompt,
  AcpHarnessPreset,
  AcpHarnessPresetId,
  AcpPresetConfig,
  AcpRunSpec,
  AcpSubagentRun,
  PermissionPolicy,
}

export const name = 'subagent-acp'
export const inject = ['subagents', 'subprocess']

/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Optional built-in ACP preset (`opencode`, `antigravity`, `gemini-cli`). */
  preset?: AcpHarnessPresetId | undefined
  /** Provider name on `ctx.subagents` (default `acp` or preset's providerName). */
  providerName?: string | undefined
  /** Optional harness registry id (defaults to `preset` or `providerName`). */
  harnessId?: string | undefined
  /** The executable to spawn for each run (required unless `preset` is selected). */
  command?: string | undefined
  /** Arguments passed to {@link command}. */
  args?: string[] | undefined
  /**
   * How to answer the child's `session/request_permission` prompts:
   * - `reject` (default — decline every prompt unattended),
   * - `allow` (approve via the first `allow_once` or `allow_always` option), or
   * - `orsus-approval` (forward to Orsus's unified `ctx.approval` respecting Ask / Auto / Full modes).
   */
  permission?: PermissionPolicy | undefined
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `ORSUS_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env?: Record<string, string> | undefined
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number | undefined
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number | undefined
  /** Time (ms) allowed for the child to start its session (default 120000). */
  startTimeoutMs?: number | undefined
}

export const Config = z.object({
  preset: z.union(['opencode', 'antigravity', 'gemini-cli'] as const),
  providerName: z.string().default('acp'),
  harnessId: z.string(),
  command: z.string(),
  args: z.array(z.string()).default([]),
  permission: z.union(['allow', 'reject', 'orsus-approval'] as const).default('reject'),
  env: z.dict(z.string()).default({}),
  disposeEofGraceMs: z.number().default(DEFAULT_DISPOSE_EOF_GRACE_MS),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
  startTimeoutMs: z.number(),
})

/** A process grace must fit every Node timer that observes or terminates the child. */
function assertPositiveFinite(field: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-acp: ${field} must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
}

interface ResolvedAcpConfig {
  readonly providerName: string
  readonly harnessId: string
  readonly command: string
  readonly args: string[]
  readonly permission: PermissionPolicy
  readonly env: Record<string, string>
  readonly disposeEofGraceMs: number
  readonly disposeGraceMs: number
  readonly startTimeoutMs: number | undefined
}

function resolveAcpConfig(config: Config): ResolvedAcpConfig {
  const preset = config.preset === undefined ? undefined : ACP_HARNESS_PRESETS[config.preset]
  const command = config.command?.trim() || preset?.command
  if (command === undefined || command.length === 0) {
    throw new Error('subagent-acp: command is required when no preset is selected')
  }
  const providerName = config.providerName !== undefined && config.providerName !== 'acp'
    ? config.providerName
    : (preset?.providerName ?? config.providerName ?? 'acp')
  const harnessId = config.harnessId?.trim() || preset?.harnessId || providerName
  const args = config.args !== undefined && config.args.length > 0
    ? [...config.args]
    : (preset === undefined ? [...(config.args ?? [])] : [...preset.args])
  const permission = config.permission ?? preset?.permission ?? 'reject'
  return {
    providerName,
    harnessId,
    command,
    args,
    permission,
    env: { ...(config.env ?? {}) },
    disposeEofGraceMs: config.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS,
    disposeGraceMs: config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
    startTimeoutMs: config.startTimeoutMs,
  }
}

/**
 * The ACP provider. Advertises NO start-time capabilities: an out-of-process
 * child cannot honor `agentOptions`/`agentPreset`/`outputSchema`/`maxDepth`.
 * The service rejects a request needing any before execution starts.
 */
class AcpProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  }
  // Context contract: an out-of-process ACP child starts fresh — no parent conversation crosses the process boundary.
  readonly inheritsParentContext = false

  constructor(readonly name: string, private readonly ctx: Context, private readonly config: ResolvedAcpConfig) {}

  start(request: ResolvedSubagentStartRequest): Promise<AcpSubagentRun> {
    if (request.signal.aborted) {
      throw new Error('subagent request was aborted before the ACP child started')
    }
    let cwd: string
    try {
      cwd = assertUsableCwd('subagent-acp', 'child cwd', request.cwd)
    } catch (error: unknown) {
      const failure = acpConfigurationFailure(error)
      this.ctx.logger.warn(`subagent-acp "${this.name}": child start failed: %o`, error)
      throw failure
    }
    const spec: AcpRunSpec = {
      command: this.config.command,
      args: this.config.args,
      cwd,
      permission: this.config.permission,
      env: this.config.env,
      disposeEofGraceMs: this.config.disposeEofGraceMs,
      disposeGraceMs: this.config.disposeGraceMs,
      startTimeoutMs: this.config.startTimeoutMs,
      harnessId: this.config.harnessId,
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      requestApproval: this.config.permission === 'orsus-approval'
        ? prompt => forwardHarnessApproval(this.ctx, {
          harnessId: this.config.harnessId,
          toolName: prompt.toolName,
          kind: prompt.kind,
          reason: prompt.reason,
          action: prompt.action,
          cwd,
          parent: request.parent,
          signal: request.signal,
          unattendedFallback: 'reject',
        })
        : undefined,
      onError: (error, stopReason) => {
        // The seam forbids `result` rejecting, so a child-level failure is
        // flattened to a stop reason — preserve it here rather than losing it.
        this.ctx.logger.warn(`subagent-acp "${this.name}": child run failed (${stopReason}): ${error.message}`)
      },
    }
    return startAcpRun(request, spec)
  }
}

/**
 * Mount an ACP subagent provider and register its execution adapter and dynamic
 * ACP launcher on `ctx.harnessRegistry` when mounted.
 * @param ctx - Host Cordis context carrying `subagents` and `subprocess`.
 * @param config - Explicit ACP command or built-in preset (`opencode`, `antigravity`, `gemini-cli`).
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveAcpConfig(config)
  assertPositiveFinite('disposeEofGraceMs', resolved.disposeEofGraceMs)
  assertPositiveFinite('disposeGraceMs', resolved.disposeGraceMs)
  if (resolved.startTimeoutMs !== undefined) assertPositiveFinite('startTimeoutMs', resolved.startTimeoutMs)
  ctx.subagents.registerProvider(new AcpProvider(resolved.providerName, ctx, resolved))

  ctx.inject(['harnessRegistry'], (scope: Context) => {
    const adapter = createAcpHarnessAdapter(scope, resolved)
    scope.harnessRegistry.registerAdapter(adapter)
    scope.harnessRegistry.registerDynamicAcpLauncher(createDynamicAcpLauncher(scope, {
      permission: 'orsus-approval',
      disposeEofGraceMs: resolved.disposeEofGraceMs,
      disposeGraceMs: resolved.disposeGraceMs,
    }))
  })
}
