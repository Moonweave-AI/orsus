/**
 * What an allowance may cover: the scopes offered for approvals and the tool-level matcher stored on grants.
 * @module @moonweaveai/cantilune-experimental-autonomy/allowance-scope
 */

import type { AutonomyActionClass } from './action-classes.ts'
import type { AllowanceMatcher, ApprovalScope } from './allowance-types.ts'

/**
 * Action classes that denote higher-impact actions (messaging people, external sends, merges, spending, or workforce).
 */
export const SENSITIVE_ACTION_CLASSES: ReadonlySet<AutonomyActionClass> = new Set<AutonomyActionClass>([
  'message-human', 'external-send', 'merge-deploy', 'spend', 'workforce',
])

/** Tool names that run commands or type into a terminal. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])

/** Prefix of the persistent terminal tools. */
const TERMINAL_TOOL_PREFIX = 'terminal_'

/**
 * Whether a call belongs to a high-impact command, terminal, or sensitive action class.
 * @param toolName - registered tool name.
 * @param actionClass - class of the call.
 * @returns true for a command or terminal tool and for every class in {@link SENSITIVE_ACTION_CLASSES}.
 */
export function isSensitiveCall(toolName: string, actionClass: AutonomyActionClass): boolean {
  return COMMAND_TOOLS.has(toolName) || toolName.startsWith(TERMINAL_TOOL_PREFIX) || SENSITIVE_ACTION_CLASSES.has(actionClass)
}

/**
 * The lifetimes a human may choose when approving a call. All tools — including shell, file edits, web fetch, and
 * MCP tools — offer `once`, `session`, `hour`, and `always` so approving once works without repeated prompts.
 * @param _toolName - registered tool name.
 * @param _actionClass - class of the call.
 * @returns every approval scope in display order.
 */
export function approvalScopesOf(_toolName: string, _actionClass: AutonomyActionClass): readonly ApprovalScope[] {
  return ['once', 'session', 'hour', 'always']
}

/**
 * The calls an allowance for an approved call covers. Scopes by `(residentId/sessionId, toolName)` (`kind: 'any'`)
 * rather than hashing exact arguments so approving a tool like `bash` or `write_file` once covers subsequent calls
 * of that tool with different arguments.
 * @param _args - parsed model arguments of the approved call.
 * @returns the tool-wide matcher `{ kind: 'any' }`.
 */
export function matcherOf(_args: unknown): AllowanceMatcher {
  return { kind: 'any' }
}
