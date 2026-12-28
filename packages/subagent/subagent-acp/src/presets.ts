/**
 * Built-in ACP harness preset profiles and generic configurable ACP factory
 * built directly over the unified `subagent-acp` protocol engine (zero
 * duplicated spawn or JSON-RPC protocol boilerplate).
 *
 * Covers OpenCode (`opencode`), Antigravity (`agy`), Gemini CLI (`gemini`),
 * and any user-registered generic ACP/CLI custom harness.
 *
 * @module @moonweaveai/orsus-subagent-acp/presets
 */

import type { Context } from '@moonweaveai/cordis'
import type {
  CustomHarnessSpec,
  DynamicAcpLauncher,
  HarnessCapabilities,
  HarnessExecutionAdapter,
  HarnessExecutionHandle,
  HarnessExecutionRequest,
  HarnessFamily,
} from '@moonweaveai/orsus-subagent'
import { harnessHandleOf, assertUsableCwd, forwardHarnessApproval } from '@moonweaveai/orsus-subagent'
import {
  acpConfigurationFailure,
  DEFAULT_DISPOSE_EOF_GRACE_MS,
  DEFAULT_DISPOSE_GRACE_MS,
  startAcpRun,
  type AcpRunSpec,
  type PermissionPolicy,
} from './run.ts'

/** Built-in ACP preset identifiers supported out of the box. */
export type AcpHarnessPresetId = 'opencode' | 'antigravity' | 'gemini-cli'

/** Preset descriptor defining default CLI invocation and metadata for one ACP engine. */
export interface AcpHarnessPreset {
  /** Canonical harness id matching `HarnessRegistry`. */
  readonly harnessId: AcpHarnessPresetId
  /** Canonical harness family. */
  readonly family: Extract<HarnessFamily, 'opencode' | 'antigravity' | 'gemini-cli'>
  /** Default `ctx.subagents` provider name. */
  readonly providerName: string
  /** CLI executable name. */
  readonly command: string
  /** Default ACP server flags. */
  readonly args: readonly string[]
  /** Default permission policy (`orsus-approval` forwards through `ctx.approval`). */
  readonly permission: PermissionPolicy
  /** Advertised harness capabilities. */
  readonly capabilities: HarnessCapabilities
}

