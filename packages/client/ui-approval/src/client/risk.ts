/** Display-only risk classification of an approval request by the requesting tool. */

/** What the requesting tool does, in the terms shown to the reader. */
export type ApprovalAction = 'commands' | 'files' | 'network' | 'other'

/** Risk badge level shown beside the request. */
export type ApprovalRisk = 'high' | 'medium' | 'low'

const COMMAND_TOOLS = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])
const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const NETWORK_TOOLS = new Set(['web_fetch', 'web_search'])

/**
 * Classify a requesting tool. The result only labels the card: it never
 * changes what is asked of, or granted by, the decision.
 * @param toolName - wire tool name from the approval request.
 * @returns the action kind and its risk level.
 */
export function classifyApproval(toolName: string): { action: ApprovalAction; risk: ApprovalRisk } {
  if (COMMAND_TOOLS.has(toolName) || toolName.startsWith('terminal_')) return { action: 'commands', risk: 'high' }
  if (FILE_TOOLS.has(toolName)) return { action: 'files', risk: 'medium' }
  if (NETWORK_TOOLS.has(toolName)) return { action: 'network', risk: 'medium' }
  return { action: 'other', risk: 'low' }
}
