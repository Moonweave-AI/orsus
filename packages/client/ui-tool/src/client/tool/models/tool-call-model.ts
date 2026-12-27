/**
 * Pure row-model derivation for tool summary rows: variant classification,
 * one-line summary, expansion-time body input, and flattened result output
 * from the frozen call slice. Labels keep the call arguments; navigation,
 * output, and errors use the settled result. A supported terminal
 * call gets its expanded body from `terminalCardModel` instead.
 */
import type { ToolArgs, ToolCallBlock, ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import type { LocaleKeysOf } from '@moonweaveai/orsus-client-ui-slots'
import { TOOL_TITLE_KEYS, toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import { abbreviateHomePath, isAbsoluteWorkspacePath, relativizeToCwd } from '@moonweaveai/orsus-util-workspace-path'
import { recordedAbsolutePath } from './recorded-path.ts'

export type { ToolCallBlock } from '@moonweaveai/orsus-client-ui-chat/client'

/** Tool-call row variants selected by the generic atomic renderer. */
export type ToolRowVariant = 'search' | 'read' | 'bash' | 'write' | 'edit' | 'code' | 'others'

/** Row lifecycle state used by summary styling and accessible status text. */
export type ToolRowState = 'preparing' | 'running' | 'waiting' | 'ok' | 'error' | 'stopped'

/** Recorded call times used for a row's live timer and settled duration. */
export interface ToolTiming {
  /** Unix epoch ms when the call began. */
  readonly startTime: number
  /** Unix epoch ms when the result landed; null while the call is still running. */
  readonly endTime: number | null
}

/**
 * Read a call's start and end times.
 * @param block - preparing, started, or settled call.
 * @returns its timing, or null when the call start left the loaded window.
 */
export function toolTiming(block: ToolCallBlock): ToolTiming | null {
  if (!('kind' in block)) return { startTime: block.time, endTime: null }
  if (block.callTime === null || block.time < block.callTime) return null
  return { startTime: block.callTime, endTime: block.time }
}

/** Locale-neutral structured fact consumed only by the user-facing Tool row. */
export interface AutoReviewDenial {
  /** Raw persisted reviewer reason; display normalization happens at render time. */
  reason: string | null
}

type ToolTitleKey = Extract<LocaleKeysOf<'conversation'>, `tool.title.${string}` | 'ask.rowTitle' | 'todo.rowTitle'>

/** Names whose row keeps the variant's title; the shared table's own words serve surfaces without a row. */
const VARIANT_TITLED = new Set(['bash', 'read', 'web_fetch', 'web_search', 'grep', 'glob', 'write', 'edit', 'run_code'])

/** Locale key per generic row variant. */
export const VARIANT_TITLE_KEYS = {
  search: 'tool.title.search', read: 'tool.title.read', bash: 'tool.title.bash',
  write: 'tool.title.write', edit: 'tool.title.edit', code: 'tool.title.code',
  others: 'tool.title.generic',
} as const satisfies Record<ToolRowVariant, ToolTitleKey>

/**
 * Known tool name -> variant.
 *
 * `cordis_define` is deliberately absent: ui-cordis registers a keyed
 * `tool.call.toolview` entry for it, and a keyed hit REPLACES the generic row
 * (this table is only reached through GenericToolCard, the dispatch fallback in
 * ToolCallTree). An entry here would be unreachable, and a second title for the
 * same call would be a second answer to a question the card already owns.
 */
const TOOL_VARIANTS: Record<string, ToolRowVariant> = {
  bash: 'bash',
  // The PowerShell twin is a shell tool: the bash row family (icon, colors)
  // with its own title from TOOL_TITLE_KEYS, not the generic `others` row.
  pwsh: 'bash',
  read: 'read',
  // read_image is a single-file read: the same browse icon and the same openable
  // path summary (FILE_PATH_VARIANTS covers `read`), with its own title key below.
  // Left unclassified it falls to `others`, which titles the row generically and
  // derives no filePath — so the path the row advertises as openable never is.
  read_image: 'read',
  web_fetch: 'read',
  web_search: 'search',
  grep: 'search',
  glob: 'search',
  write: 'write',
  edit: 'edit',
  run_code: 'code',
  cordis_package_inspect: 'read',
  cordis_runtime_inspect: 'read',
  // The three run-control verbs take one package id and produce a receipt, so
  // the generic row is the decided intent, not an unclassified default: there is
  // no program to show (that is `cordis_define`'s card) and no file to open. The
  // id lands in the summary slot, and the titles below name the act.
  cordis_run: 'others',
  cordis_stop: 'others',
  cordis_undefine: 'others',
  workspace_list: 'read',
  workspace_get: 'read',
  workspace_act: 'write',
  workspace_activity: 'read',
  resident_charter_read: 'read',
  memory_search: 'search',
  memory_recall: 'search',
  memory_write: 'write',
  memory_store: 'write',
  memory_remember: 'write',
  memory_request_forget: 'write',
  memory_consolidate: 'write',
  bus_send: 'write',
  bus_list: 'read',
  bus_list_threads: 'read',
  bus_thread_read: 'read',
  agent_create: 'write',
  agent_configure: 'write',
  agent_retire: 'others',
  agent_restore: 'others',
  canti_feed_search: 'search',
  canti_feed_read: 'read',
  canti_space_query: 'search',
  canti_project_query: 'search',
  canti_task_query: 'search',
  canti_task_apply: 'write',
  canti_team_query: 'search',
  canti_content_find: 'search',
  canti_content_read: 'read',
  canti_content_edit: 'write',
  data_tree_query: 'search',
  data_object_read: 'read',
}

/**
 * Classify a tool name into its row variant.
 * @param toolName - wire tool name.
 * @returns matching variant, others when unknown.
 */
export function classifyTool(toolName: string): ToolRowVariant {
  return TOOL_VARIANTS[toolName] ?? 'others'
}

/**
 * Select a tool-owned or generic title without reading arguments.
 * @param toolName - wire tool name.
 * @returns the localized title key.
 */
export function toolTitleKey(toolName: string): ToolTitleKey {
  const own = VARIANT_TITLED.has(toolName) ? undefined : TOOL_TITLE_KEYS[toolName]
  return own ?? VARIANT_TITLE_KEYS[classifyTool(toolName)]
}

/** Everything ToolRow needs, derived once from the frozen slice. */
export interface ToolRowModel {
  variant: ToolRowVariant
  titleKey: ToolTitleKey
  /** Generic rows name the tool in words; available arguments append their summary. */
  summary: string
  /**
   * Operation-time absolute result path for file rows. Old results without
   * location metadata retain their argument fallback; running relative paths
   * stay unavailable until their result identifies the target.
   */
  filePath: string | undefined
  /** Original argument JSON retained for expansion-time body formatting. */
  bodyRaw: string | null
  /** Flattened result text ({@link resultText}); null while running or when the result carries no text. */
  output: string | null
  /** First line of the result text on an error row; null for every other state. */
  errorSummary: string | null
  /** Structured Auto-review denial identity; null for every ordinary result. */
  autoReviewDenial: AutoReviewDenial | null
  state: ToolRowState
}

/**
 * Read the Host's record that the sandbox blocked a file operation of the call.
 * Command output cannot set result metadata.
 * @param meta - persisted result metadata.
 * @returns whether the sandbox blocked the call.
 */
export function recordsSandboxDenial(meta: unknown): boolean {
  return meta !== null && typeof meta === 'object' && 'sandboxDenied' in meta && meta.sandboxDenied === true
}

function deriveAutoReviewDenial(block: ToolCallBlock): AutoReviewDenial | null {
  if (!('kind' in block) || !block.isError) return null
  const error = block.error
  if (error?.name !== 'AutoReviewDeniedError' || error.code !== 'AUTO_REVIEW_DENIED') return null
  // A durable record reaches this renderer without a type check on `reason`, so
  // a non-string value degrades to the no-reason copy exactly as a missing one.
  return { reason: typeof error.reason === 'string' ? error.reason : null }
}

function formatResultTextBlock(text: string): string {
  const trimmed = text.trim()
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}')) && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return text
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch (error) {
    // Non-JSON text starting and ending with braces/brackets stays verbatim.
    void error
    return text
  }
}

function flattenResult(node: ToolResultNode, formatText: boolean): string {
  const parts: string[] = []
  for (const block of node.content) {
    if (block.type === 'text') parts.push(formatText ? formatResultTextBlock(block.text) : block.text)
    else parts.push(JSON.stringify(block, null, 2))
  }
  if (parts.length === 0 && node.error !== undefined) {
    parts.push(`${node.error.name}: ${node.error.code}`)
  }
  return parts.join('\n')
}

/**
 * Flatten a settled result's content blocks to display text: text blocks
 * verbatim (pretty-printing valid JSON objects and arrays), other blocks as
 * pretty JSON. Empty content on a failed call falls back to the structured
 * error's `name: code` line.
 * @param node - the settled result node.
 * @returns the flattened result text (may be empty).
 */
export function resultText(node: ToolResultNode): string {
  return flattenResult(node, true)
}

function parseArgs(argsRaw: string): unknown {
  try {
    return JSON.parse(argsRaw)
  } catch {
    // Non-JSON args (mid-stream truncation or a rejected call kept verbatim): summary/body fall back to the raw string.
    return undefined
  }
}

function firstLine(text: string): string {
  const nl = text.indexOf('\n')
  return nl === -1 ? text : text.slice(0, nl)
}

function pickString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const v = args[key]
    if (typeof v === 'string' && v !== '') return v
  }
  return undefined
}

