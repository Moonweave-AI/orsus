/**
 * Profile-named Claude Code one-shot subagent provider. Every accepted run
 * invokes the official Agent SDK in the delegating Session's workspace and
 * places the SDK-spawned real CLI under the shared subprocess owner.
 *
 * @module @moonweaveai/orsus-subagent-claude-code
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import {
  assertPositiveFinite,
  DEFAULT_START_TIMEOUT_MS,
  forwardHarnessApproval,
  NO_START_CAPABILITIES,
  assertUsableCwd,
  type HarnessExecutionAdapter,
  type HarnessExecutionHandle,
  type HarnessExecutionRequest,
  type ResolvedSubagentStartRequest,
  type SubagentCapabilities,
  type SubagentProvider,
} from '@moonweaveai/orsus-subagent'
import {
  CLAUDE_CODE_PERMISSION_MODES,
  DEFAULT_CLAUDE_CODE_PERMISSION_MODE,
  DEFAULT_DISPOSE_GRACE_MS,
  claudeCodeStartupFailure,
  startClaudeCodeRun,
  type ClaudeCodeApprovalPrompt,
  type ClaudeCodePermissionMode,
  type ClaudeCodeRunSpec,
  type ClaudeCodeSubagentRun,
} from './run.ts'

export type { ClaudeCodeApprovalPrompt, ClaudeCodePermissionMode, ClaudeCodeRunSpec, ClaudeCodeSubagentRun }

export const name = 'subagent-claude-code'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'claude-code'

/* jscpd:ignore-start -- sibling product providers intentionally expose
 * overlapping deployment-owned fields without adding a shared config owner. */
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `claude-code`). */
  providerName?: string
  /** Native Claude model fixed for this instance; omitted to inherit Claude settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /**
   * Native non-interactive mode fixed for this Provider instance. Defaults to
   * `dontAsk`; `acceptEdits` accepts edits, `auto` uses the native classifier,
   * `plan` returns a plan without approving execution, and
   * `bypassPermissions` explicitly skips permission checks.
   */
  permissionMode?: ClaudeCodePermissionMode
  /** Grace in milliseconds between Claude Code managed-range termination tiers. */
  disposeGraceMs?: number
  /** Time in milliseconds allowed for Claude Code to emit its first SDK message (default 120000). */
  startTimeoutMs?: number
  /** Forward tool permission prompts through Orsus `ctx.approval` instead of unattended deny. */
  forwardApprovals?: boolean
}

export const Config: z<Config> = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  model: z.string().min(1),
  env: z.dict(z.string()).default({}),
  permissionMode: z.union([...CLAUDE_CODE_PERMISSION_MODES])
    .default(DEFAULT_CLAUDE_CODE_PERMISSION_MODE),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
  startTimeoutMs: z.number().default(DEFAULT_START_TIMEOUT_MS),
  forwardApprovals: z.boolean().default(false),
})

type ResolvedConfig = Omit<Required<Config>, 'model'> & Pick<Config, 'model'>
/* jscpd:ignore-end */

/* jscpd:ignore-start -- Cordis registration and shared-seam plumbing mirror
 * the Codex sibling; each product's lifecycle remains package-private. */
class ClaudeCodeProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
  ) {}

  async start(request: ResolvedSubagentStartRequest) {
    let cwd: string
    try {
      cwd = assertUsableCwd('subagent-claude-code', 'child cwd', request.cwd)
    } catch (error: unknown) {
      if (request.signal.aborted) {
        throw new Error(
          'subagent-claude-code: request was aborted before SDK startup',
        )
      }
      const failure = claudeCodeStartupFailure(error)
      this.ctx.logger.warn(
        `subagent-claude-code "${this.name}": child start failed: %o`,
        failure,
      )
      throw failure
    }
    const spec: ClaudeCodeRunSpec = {
      cwd,
      executable: this.ctx.get('harnessRegistry')?.executableOf('claude-code'),
      ...this.config.model === undefined ? {} : { model: this.config.model },
      permissionMode: this.config.permissionMode,
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      startTimeoutMs: this.config.startTimeoutMs,
      harnessId: 'claude-code',
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      ...this.config.forwardApprovals
        ? {
          requestApproval: prompt => forwardHarnessApproval(this.ctx, {
            harnessId: 'claude-code',
            toolName: prompt.toolName,
            kind: prompt.kind,
            reason: prompt.reason,
            action: prompt.action,
            cwd,
            parent: request.parent,
            signal: request.signal,
            unattendedFallback: 'reject',
          }),
        }
        : {},
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `subagent-claude-code "${this.name}": child run failed (${stopReason}): %o`,
          error,
        )
      },
    }
    return startClaudeCodeRun(request, spec)
  }
}

