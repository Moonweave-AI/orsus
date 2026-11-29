/**
 * What an allowance may cover: the operation a human approved, and which action classes may be allowed beyond one call.
 * @module @moonweaveai/dsh-experimental-autonomy/allowance-scope
 */

import { createHash } from 'node:crypto'
import type { ActionClass } from '@moonweaveai/dsh-experimental-resident/types'
import type { AllowanceMatcher, ApprovalScope } from './allowance-types.ts'

/**
 * Action classes whose calls are approved one at a time: a `session` or `hour` allowance would let later calls with
 * other arguments act on people, the outside world, the repository, money, or the workforce without a decision.
 */
export const SENSITIVE_ACTION_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>([
  'message-human', 'external-send', 'merge-deploy', 'spend', 'workforce',
])

/** Tool names that run commands or type into a terminal. Every call of them is sensitive whatever class it has. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])

/** Prefix of the persistent terminal tools. */
const TERMINAL_TOOL_PREFIX = 'terminal_'

/** Top-level string arguments that select the operation of a tool that has several, in the order they are tried. */
const OPERATION_FIELDS = ['operation', 'action'] as const

/**
 * Whether a call must be approved one call at a time.
 * @param toolName - registered tool name.
 * @param actionClass - class of the call.
 * @returns true for a command or terminal tool and for every class in {@link SENSITIVE_ACTION_CLASSES}.
 */
export function isSensitiveCall(toolName: string, actionClass: ActionClass): boolean {
  return COMMAND_TOOLS.has(toolName) || toolName.startsWith(TERMINAL_TOOL_PREFIX) || SENSITIVE_ACTION_CLASSES.has(actionClass)
}

/**
 * The lifetimes a human may choose when approving a call. `always` changes a plugin permission, never an allowance,
 * so it stays offered.
 * @param toolName - registered tool name.
 * @param actionClass - class of the call.
 * @returns `once` and `always` for a sensitive call, otherwise every scope.
 */
export function approvalScopesOf(toolName: string, actionClass: ActionClass): readonly ApprovalScope[] {
  return isSensitiveCall(toolName, actionClass) ? ['once', 'always'] : ['once', 'session', 'hour', 'always']
}

/**
 * The calls an allowance for an approved call may cover: the same operation of the tool when its arguments name one,
 * otherwise only calls with the same arguments.
 * @param args - parsed model arguments of the approved call.
 * @returns the matcher to store with the allowance.
 */
export function matcherOf(args: unknown): AllowanceMatcher {
  if (typeof args === 'object' && args !== null) {
    const record = args as Record<string, unknown>
    for (const field of OPERATION_FIELDS) {
      const value = record[field]
      if (typeof value === 'string' && value.length > 0) return { kind: 'operation', field, value }
    }
  }
  return { kind: 'arguments', sha256: createHash('sha256').update(JSON.stringify(args ?? null)).digest('hex') }
}
