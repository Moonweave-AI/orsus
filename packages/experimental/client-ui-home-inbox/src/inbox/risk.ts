/**
 * Risk class and plain-language description of an open decision. The Host stores the class on each row, and the page
 * and the notification filter read that one value. The file imports no other package, so the browser bundle and the
 * Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/risk
 */

/** How much an approval can change outside the Space. */
export type InboxRisk = 'low' | 'medium' | 'high'

/** Tool names whose approval lets an agent run commands, remove data, publish, or move value. */
const HIGH = new RegExp('(?:^|[^a-z])(?:bash|shell|exec|execute|run|terminal|delete|remove|rm|kill|push|deploy|publish|send|pay|payment|'
  + 'transfer|purchase|drop)(?:[^a-z]|$)', 'u')
/** Tool names whose approval lets an agent change files or records. */
const MEDIUM = /(?:^|[^a-z])(?:write|edit|create|update|patch|move|rename|post|upload|install|commit|save|apply)(?:[^a-z]|$)/u

/**
 * Classify one open decision.
 * @param item - the kind and, for a tool approval, the tool the item would run.
 * @returns `high` for a tool that runs commands, deletes, publishes, or pays; `medium` for a tool that changes
 * files or records, and for an approval, requisition, or proposal that changes the organization; otherwise `low`.
 */
export function inboxRisk(item: { readonly kind: string; readonly toolCall?: { readonly toolName: string } }): InboxRisk {
  if (item.toolCall !== undefined) {
    const name = item.toolCall.toolName.toLowerCase()
    if (HIGH.test(name)) return 'high'
    return MEDIUM.test(name) ? 'medium' : 'low'
  }
  return item.kind === 'requisition' || item.kind === 'approval' ? 'medium' : 'low'
}

/** Plain-language description of a tool call: a verb phrase key and the one value it names. */
export interface PlainCall {
  /** Which sentence to use. */
  readonly kind: 'command' | 'read' | 'write' | 'fetch' | 'search' | 'generic'
  /** The command, path, address, or query; absent when the stored arguments name none. */
  readonly target?: string
}

/** Argument fields that name the target of a call, by sentence kind. */
const TARGET_FIELDS: readonly (readonly [PlainCall['kind'], readonly string[]])[] = [
  ['command', ['command', 'cmd', 'script']],
  ['fetch', ['url', 'uri']],
  ['search', ['query', 'pattern', 'q']],
  ['write', ['file_path', 'path', 'filePath', 'filename']],
]

/**
 * Describe a tool call without its tool name. The text is a hint only; the page still shows the complete stored
 * arguments before an approval.
 * @param call - the stored tool name and argument JSON text.
 * @returns the sentence kind and the value it names.
 */
export function plainCall(call: { readonly toolName: string; readonly arguments?: string }): PlainCall {
  let parsed: unknown
  try { parsed = call.arguments === undefined ? undefined : JSON.parse(call.arguments) }
  catch (_error: unknown) { parsed = undefined }
  const fields = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  const name = call.toolName.toLowerCase()
  for (const [kind, keys] of TARGET_FIELDS) {
    for (const key of keys) {
      const value = fields[key]
      if (typeof value !== 'string' || value.trim() === '') continue
      const sentence = kind === 'write' ? (MEDIUM.test(name) || HIGH.test(name) ? 'write' : 'read') : kind
      return { kind: sentence, target: value.trim().slice(0, 200) }
    }
  }
  return { kind: 'generic' }
}
