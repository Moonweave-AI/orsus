/**
 * Profile-named Codex one-shot subagent provider. Every accepted run starts a
 * fresh official package-local Codex wrapper with `app-server --stdio` in the
 * delegating Session's workspace and publishes only after an ephemeral thread exists.
 *
 * @module @moonweaveai/orsus-subagent-codex
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import {
  harnessHandleOf,
  assertPositiveFinite,
  forwardHarnessApproval,
  NO_START_CAPABILITIES,
  assertUsableCwd,
  DEFAULT_START_TIMEOUT_MS,
  type HarnessExecutionAdapter,
  type HarnessExecutionHandle,
  type HarnessExecutionRequest,
  type ResolvedSubagentStartRequest,
  type SubagentCapabilities,
  type SubagentProvider,
  CliProbes,
} from '@moonweaveai/orsus-subagent'
import {
  CODEX_APPROVAL_POLICIES,
  CODEX_PERMISSION_MODES,
  CODEX_SANDBOX_MODES,
  CODEX_UPDATE_COMMAND,
  DEFAULT_CODEX_PERMISSION_MODE,
  DEFAULT_DISPOSE_GRACE_MS,
  DEFAULT_TURN_INACTIVITY_TIMEOUT_MS,
  codexStartupFailure,
  startCodexRun,
  type CodexApprovalPolicy,
  type CodexApprovalPrompt,
  type CodexPermissionMode,
  type CodexRunSpec,
  type CodexSandboxMode,
  type CodexSubagentRun,
} from './run.ts'

export {
  CODEX_APPROVAL_POLICIES,
  CODEX_SANDBOX_MODES,
  CODEX_UPDATE_COMMAND,
  DEFAULT_TURN_INACTIVITY_TIMEOUT_MS,
}
export type {
  CodexApprovalPolicy,
  CodexApprovalPrompt,
  CodexPermissionMode,
  CodexRunSpec,
  CodexSandboxMode,
  CodexSubagentRun,
}

export const name = 'subagent-codex'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'codex'

/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Explicit Codex `thread/start` `approvalPolicy` override (`never`, `on-request`, `untrusted`). */
  approvalPolicy?: CodexApprovalPolicy
  /** Explicit Codex `thread/start` `sandbox` override (`read-only`, `workspace-write`, `danger-full-access`). */
  sandbox?: CodexSandboxMode
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
  /** Time in milliseconds allowed for the app-server to start (default 120000). */
  startTimeoutMs?: number
  /** Time in milliseconds allowed without turn activity before aborting with `timeout` (default 180000). */
  turnInactivityTimeoutMs?: number
  /** Forward Codex command/file approval requests through Orsus `ctx.approval`. */
  forwardApprovals?: boolean
}

export const Config: z<Config> = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  model: z.string().min(1),
  env: z.dict(z.string()).default({}),
  permissionMode: z.union([...CODEX_PERMISSION_MODES])
    .default(DEFAULT_CODEX_PERMISSION_MODE),
  approvalPolicy: z.union([...CODEX_APPROVAL_POLICIES]),
  sandbox: z.union([...CODEX_SANDBOX_MODES]),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
  forwardApprovals: z.boolean().default(false),
  startTimeoutMs: z.number().default(DEFAULT_START_TIMEOUT_MS),
  turnInactivityTimeoutMs: z.number().default(DEFAULT_TURN_INACTIVITY_TIMEOUT_MS),
})

type ResolvedConfig = Omit<Required<Config>, 'model' | 'approvalPolicy' | 'sandbox'>
  & Pick<Config, 'model' | 'approvalPolicy' | 'sandbox'>

function resolveConfiguredThreadParams(
  approvalPolicy: CodexApprovalPolicy | undefined,
  sandbox: CodexSandboxMode | undefined,
): Readonly<Record<string, string>> | undefined {
  if (approvalPolicy === undefined && sandbox === undefined) return undefined
  return {
    ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
    ...(sandbox === undefined ? {} : { sandbox }),
  }
}

/**
 * The `codex` found on this computer, which may live where the Host's `PATH` does not reach. An environment that
 * sets its own `PATH` for the child chooses the program itself, so the search is left to the run.
 */
function installedCodex(ctx: Context, env: Readonly<Record<string, string>>): { readonly executable?: string } {
  if (Object.keys(env).some(key => key.toUpperCase() === 'PATH')) return {}
  const executable = ctx.get('harnessRegistry')?.executableOf('codex')
  return executable === undefined ? {} : { executable }
}

class CodexProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly probes: () => CliProbes,
  ) {}

  start(request: ResolvedSubagentStartRequest) {
    let cwd: string
    try {
      cwd = assertUsableCwd('subagent-codex', 'child cwd', request.cwd)
    } catch (error: unknown) {
      if (request.signal.aborted) {
        throw new Error(
          'subagent-codex: request was aborted before app-server startup',
        )
      }
      throw codexStartupFailure(error)
    }
    const configuredThreadParams = resolveConfiguredThreadParams(this.config.approvalPolicy, this.config.sandbox)
    const spec: CodexRunSpec = {
      cwd,
      ...this.config.model === undefined ? {} : { model: this.config.model },
      permissionMode: this.config.permissionMode,
      ...(configuredThreadParams === undefined ? {} : { threadParams: configuredThreadParams }),
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      startTimeoutMs: this.config.startTimeoutMs,
      turnInactivityTimeoutMs: this.config.turnInactivityTimeoutMs,
      probes: this.probes(),
      ...installedCodex(this.ctx, this.config.env),
      harnessId: 'codex',
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      ...this.config.forwardApprovals
        ? {
          requestApproval: prompt => forwardHarnessApproval(this.ctx, {
            harnessId: 'codex',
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
          `subagent-codex "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    }
    return startCodexRun(request, spec)
  }
}

/**
 * Register one Profile-named Codex provider.
 * @param ctx - context carrying shared subagent and subprocess services.
 * @param config - registry name, optional model, permission mode, child environment, and disposal grace.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = {
    providerName: config.providerName ?? DEFAULT_PROVIDER_NAME,
    ...config.model === undefined ? {} : { model: config.model },
    env: config.env as Record<string, string>,
    permissionMode: config.permissionMode ?? DEFAULT_CODEX_PERMISSION_MODE,
    ...config.approvalPolicy === undefined ? {} : { approvalPolicy: config.approvalPolicy },
    ...config.sandbox === undefined ? {} : { sandbox: config.sandbox },
    disposeGraceMs: config.disposeGraceMs as number,
    forwardApprovals: config.forwardApprovals ?? false,
    startTimeoutMs: config.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    turnInactivityTimeoutMs: config.turnInactivityTimeoutMs ?? DEFAULT_TURN_INACTIVITY_TIMEOUT_MS,
  }
  assertPositiveFinite('subagent-codex', 'startTimeoutMs', resolved.startTimeoutMs)
  if (resolved.startTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-codex: startTimeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  assertPositiveFinite('subagent-codex', 'turnInactivityTimeoutMs', resolved.turnInactivityTimeoutMs)
  if (resolved.turnInactivityTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-codex: turnInactivityTimeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  assertPositiveFinite(
    'subagent-codex',
    'disposeGraceMs',
    resolved.disposeGraceMs,
  )
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `subagent-codex: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  // The registry's probes when it is mounted, so that its check and this start ask `codex` once.
  const own = new CliProbes()
  ctx.effect(() => () => { own.clear() }, 'subagent-codex.probes()')
  const probes = (): CliProbes => ctx.get('harnessRegistry')?.cliProbes ?? own
  ctx.subagents.registerProvider(new CodexProvider(
    resolved.providerName,
    ctx,
    resolved,
    probes,
  ))
  ctx.inject(['harnessRegistry'], (scope: Context) => {
    const adapter: HarnessExecutionAdapter = {
      harnessId: 'codex',
      family: 'codex',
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
        const cwd = assertUsableCwd('subagent-codex', 'child cwd', request.cwd)
        const effectiveApprovalPolicy: CodexApprovalPolicy | undefined = resolved.approvalPolicy
          ?? (resolved.permissionMode === 'never'
            ? (request.permissionMode === 'full' ? 'never' : 'on-request')
            : undefined)
        // On win32, omit `sandbox: 'workspace-write'` unless explicitly configured because
        // nested WindowsJobRunner sandboxing fails in Codex app-server.
        const effectiveSandbox: CodexSandboxMode | undefined = resolved.sandbox
          ?? (resolved.permissionMode === 'never' && process.platform !== 'win32'
            ? 'workspace-write'
            : undefined)
        const threadParams = resolveConfiguredThreadParams(effectiveApprovalPolicy, effectiveSandbox)
        const handle = await startCodexRun({
          prompt: [{ type: 'text', text: request.prompt }],
          cwd,
          label: request.label,
          parent: request.parent as never,
          signal: request.signal,
        }, {
          cwd,
          // The worker's model wins over the one the deployment fixed.
          ...(request.descriptor.model ?? resolved.model) === undefined ? {} : { model: request.descriptor.model ?? resolved.model },
          permissionMode: resolved.permissionMode,
          ...(threadParams === undefined ? {} : { threadParams }),
          ephemeral: false,
          ...(request.cliSessionId === undefined ? {} : { resumeThreadId: request.cliSessionId }),
          ...(request.followUpPrompt === undefined ? {} : { followUpPrompt: request.followUpPrompt }),
          ...installedCodex(scope, { ...resolved.env, ...(request.env ?? {}) }),
          env: { ...resolved.env, ...(request.env ?? {}) },
          disposeGraceMs: resolved.disposeGraceMs,
          startTimeoutMs: resolved.startTimeoutMs,
          turnInactivityTimeoutMs: resolved.turnInactivityTimeoutMs,
          probes: probes(),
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
            unattendedFallback: resolved.permissionMode === 'dangerously-bypass-approvals-and-sandbox'
              ? 'allow'
              : 'reject',
          }),
          onError: (error, stopReason) => {
            scope.logger.warn(
              `subagent-codex "${resolved.providerName}": harness run failed (${stopReason}): ${error.message}`,
            )
          },
        })
        return harnessHandleOf(handle)
      },
    }
    scope.harnessRegistry.registerAdapter(adapter)
  })
}