/** Canonical built-in ACP presets for OpenCode, Antigravity (`agy`), and Gemini CLI (`gemini`). */
export const ACP_HARNESS_PRESETS: Readonly<Record<AcpHarnessPresetId, AcpHarnessPreset>> = {
  opencode: {
    harnessId: 'opencode',
    family: 'opencode',
    providerName: 'opencode',
    command: 'opencode',
    args: ['acp'],
    permission: 'orsus-approval',
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  antigravity: {
    harnessId: 'antigravity',
    family: 'antigravity',
    providerName: 'antigravity',
    command: 'agy',
    args: ['acp'],
    permission: 'orsus-approval',
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  'gemini-cli': {
    harnessId: 'gemini-cli',
    family: 'gemini-cli',
    providerName: 'gemini-cli',
    command: 'gemini',
    args: ['--acp'],
    permission: 'orsus-approval',
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
}

/** Resolved plugin configuration built from a preset or custom ACP specification. */
export interface AcpPresetConfig {
  /** Provider name registered on `ctx.subagents`. */
  readonly providerName: string
  /** Harness id registered on `ctx.harnessRegistry`. */
  readonly harnessId: string
  /** Executable binary to spawn. */
  readonly command: string
  /** CLI arguments passed to `command`. */
  readonly args: string[]
  /** Permission policy (`orsus-approval`, `allow`, or `reject`). */
  readonly permission: PermissionPolicy
  /** Explicit environment overrides layered after scrubbing. */
  readonly env: Record<string, string>
  /** Tier-1 EOF teardown grace (ms). */
  readonly disposeEofGraceMs: number
  /** Termination escalation grace (ms). */
  readonly disposeGraceMs: number
}

/**
 * Create a resolved `subagent-acp` plugin config for OpenCode, Antigravity, or Gemini CLI.
 * @param presetId - Built-in ACP preset identifier.
 * @param overrides - Optional deployment overrides for command, args, env, or permission policy.
 * @returns Complete ACP plugin configuration.
 */
export function createAcpPresetConfig(
  presetId: AcpHarnessPresetId,
  overrides: Partial<AcpPresetConfig> = {},
): AcpPresetConfig {
  const preset = ACP_HARNESS_PRESETS[presetId]
  return {
    providerName: overrides.providerName ?? preset.providerName,
    harnessId: overrides.harnessId ?? preset.harnessId,
    command: overrides.command ?? preset.command,
    args: overrides.args === undefined ? [...preset.args] : [...overrides.args],
    permission: overrides.permission ?? preset.permission,
    env: { ...(overrides.env ?? {}) },
    disposeEofGraceMs: overrides.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS,
    disposeGraceMs: overrides.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
  }
}

/**
 * Create a resolved `subagent-acp` plugin config for a user-registered generic ACP harness.
 * @param spec - User-registered custom harness definition.
 * @param overrides - Optional permission or disposal grace overrides.
 * @returns Complete ACP plugin configuration.
 */
export function createCustomAcpConfig(
  spec: CustomHarnessSpec,
  overrides: Partial<Pick<AcpPresetConfig, 'permission' | 'disposeEofGraceMs' | 'disposeGraceMs'>> = {},
): AcpPresetConfig {
  return {
    providerName: spec.providerName ?? spec.id,
    harnessId: spec.id,
    command: spec.command,
    args: [...(spec.args ?? ['acp'])],
    permission: overrides.permission ?? 'orsus-approval',
    env: { ...(spec.env ?? {}) },
    disposeEofGraceMs: overrides.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS,
    disposeGraceMs: overrides.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
  }
}

/**
 * Launch one live ACP execution handle for any `HarnessExecutionRequest` on the unified
 * `startAcpRun` engine, wiring `ctx.approval` forwarding, streaming events, and steer/interrupt.
 * @param ctx - Host Cordis context carrying `subprocess` and optional `approval`.
 * @param request - Scheduler execution request.
 * @param options - Optional permission policy and grace timing overrides.
 * @returns Live controllable harness execution handle.
 */
export async function launchAcpHarnessRun(
  ctx: Context,
  request: HarnessExecutionRequest,
  options: {
    readonly command?: string | undefined
    readonly args?: readonly string[] | undefined
    readonly permission?: PermissionPolicy | undefined
    readonly env?: Readonly<Record<string, string>> | undefined
    readonly disposeEofGraceMs?: number | undefined
    readonly disposeGraceMs?: number | undefined
  } = {},
): Promise<HarnessExecutionHandle> {
  let cwd: string
  try {
    cwd = assertUsableCwd('subagent-acp', 'child cwd', request.cwd)
  } catch (error: unknown) {
    throw acpConfigurationFailure(error)
  }

  const permission = options.permission ?? 'orsus-approval'
  const harnessId = request.descriptor.id
  const command = options.command ?? request.descriptor.command
  // The catalogued name is replaced by the program found on this computer, which may be outside `PATH`.
  const executable = command === request.descriptor.command
    ? ctx.get('harnessRegistry')?.executableOf(harnessId) ?? command
    : command
  const spec: AcpRunSpec = {
    command: executable,
    args: [...(options.args ?? request.descriptor.args)],
    ...request.descriptor.model === undefined ? {} : { model: request.descriptor.model },
    cwd,
    permission,
    env: { ...(request.env ?? {}), ...(options.env ?? {}) },
    disposeEofGraceMs: options.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS,
    disposeGraceMs: options.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
    harnessId,
    runId: request.runId,
    spawn: spawnSpec => ctx.subprocess.spawn(spawnSpec),
    onEvent: request.onEvent,
    requestApproval: permission === 'orsus-approval'
      ? approvalReq => forwardHarnessApproval(ctx, {
        harnessId,
        runId: request.runId,
        toolName: approvalReq.toolName,
        kind: approvalReq.kind,
        reason: approvalReq.reason,
        action: approvalReq.action,
        cwd,
        parent: request.parent,
        permissionMode: request.permissionMode,
        signal: request.signal,
        unattendedFallback: 'reject',
      })
      : undefined,
    onError: (error, stopReason) => {
      ctx.logger.warn(`subagent-acp "${harnessId}": harness run failed (${stopReason}): ${error.message}`)
    },
  }

  const handle = await startAcpRun({
    prompt: [{ type: 'text', text: request.prompt }],
    cwd,
    label: request.label,
    parent: request.parent as never,
    signal: request.signal,
  }, spec)

  // ACP runs one prompt at a time per session.
  return harnessHandleOf(handle, { steerable: false })
}

/**
 * Create a {@link HarnessExecutionAdapter} backed by the unified ACP protocol engine.
 * @param ctx - Host Cordis context carrying `subprocess` and optional `approval`.
 * @param config - Resolved ACP preset or custom configuration.
 * @returns Execution adapter registerable on `ctx.harnessRegistry`.
 */
export function createAcpHarnessAdapter(
  ctx: Context,
  config: AcpPresetConfig,
): HarnessExecutionAdapter {
  return {
    harnessId: config.harnessId,
    providerName: config.providerName,
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: config.permission === 'orsus-approval',
      mcp: true,
      structuredDiff: true,
    },
    start(request: HarnessExecutionRequest): Promise<HarnessExecutionHandle> {
      const preset = Object.hasOwn(ACP_HARNESS_PRESETS, config.harnessId)
        ? ACP_HARNESS_PRESETS[config.harnessId as AcpHarnessPresetId]
        : undefined
      const usesDefaultPresetArgs = preset !== undefined
        && config.args.length === preset.args.length
        && config.args.every((arg, index) => arg === preset.args[index])
      const resolvedArgs = usesDefaultPresetArgs && request.descriptor.args.length > 0
        ? request.descriptor.args
        : config.args
      return launchAcpHarnessRun(ctx, request, {
        command: config.command,
        args: resolvedArgs,
        permission: config.permission,
        env: config.env,
        disposeEofGraceMs: config.disposeEofGraceMs,
        disposeGraceMs: config.disposeGraceMs,
      })
    },
  }
}

/**
 * Create the shared {@link DynamicAcpLauncher} so any ACP preset or user-registered
 * `acp-custom` harness in `HarnessRegistry` executes on the single ACP engine.
 * @param ctx - Host Cordis context carrying `subprocess` and optional `approval`.
 * @param defaults - Optional default permission policy and disposal grace timings.
 * @returns Dynamic ACP launcher registered on `ctx.harnessRegistry`.
 */
export function createDynamicAcpLauncher(
  ctx: Context,
  defaults: {
    readonly permission?: PermissionPolicy | undefined
    readonly disposeEofGraceMs?: number | undefined
    readonly disposeGraceMs?: number | undefined
  } = {},
): DynamicAcpLauncher {
  return (request: HarnessExecutionRequest) => launchAcpHarnessRun(ctx, request, {
    permission: defaults.permission ?? 'orsus-approval',
    disposeEofGraceMs: defaults.disposeEofGraceMs,
    disposeGraceMs: defaults.disposeGraceMs,
  })
}
