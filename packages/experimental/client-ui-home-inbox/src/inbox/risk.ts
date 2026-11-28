/**
 * Risk class and plain-language description of an open decision. The Host stores the class on each row, and the page
 * and the notification filter read that one value. The file imports no other package, so the browser bundle and the
 * Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/risk
 */

/** How much an approval can change outside the Space. */
export type InboxRisk = 'low' | 'medium' | 'high'

/**
 * Tool names whose approval runs commands, files, or network calls. The sets copy `classifyApproval` in
 * `@moonweaveai/dsh-client-ui-approval`; a test compares both functions so the inbox never rates a tool lower than
 * the session approval card.
 */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])
const FILE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'apply_patch'])
const NETWORK_TOOLS: ReadonlySet<string> = new Set(['web_fetch', 'web_search'])

/**
 * Rate one tool by name.
 * @param toolName - the registered tool name.
 * @returns `high` for command tools, `medium` for file and network tools, otherwise `low`.
 */
export function toolRisk(toolName: string): InboxRisk {
  if (COMMAND_TOOLS.has(toolName) || toolName.startsWith('terminal_')) return 'high'
  return FILE_TOOLS.has(toolName) || NETWORK_TOOLS.has(toolName) ? 'medium' : 'low'
}

/** The tool an autonomy draft or report describes, read from the text the autonomy plugin posts. */
export interface AutonomyCall {
  /** `draft` waits for approval; `ran` reports a call the agent already made. */
  readonly state: 'draft' | 'ran'
  /** Tool name. */
  readonly toolName: string
  /** Argument JSON text as posted; may be cut short. */
  readonly arguments?: string
  /** Whether the turn carried untrusted input. */
  readonly untrusted: boolean
  /** Session id from the trigger, when recorded. */
  readonly session?: string
}

/**
 * Read the autonomy plugin's draft or report text.
 * @param item - the stored kind, title, body, and trigger.
 * @returns the described call, or `undefined` when the item is not an autonomy draft or report.
 */
export function autonomyCall(item: {
  readonly kind: string
  readonly title: string
  readonly body: string
  readonly trigger?: string
}): AutonomyCall | undefined {
  const title = /^(Draft|Ran): (\S+)$/u.exec(item.title)
  if (title === null || item.kind !== (title[1] === 'Draft' ? 'draft' : 'brief')) return undefined
  const toolName = title[2] ?? ''
  if (!item.body.startsWith(`${toolName} (`)) return undefined
  const marker = 'Arguments: '
  const at = item.body.indexOf(marker)
  const args = at < 0 ? undefined : item.body.slice(at + marker.length)
  const session = /^session (\S+)$/u.exec(item.trigger ?? '')?.[1]
  return {
    state: title[1] === 'Draft' ? 'draft' : 'ran',
    toolName,
    ...(args === undefined || args === '' ? {} : { arguments: args }),
    untrusted: item.body.includes('The turn carried untrusted input.'),
    ...(session === undefined ? {} : { session }),
  }
}

/**
 * Gather the fields risk and description read from a stored inbox item.
 * @param item - the stored item.
 * @returns the source for {@link inboxRisk} and {@link describeApproval}.
 */
export function riskSource(item: {
  readonly kind: string
  readonly title: string
  readonly body: string
  readonly basis: { readonly trigger?: string | undefined }
  readonly toolCall?: { readonly toolName: string; readonly arguments?: string | undefined } | undefined
}): RiskSource {
  return {
    kind: item.kind,
    title: item.title,
    body: item.body,
    ...(item.basis.trigger === undefined ? {} : { trigger: item.basis.trigger }),
    ...(item.toolCall === undefined ? {} : { toolCall: item.toolCall }),
  }
}

/** What the risk and the plain description of one decision are read from. */
export interface RiskSource {
  /** Stored kind. */
  readonly kind: string
  /** Stored title. */
  readonly title?: string
  /** Stored body. */
  readonly body?: string
  /** Stored trigger text. */
  readonly trigger?: string
  /** The call approving runs, when the item records one. */
  readonly toolCall?: { readonly toolName: string; readonly arguments?: string | undefined }
}

/**
 * Classify one open decision.
 * @param item - the kind and the tool the item would run, recorded as a call or in autonomy draft text.
 * @returns the rating of the tool, as `classifyApproval` rates it; for an approval, requisition, or proposal that
 * runs no tool, `medium`; otherwise `low`.
 */