/**
 * Register one Profile-named Claude Code provider.
 * @param ctx - context carrying shared subagent and subprocess services.
 * @param config - registry name, optional model, permission mode, child environment, and disposal grace.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = {
    providerName: config.providerName ?? DEFAULT_PROVIDER_NAME,
    ...config.model === undefined ? {} : { model: config.model },
    env: config.env as Record<string, string>,
    permissionMode: config.permissionMode ?? DEFAULT_CLAUDE_CODE_PERMISSION_MODE,
    disposeGraceMs: config.disposeGraceMs as number,
    startTimeoutMs: config.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    forwardApprovals: config.forwardApprovals ?? false,
  }
  assertPositiveFinite('subagent-claude-code', 'startTimeoutMs', resolved.startTimeoutMs)
  if (resolved.startTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-claude-code: startTimeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  assertPositiveFinite(
    'subagent-claude-code',
    'disposeGraceMs',
    resolved.disposeGraceMs,
  )
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `subagent-claude-code: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  ctx.subagents.registerProvider(new ClaudeCodeProvider(
    resolved.providerName,
    ctx,
    resolved,
  ))
  ctx.inject(['harnessRegistry'], (scope: Context) => {
    const adapter: HarnessExecutionAdapter = {
      harnessId: 'claude-code',
      family: 'claude-code',
      providerName: resolved.providerName,
      capabilities: {
        streaming: true,
        worktree: true,
        steer: true,
        approvalForwarding: true,
        mcp: true,
        structuredDiff: true,
      },
      async start(request: HarnessExecutionRequest): Promise<HarnessExecutionHandle> {
        const cwd = assertUsableCwd('subagent-claude-code', 'child cwd', request.cwd)
        const handle = await startClaudeCodeRun({
          prompt: [{ type: 'text', text: request.prompt }],
          cwd,
          label: request.label,
          parent: request.parent as never,
          signal: request.signal,
        }, {
          cwd,
          executable: scope.harnessRegistry.executableOf('claude-code'),
          // The worker's model wins over the one the deployment fixed.
          ...(request.descriptor.model ?? resolved.model) === undefined ? {} : { model: request.descriptor.model ?? resolved.model },
          // `dontAsk` never reaches the approval bridge, so a worker would be refused without anyone being asked.
          permissionMode: resolved.permissionMode === 'dontAsk' ? 'default' : resolved.permissionMode,
          env: { ...resolved.env, ...(request.env ?? {}) },
          disposeGraceMs: resolved.disposeGraceMs,
          startTimeoutMs: resolved.startTimeoutMs,
          harnessId: request.descriptor.id,
          runId: request.runId,
          spawn: spawnSpec => scope.subprocess.spawn(spawnSpec),
          onEvent: request.onEvent,
          requestApproval: prompt => forwardHarnessApproval(scope, {
            harnessId: request.descriptor.id,
            runId: request.runId,
            toolName: prompt.toolName,
            kind: prompt.kind,
            reason: prompt.reason,
            action: prompt.action,
            cwd,
            parent: request.parent,
            permissionMode: request.permissionMode,
            signal: request.signal,
            unattendedFallback: resolved.permissionMode === 'bypassPermissions' ? 'allow' : 'reject',
          }),
          onError: (error, stopReason) => {
            scope.logger.warn(
              `subagent-claude-code "${resolved.providerName}": harness run failed (${stopReason}): %o`,
              error,
            )
          },
        })
        return {
          result: handle.result.then((res) => {
            const text = res.output
              .filter((block): block is { readonly type: 'text'; readonly text: string } => block.type === 'text')
              .map(block => block.text)
              .join('')
            return {
              output: text,
              stopReason: res.stopReason,
              ...res.diagnostic === undefined ? {} : { diagnostic: res.diagnostic },
              telemetry: handle.telemetry(),
            }
          }),
          // No `steer`: a one-prompt SDK query takes no further input, so the scheduler keeps the message for the next turn.
          interrupt: () => { handle.interrupt() },
          dispose: () => handle.dispose(),
        }
      },
    }
    scope.harnessRegistry.registerAdapter(adapter)
  })
}
/* jscpd:ignore-end */
