/**
 * Unified approval forwarding seam for external harness adapters (ACP, Claude Code,
 * Codex, and custom CLIs). Routes incoming harness permission requests through
 * Orsus's canonical `ctx.approval` service and active permission preset
 * (`ask` / `auto` / `full` / `never`), falling back fail-closed when unattended.
 *
 * @module @moonweaveai/orsus-subagent/harness-approval
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import {
  hasOpenTurn,
  type ApprovalPolicy,
  type ApprovalRiskLevel,
  type ApprovalRiskTier,
} from '@moonweaveai/orsus-user-approval'
import type { HarnessPermissionMode } from './harness-types.ts'

/** External harness permission question forwarded to Orsus approval policies. */
export interface HarnessApprovalForwardRequest {
  /** Harness identifier originating the request (e.g. `acp`, `claude-code`, `codex`). */
  readonly harnessId: string
  /** Optional Fleet scheduler run id when dispatched interactively without a parent Agent. */
  readonly runId?: string | undefined
  /** Tool or action name requested by the child harness. */
  readonly toolName: string
  /** Normalized action kind (`read`, `search`, `edit`, `execute`, `delete`, `fetch`, etc.). */
  readonly kind?: string | undefined
  /** Optional concise description of why the harness is asking. */
  readonly reason?: string | undefined
  /** Optional delegating parent Agent whose session owns the policy and audit log. */
  readonly parent?: Agent | undefined
  /** Explicit Fleet permission mode (`ask`, `auto`, `full`) applied when `parent` is absent. */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** Cancellation signal bound to the child run. */
  readonly signal?: AbortSignal | undefined
  /** Static unattended fallback when `ctx.approval` or an open parent turn is unavailable. */
  readonly unattendedFallback?: 'allow' | 'reject' | undefined
}

/** Normalized decision returned to the calling harness adapter. */
export interface HarnessApprovalForwardResult {
  /** Final permission outcome enforced on the child harness. */
  readonly decision: 'allowed' | 'denied' | 'cancelled'
  /** Effective Orsus mode that produced this decision. */
  readonly mode: 'full' | 'auto' | 'ask' | 'never' | 'unattended-allow' | 'unattended-reject'
  /** Safe concise explanation suitable for audit diagnostics. */
  readonly reason: string
}

const LOW_RISK_KINDS: ReadonlySet<string> = new Set([
  'read',
  'search',
  'think',
  'glob',
  'grep',
  'list',
  'inspect',
])

const HIGH_RISK_KINDS: ReadonlySet<string> = new Set([
  'delete',
  'execute',
  'shell',
  'bash',
  'command',
  'permission',
  'permissions',
])

const DESTRUCTIVE_TOOL_PATTERN = /(?:^|[:/._-])(rm|delete|remove|drop|exec|bash|shell|sudo|push|deploy|kill)(?:$|[:/._-])/iu

/**
 * Classify an external harness action by kind and name when autonomy is absent.
 * @param kind - normalized action category from the harness protocol.
 * @param toolName - tool identifier requested by the harness.
 * @returns deterministic risk level used by auto-approval and UI cards.
 */
export function classifyHarnessApprovalRisk(kind: string | undefined, toolName: string): ApprovalRiskLevel {
  const normalizedKind = kind?.trim().toLowerCase() ?? ''
  if (HIGH_RISK_KINDS.has(normalizedKind) || DESTRUCTIVE_TOOL_PATTERN.test(toolName)) {
    return 'high'
  }
  if (LOW_RISK_KINDS.has(normalizedKind)) {
    return 'low'
  }
  if (normalizedKind === 'edit' || normalizedKind === 'move' || normalizedKind === 'write' || normalizedKind === 'fetch') {
    return 'medium'
  }
  return 'medium'
}

interface DuckPermissionPresetsService {
  current?(session: Agent['session']): string | undefined
}

// Release packages cannot depend on the experimental autonomy package.
interface HarnessAutonomy {
  readonly riskPolicy: {
    assess(input: {
      readonly toolName: string
      readonly arguments: undefined
      readonly writeRoots: readonly string[]
    }): { readonly tier: ApprovalRiskTier; readonly riskLevel: ApprovalRiskLevel }
  }
}