/** Summary key preference per variant (args-derived; result-derived summaries are a ledger item). */
const SUMMARY_KEYS: Record<ToolRowVariant, readonly string[]> = {
  bash: ['description', 'command'],
  read: ['path', 'file_path', 'url'],
  search: ['query', 'pattern', 'url'],
  write: ['path', 'file_path'],
  edit: ['path', 'file_path'],
  code: ['description'],
  others: [],
}


function deriveSummary(variant: ToolRowVariant, argsRaw: string): string {
  const parsed = parseArgs(argsRaw)
  if (typeof parsed !== 'object' || parsed === null) return firstLine(argsRaw)
  const args = parsed as Record<string, unknown>
  if (variant === 'search' && Array.isArray(args.queries)) {
    const queries = args.queries.filter((query: unknown): query is string => typeof query === 'string' && query !== '')
    if (queries.length > 0) return queries.map(firstLine).join(', ')
  }
  const picked = pickString(args, SUMMARY_KEYS[variant])
  if (picked !== undefined) return firstLine(picked)
  for (const v of Object.values(args)) {
    if (typeof v === 'string' && v !== '') return firstLine(v)
  }
  return firstLine(argsRaw)
}

/** Path keys only — never `url` (web_fetch lands on the read variant). */
const FILE_PATH_KEYS = ['path', 'file_path'] as const

