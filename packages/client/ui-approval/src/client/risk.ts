/** Display-only risk classification of an approval request by the requesting tool and optional Host metadata. */

/** What the requesting tool does, in the terms shown to the reader. */
export type ApprovalAction = 'commands' | 'files' | 'network' | 'other'

/** Risk badge level shown beside the request. */
export type ApprovalRisk = 'critical' | 'high' | 'medium' | 'low'

/** Four-tier risk ladder level supplied by the Host smart risk policy. */
export type ApprovalRiskTier = 0 | 1 | 2 | 3

const COMMAND_TOOLS = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])
const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const NETWORK_TOOLS = new Set(['web_fetch', 'web_search'])

/**
 * Classify a requesting tool when the Host supplied no structured risk metadata.
 * The result only labels the card: it never changes what is asked of, or granted by, the decision.
 * @param toolName - wire tool name from the approval request.
 * @returns the action kind and its fallback risk level.
 */
export function classifyApproval(toolName: string): { action: ApprovalAction; risk: ApprovalRisk } {
  if (COMMAND_TOOLS.has(toolName) || toolName.startsWith('terminal_')) return { action: 'commands', risk: 'high' }
  if (FILE_TOOLS.has(toolName)) return { action: 'files', risk: 'medium' }
  if (NETWORK_TOOLS.has(toolName)) return { action: 'network', risk: 'medium' }
  return { action: 'other', risk: 'low' }
}

const DISCARD_COMMAND = /\bgit\s+(?:restore(?![^;&|]*--staged)|checkout\s+(?:\S+\s+)?--\s|reset\s[^;&|]*--hard|clean\s+-\S*f)/u

/**
 * Read the command of a call that throws away uncommitted work (`git restore`, `git checkout --`,
 * `git reset --hard`, `git clean -f`). The result only selects the card that presents the request: it never
 * changes what is asked of, or granted by, the decision.
 * @param toolName - wire tool name from the approval request.
 * @param argumentsJson - arguments text of the call, when known.
 * @returns the complete command, or `undefined` for every other call.
 */
export function discardingCommand(toolName: string, argumentsJson: string | undefined): string | undefined {
  if (argumentsJson === undefined || classifyApproval(toolName).action !== 'commands') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsJson)
  } catch {
    // Arguments that are not JSON name no command; the ordinary card shows their text.
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || !('command' in parsed)) return undefined
  const { command } = parsed
  return typeof command === 'string' && DISCARD_COMMAND.test(command) ? command : undefined
}

/**
 * Resolve the effective display risk and action kind for a pending approval, preferring
 * Host-provided `riskLevel` and `riskTier` before falling back to {@link classifyApproval}.
 * @param toolName - wire tool name from the approval request.
 * @param server - optional server-provided risk level and tier metadata.
 * @returns action kind, resolved risk severity, and optional risk tier.
 */
export function resolveApprovalRisk(
  toolName: string,
  server?: {
    readonly riskLevel?: ApprovalRisk | undefined
    readonly riskTier?: ApprovalRiskTier | undefined
  },
): { readonly action: ApprovalAction; readonly risk: ApprovalRisk; readonly tier?: ApprovalRiskTier | undefined } {
  const fallback = classifyApproval(toolName)
  const riskFromTier: ApprovalRisk | undefined = server?.riskTier === undefined
    ? undefined
    : server.riskTier >= 3
      ? 'high'
      : server.riskTier === 2
        ? 'medium'
        : 'low'
  const risk = server?.riskLevel ?? riskFromTier ?? fallback.risk
  return {
    action: fallback.action,
    risk,
    ...(server?.riskTier === undefined ? {} : { tier: server.riskTier }),
  }
}