interface DuckFleetApprovalQueue {
  getRun?(runId: string): unknown
  requestFleetApproval?(request: {
    readonly runId: string
    readonly harnessId: string
    readonly toolName: string
    readonly kind?: string | undefined
    readonly riskLevel: ApprovalRiskLevel
    readonly reason: string
    readonly signal?: AbortSignal | undefined
  }): Promise<'allow' | 'deny' | 'cancelled'>
}

function isFullAccessSession(ctx: Context, parent: Agent | undefined): boolean {
  if (parent === undefined) return false
  const presets = ctx.get('permissionPresets') as DuckPermissionPresetsService | undefined
  const activePreset = presets?.current?.(parent.session)
  if (activePreset === 'danger-full-access' || activePreset === 'full') return true
  if (activePreset !== undefined) return false
  const sandboxPolicy = ctx.get('sandboxPolicy')
  if (sandboxPolicy !== undefined) {
    try {
      const resolved = sandboxPolicy.resolve({ session: parent.session })
      if (resolved.mode === 'danger-full-access') return true
    } catch {
      // Sandbox policy lookup is advisory; fall back to approval policy evaluation.
    }
  }
  return false
}

/**
 * Forward one external harness permission prompt through Orsus's unified
 * `ctx.approval` service and permission presets (`ask` / `auto` / `full` / `never`).
 *
 * - Under `full` (`danger-full-access`): approves immediately and records audit metadata
 *   when the parent session has an open turn.
 * - Under `never`: denies deterministically without prompting.
 * - Under `auto` (Approve-for-me): uses the mounted autonomy assessor's Tier 0/1 assessment
 *   for auto-approval, with name and kind classification when autonomy is absent.
 *   Other actions, and every high-risk kind or name, require an interactive decision.
 * - Under `ask`: always delegates to `ctx.approval.request`, failing closed (`denied`) when
 *   no answerer is mounted.
 * - When `ctx.approval` or a live open parent turn is unavailable, falls back strictly to
 *   `unattendedFallback` (default `'reject'`, fail-closed).
 *
 * @param ctx - Host Cordis context carrying optional autonomy, approval, permission presets, and sandbox policy.
 * @param request - External harness permission question and parent attribution.
 * @returns Normalized allow/deny/cancel verdict and effective policy mode.
 */