/** File-tool variants whose summary may be an openable workspace path. */
const FILE_PATH_VARIANTS: ReadonlySet<ToolRowVariant> = new Set(['read', 'write', 'edit'])

/**
 * Summary material read the same way at every stage from the argument view: a
 * complete `file_path` for file tools, otherwise the `description` text so far.
 * Empty when the view carries neither, so the caller falls back to the raw text.
 */
function argumentSummary(
  variant: ToolRowVariant, args: ToolArgs, cwd?: string, home?: string,
): { summary: string; filePath: string | undefined } {
  if (FILE_PATH_VARIANTS.has(variant)) {
    const path = args.complete('file_path') ? args.text('file_path') : undefined
    // Decoding text can discover an invalid escape and make complete() false.
    const filePath = path !== undefined && path !== '' && args.complete('file_path') ? firstLine(path) : undefined
    return { summary: filePath === undefined ? '' : abbreviateHomePath(relativizeToCwd(filePath, cwd), home), filePath }
  }
  const description = args.text('description')
  return { summary: description === undefined ? '' : firstLine(description), filePath: undefined }
}

function deriveFilePath(variant: ToolRowVariant, argsRaw: string): string | undefined {
  if (!FILE_PATH_VARIANTS.has(variant)) return undefined
  const parsed = parseArgs(argsRaw)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const picked = pickString(parsed as Record<string, unknown>, FILE_PATH_KEYS)
  return picked === undefined ? undefined : firstLine(picked)
}

/**
 * Format one argument payload when its generic input body becomes visible.
 * @param variant - row presentation selected for the Tool name.
 * @param argsRaw - original argument JSON or incomplete raw text.
 * @returns display body, or null for empty input.
 */
