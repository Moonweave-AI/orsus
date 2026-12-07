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
} from '@moonweaveai/orsus-user-approval'

/** External harness permission question forwarded to Orsus approval policies. */
export interface HarnessApprovalForwardRequest {
  /** Harness identifier originating the request (e.g. `acp`, `claude-code`, `codex`). */
  readonly harnessId: string
  /** Tool or action name requested by the child harness. */
  readonly toolName: string
  /** Normalized action kind (`read`, `search`, `edit`, `execute`, `delete`, `fetch`, etc.). */
  readonly kind?: string | undefined
  /** Optional concise description of why the harness is asking. */
  readonly reason?: string | undefined
  /** Optional delegating parent Agent whose session owns the policy and audit log. */
  readonly parent?: Agent | undefined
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
 * Classify an external harness action into Orsus's risk-level vocabulary.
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
 * - Under `auto` (Approve-for-me): auto-approves low-risk read/search actions (recording
 *   audit metadata when possible) and escalates medium/high-risk actions to `ctx.approval.request`.
 * - Under `ask`: always delegates to `ctx.approval.request`, failing closed (`denied`) when
 *   no answerer is mounted.
 * - When `ctx.approval` or a live open parent turn is unavailable, falls back strictly to
 *   `unattendedFallback` (default `'reject'`, fail-closed).
 *
 * @param ctx - Host Cordis context carrying optional `approval`, `permissionPresets`, and `sandboxPolicy`.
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
  const riskLevel = classifyHarnessApprovalRisk(request.kind, request.toolName)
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

  if (policy === 'auto' && riskLevel === 'low') {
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