export async function forwardHarnessApproval(
  ctx: Context,
  request: HarnessApprovalForwardRequest,
): Promise<HarnessApprovalForwardResult> {
  if (request.signal?.aborted) {
    return {
      decision: 'cancelled',
      mode: 'ask',
      reason: 'Harness run was cancelled before permission decision',
    }
  }

  const fallback = request.unattendedFallback ?? 'reject'
  const parent = request.parent
  const approval = ctx.get('approval')
  const toolLabel = `harness:${request.harnessId}:${request.toolName}`
  const safeReason = request.reason?.trim()
    || `External harness "${request.harnessId}" requested "${request.toolName}" (${request.kind ?? 'action'})`

  if (isFullAccessSession(ctx, parent)) {
    if (approval !== undefined && parent !== undefined && hasOpenTurn(parent.session)) {
      try {
        approval.record(parent, {
          toolName: toolLabel,
          reason: safeReason,
          origin: { source: 'policy' },
        })
      } catch {
        // Audit append errors during full-access fast path must not crash harness execution.
      }
    }
    return {
      decision: 'allowed',
      mode: 'full',
      reason: 'Permitted under full-access permission preset',
    }
  }

  const queued = request.runId !== undefined
    && (ctx.get('harnessScheduler' as string) as DuckFleetApprovalQueue | undefined)?.getRun?.(request.runId) !== undefined
  if ((parent === undefined || (queued && approval?.effectivePolicy(parent.session) !== 'never')) && request.permissionMode === 'full') {
    return {
      decision: 'allowed',
      mode: 'full',
      reason: 'Permitted under fleet full-access permission mode',
    }
  }

  const autonomy = ctx.get('autonomy' as string) as HarnessAutonomy | undefined
  const assessment = autonomy?.riskPolicy.assess({ toolName: request.toolName, arguments: undefined, writeRoots: [] })
  // The harness chooses its tool names, so a harmless one does not lower the risk of the kind it declares.
  const declared = classifyHarnessApprovalRisk(request.kind, request.toolName)
  const riskLevel = assessment === undefined || (declared === 'high' && assessment.riskLevel !== 'critical')
    ? declared
    : assessment.riskLevel
  const autoSafe = assessment === undefined ? declared === 'low' : declared !== 'high' && assessment.tier <= 1

  // A worker asks in its own tab, so the question also reaches the person when the parent's turn has ended.
  // A run id the scheduler does not know has no tab to ask in; its parent answers.
  const workerQueue = queued
  if (workerQueue && parent !== undefined && approval?.effectivePolicy(parent.session) === 'never') {
    return { decision: 'denied', mode: 'never', reason: 'Denied deterministically under approval policy "never"' }
  }
  if (parent === undefined || workerQueue) {
    const fleetMode = request.permissionMode ?? (workerQueue ? 'ask' : undefined)
    if (fleetMode === 'auto' && autoSafe) {
      return {
        decision: 'allowed',
        mode: 'auto',
        reason: 'Auto-approved Tier 0/1 low-risk fleet action under mode "auto"',
      }
    }
    const scheduler = ctx.get('harnessScheduler' as string) as DuckFleetApprovalQueue | undefined
    if (fleetMode !== undefined && typeof scheduler?.requestFleetApproval === 'function') {
      const verdict = await scheduler.requestFleetApproval({
        runId: request.runId ?? 'fleet-unscoped',
        harnessId: request.harnessId,
        toolName: request.toolName,
        kind: request.kind,
        riskLevel,
        reason: safeReason,
        signal: request.signal,
      })
      if (verdict === 'allow') {
        return {
          decision: 'allowed',
          mode: fleetMode,
          reason: `Approved via Fleet Console interactive queue under mode "${fleetMode}"`,
        }
      }
      if (verdict === 'cancelled') {
        return {
          decision: 'cancelled',
          mode: fleetMode,
          reason: `Cancelled while awaiting Fleet Console approval under mode "${fleetMode}"`,
        }
      }
      return {
        decision: 'denied',
        mode: fleetMode,
        reason: `Denied via Fleet Console interactive queue under mode "${fleetMode}"`,
      }
    }
  }

  if (approval === undefined || parent === undefined) {
    return fallback === 'allow'
      ? {
        decision: 'allowed',
        mode: 'unattended-allow',
        reason: 'Allowed by unattended harness permission policy',
      }
      : {
        decision: 'denied',
        mode: 'unattended-reject',
        reason: 'Denied fail-closed: no live approval context available',
      }
  }

  const policy: ApprovalPolicy = approval.effectivePolicy(parent.session)
  if (policy === 'never') {
    return {
      decision: 'denied',
      mode: 'never',
      reason: 'Denied deterministically under approval policy "never"',
    }
  }

  const openTurn = hasOpenTurn(parent.session)

  if (policy === 'auto' && autoSafe) {
    if (openTurn) {
      try {
        approval.record(parent, {
          toolName: toolLabel,
          reason: safeReason,
          origin: { source: 'policy' },
        })
      } catch {
        // Recording auto-approved low-risk read actions is best-effort when turn closes concurrently.
      }
    }
    return {
      decision: 'allowed',
      mode: 'auto',
      reason: 'Auto-approved low-risk harness action under policy "auto"',
    }
  }

  if (!openTurn) {
    return fallback === 'allow'
      ? {
        decision: 'allowed',
        mode: 'unattended-allow',
        reason: 'Allowed by unattended fallback outside an open parent turn',
      }
      : {
        decision: 'denied',
        mode: 'unattended-reject',
        reason: 'Denied fail-closed outside an open parent turn',
      }
  }

  const outcome = await approval.request({
    agent: parent,
    toolName: toolLabel,
    reason: safeReason,
    riskLevel,
    riskReason: `Forwarded from external harness ${request.harnessId}`,
    ...request.signal === undefined ? {} : { signal: request.signal },
  })

  switch (outcome) {
    case 'allowed-once':
      return {
        decision: 'allowed',
        mode: policy,
        reason: `Approved via ctx.approval under policy "${policy}"`,
      }
    case 'cancelled':
      return {
        decision: 'cancelled',
        mode: policy,
        reason: `Cancelled while awaiting approval under policy "${policy}"`,
      }
    case 'rejected':
      return {
        decision: 'denied',
        mode: policy,
        reason: `Rejected via ctx.approval under policy "${policy}"`,
      }
    case 'unavailable':
      return {
        decision: 'denied',
        mode: policy,
        reason: `Denied fail-closed: no approval answerer available under policy "${policy}"`,
      }
  }
}