export function formatToolBody(variant: ToolRowVariant, argsRaw: string): string | null {
  if (argsRaw === '') return null
  const parsed = parseArgs(argsRaw)
  if (parsed === undefined) return argsRaw
  // The code row's expanded body IS the program (monospace via the row's
  // variant styling), not the args JSON envelope around it.
  if (variant === 'code' && typeof parsed === 'object' && parsed !== null) {
    const code = (parsed as Record<string, unknown>).code
    if (typeof code === 'string' && code !== '') return code
  }
  return JSON.stringify(parsed, null, 2)
}

function readMetaSummary(meta: unknown): string | null {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return null
  const value = (meta as Record<string, unknown>).summary
  if (typeof value !== 'string') return null
  const line = firstLine(value).trim()
  return line === '' ? null : line
}

function isGenericSummary(base: string, fromCallId: boolean): boolean {
  if (fromCallId) return true
  const trimmed = base.trim()
  return trimmed === ''
    || (trimmed.startsWith('{') && trimmed.endsWith('}'))
    || (trimmed.startsWith('[') && trimmed.endsWith(']'))
}

/**
 * Derive the full row model from a frozen call slice.
 * @param toolName - wire tool name (dispatch-supplied; survives windowless results).
 * @param block - preparing call, dispatched call, or result from the snapshot.
 * @param cwd - session workspace root; workspace-rooted path summaries display relative to it.
 * @param home - host account home; a leftover POSIX home path displays as `~`.
 * @returns the row model.
 */
export function toolRowModel(toolName: string, block: ToolCallBlock, cwd?: string, home?: string): ToolRowModel {
  const variant = classifyTool(toolName)
  const titleKey = toolTitleKey(toolName)
  const done = 'kind' in block
  const argsRaw = done ? block.call?.argsRaw ?? '' : block.phase === 'start' ? block.argsRaw : null
  const primary = argumentSummary(variant, block.args, cwd, home)
  const argumentPath = primary.filePath ?? (argsRaw === null ? undefined : deriveFilePath(variant, argsRaw))
  const recordedPath = done ? recordedAbsolutePath(block.meta, 'path') : undefined
  const canUseArgumentPath = argumentPath !== undefined
    && (isAbsoluteWorkspacePath(argumentPath) || done && !block.isError && block.parentCallId === undefined)
  const filePath = argumentPath === undefined ? undefined
    : recordedPath ?? (canUseArgumentPath ? argumentPath : undefined)
  const state: ToolRowState = !done
    ? block.phase === 'preparing' ? 'preparing' : block.awaitingApproval ? 'waiting' : 'running'
    : block.heldForApproval ? 'waiting' : block.error?.code === 'interrupted' ? 'stopped'
      : block.isError || recordsSandboxDenial(block.meta) ? 'error' : 'ok'
  // The argument view serves every stage; the raw text is the fallback when it carries nothing useful.
  const fromCallId = primary.summary === '' && argsRaw === ''
  const rawBase = primary.summary !== '' || argsRaw === null ? primary.summary
    : fromCallId ? ''
      : abbreviateHomePath(relativizeToCwd(deriveSummary(variant, argsRaw), cwd), home)
  const settledSummary = done ? readMetaSummary(block.meta) : null
  const base = settledSummary !== null && isGenericSummary(rawBase, fromCallId) ? settledSummary : rawBase
  const summary = [titleKey === 'tool.title.generic' && toolName !== '' ? toolDisplayName(toolName) : '', base].filter(Boolean).join(' · ')
  // The empty string is "no text" for both derived result fields: a settled
  // call with blank content has nothing to expand, and a blank first line
  // would erase the collapsed error row's summary slot.
  const output = done ? (resultText(block) || null) : null
  const rawErrorText = done && state === 'error' ? (flattenResult(block, false) || null) : null
  const errorSummary = rawErrorText !== null ? firstLine(rawErrorText) : null
  const bodyRaw = argsRaw === '' ? null : argsRaw
  return {
    variant,
    titleKey,
    summary,
    filePath,
    bodyRaw,
    output,
    errorSummary,
    autoReviewDenial: deriveAutoReviewDenial(block),
    state,
  }
}
