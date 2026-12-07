/** Chat-owned approval detail resolving a correlated Tool call's command or target preview. */
import type { PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-approval/client'
import type { ChatNode } from '../contract/chat-nodes.ts'
import css from './ApprovalCommand.module.css'

interface ApprovalToolCall {
  readonly callId: string
  readonly argsRaw: string
}

/**
 * Extract a shell command from a correlated Tool call when its arguments carry one.
 * @param call - Tool call arguments, when a correlated call exists.
 * @returns command text, or undefined for absent, malformed, or unrelated arguments.
 */
export function commandOf(call: ApprovalToolCall | undefined): string | undefined {
  if (call === undefined) return undefined
  try {
    const args = JSON.parse(call.argsRaw) as Record<string, unknown>
    return typeof args.command === 'string' ? args.command : undefined
  } catch {
    return undefined
  }
}

function previewOf(call: ApprovalToolCall | undefined): string | undefined {
  const command = commandOf(call)
  if (command !== undefined) return command
  if (call === undefined) return undefined
  try {
    const args = JSON.parse(call.argsRaw) as Record<string, unknown>
    for (const key of ['path', 'file_path', 'filePath', 'url', 'uri', 'target'] as const) {
      const value = args[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Render the command or target of the Chat Tool node correlated with an approval.
 * Defaults to a single-line truncated code strip; expands when hosted inside an expanded details panel.
 * @param props - Approval identity and Session-standard Chat selector hook.
 * @returns command or target preview when the correlated call carries one.
 */
export function ApprovalCommand({ callId, useChat }: PropsRuntime<'conversation.approval.detail'>) {
  const detail = useChat((snapshot) => {
    for (const node of snapshot.nodes.values()) {
      const root = node.kind === 'tool-call' ? (node as ChatNode<'tool-call'>).data.root : undefined
      if (root !== undefined && root.callId === callId && !('kind' in root) && root.phase === 'start') return previewOf(root)
    }
    return undefined
  })
  if (detail === undefined) return null
  return <code className={css.command} data-approval-command="" title={detail}>{detail}</code>
}