export function inboxRisk(item: RiskSource): InboxRisk {
  const toolName = item.toolCall?.toolName ?? autonomyCall({
    kind: item.kind, title: item.title ?? '', body: item.body ?? '', ...(item.trigger === undefined ? {} : { trigger: item.trigger }),
  })?.toolName
  if (toolName !== undefined) return toolRisk(toolName)
  return item.kind === 'requisition' || item.kind === 'approval' ? 'medium' : 'low'
}

/** Plain description of one decision: the sentence kind and target, the tool, and why it waits. */
export interface PlainApproval {
  /** The action in words. */
  readonly call: PlainCall
  /** Tool name, shown under Details. */
  readonly toolName: string
  /** Complete recorded arguments, shown under Details. */
  readonly arguments?: string
  /** Whether the autonomy plugin posted the item; its stored title and body are fixed technical text. */
  readonly autonomy?: true
  /** Whether the agent already ran the call. */
  readonly ran?: true
  /** Whether the turn carried untrusted input. */
  readonly untrusted?: true
  /** Session that raised the item, shown under Details. */
  readonly session?: string
}

/**
 * Name the sentence that describes a call.
 * @param plain - the description.
 * @returns the locale key suffix after `plain.`: the sentence kind, prefixed `ran.` for a call already made.
 */
export function plainKey(plain: PlainApproval): `${'ran.' | ''}${PlainCall['kind']}` {
  return plain.ran === true ? `ran.${plain.call.kind}` : plain.call.kind
}

/**
 * Describe the call a decision or report is about.
 * @param item - the recorded call or the autonomy text.
 * @returns the description, or `undefined` when the item names no tool.
 */
export function describeApproval(item: RiskSource): PlainApproval | undefined {
  const auto = item.toolCall === undefined ? autonomyCall({
    kind: item.kind, title: item.title ?? '', body: item.body ?? '', ...(item.trigger === undefined ? {} : { trigger: item.trigger }),
  }) : undefined
  const call = item.toolCall ?? auto
  if (call === undefined) return undefined
  return {
    call: plainCall(call),
    toolName: call.toolName,
    ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
    ...(auto === undefined ? {} : { autonomy: true as const }),
    ...(auto?.state === 'ran' ? { ran: true as const } : {}),
    ...(auto?.untrusted === true ? { untrusted: true as const } : {}),
    ...(auto?.session === undefined ? {} : { session: auto.session }),
  }
}

/** Plain-language description of a tool call: a verb phrase key and the one value it names. */
export interface PlainCall {
  /** Which sentence to use. */
  readonly kind: 'command' | 'read' | 'write' | 'fetch' | 'search' | 'generic'
  /** The command, path, address, or query; absent when the stored arguments name none. */
  readonly target?: string
}

/** Tool names that change what a path names; picks the sentence only and does not rate the tool. */
const CHANGES = /(?:write|edit|patch|create|update|delete|remove|move|rename|save)/iu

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
export function plainCall(call: { readonly toolName: string; readonly arguments?: string | undefined }): PlainCall {
  const fields = argumentFields(call.arguments)
  const risk = toolRisk(call.toolName)
  for (const [kind, keys] of TARGET_FIELDS) {
    for (const key of keys) {
      const value = fields[key]
      if (typeof value !== 'string' || value.trim() === '') continue
      const sentence = kind === 'write' ? (risk !== 'low' || CHANGES.test(call.toolName) ? 'write' : 'read') : kind
      return { kind: sentence, target: value.trim().slice(0, 200) }
    }
  }
  return { kind: 'generic' }
}

/** Read the string fields of an argument text, also when a posted draft cut the JSON short. */
function argumentFields(text: string | undefined): Readonly<Record<string, unknown>> {
  if (text === undefined) return {}
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch (_error: unknown) { return leadingStrings(text) }
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

/** Each complete `"name": "value"` pair of text that is not valid JSON, such as a truncated argument list. */
function leadingStrings(text: string): Readonly<Record<string, unknown>> {
  const fields: Record<string, unknown> = {}
  for (const match of text.matchAll(/"([A-Za-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/gu)) {
    const [, name = '', escaped = ''] = match
    let value = escaped
    try { value = JSON.parse(`"${escaped}"`) as string } catch (_error: unknown) { /* Keep the escaped text. */ }
    fields[name] = value
  }
  return fields
}
