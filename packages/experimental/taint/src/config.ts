/**
 * Deployment configuration of `@moonweaveai/orsus-experimental-taint`: the Schemastery loader schema and the
 * `resolve` step that validates it and fills every default.
 * @module @moonweaveai/orsus-experimental-taint/config
 */

import { isAbsolute, resolve as resolvePath } from 'node:path'
import z from '@moonweaveai/schemastery'
import { TaintConfigInvalid } from './errors.ts'
import type { SinkClass, SinkPolicy } from './types.ts'
import { SINK_CLASSES } from './vocabulary.ts'

/** One rule that makes a named tool a sink. */
export interface SinkToolRule {
  /** Exact registered tool name. */
  tool: string
  /** Sink class the call belongs to. */
  sink: SinkClass
  /** When set, the rule applies only when this argument equals one of `values`. */
  argument?: string
  /** Argument values that select the rule; required with `argument`. */
  values?: (string | boolean)[]
}

/** A tool whose `argument` selects one of several operations on a file path. */
export interface FileCommandRule {
  /** Exact registered tool name. */
  tool: string
  /** Argument that names the operation. */
  argument: string
  /** Operations that only read the file. */
  read: string[]
  /** Operations that replace the whole file; any other operation edits part of it. */
  write: string[]
}

/** A tool that runs text in a shell, terminal, or code runtime, so the files it touches cannot be tracked. */
export interface ShellToolRule {
  /** Exact registered tool name. */
  tool: string
  /** Argument that holds the command or program text. */
  argument: string
  /**
   * Whether the text is a program that computes paths and opens files by its own means; its result is then always
   * untrusted. Default false.
   */
  dynamic?: boolean
}

/** Deployment settings of the taint gate. Every field is optional; {@link resolveTaintSpec} owns the defaults. */
export interface Config {
  /**
   * Policy per sink class while the turn carries untrusted influence; an absent class takes its default, `approve`.
   * Full permission passes `approve` sinks, except for calls of a connected app.
   */
  sinks?: Partial<Record<SinkClass, SinkPolicy>>
  /**
   * Rules that make named tools sinks; the default makes shell, terminal, and code tools `external-write` and gates
   * installs, shared writes, and environment widening.
   */
  sinkTools?: SinkToolRule[] | undefined
  /** Sink class of an MCP tool that no provider attested read-only; `none` disables the rule. Default `external-send`. */
  mcpSink?: SinkClass | 'none'
  /** Tool names or `*` patterns whose results are untrusted. */
  untrustedTools?: string[] | undefined
  /**
   * Exact tool names that are routine under taint: they run without a decision unless a sink rule or path check
   * selects the call first. Wildcards are rejected. A tool is also routine when its provider attested it read-only
   * (and no sink rule selects it) or a registered classifier answers `routine`; any other tool is an `unclassified-tool` sink.
   */
  routineTools?: string[] | undefined
  /** Tools whose result lists recalled facts with their trust. Default `memory_recall`. */
  memoryRecallTools?: string[] | undefined
  /** Tools that read files; the result carries the file's label. */
  fileReadTools?: string[] | undefined
  /** Tools that replace a whole file; the file takes the writer's label. */
  fileWriteTools?: string[] | undefined
  /** Tools that change part of a file; the file keeps the lower of its old label and the writer's label. */
  fileEditTools?: string[] | undefined
  /** Tools that read, replace, or edit a file depending on one argument. */
  fileCommandRules?: FileCommandRule[] | undefined
  /** Argument names that hold a file path. Default `file_path` and `path`. */
  pathArguments?: string[] | undefined
  /**
   * Tools that run shell, terminal, or program text; their results are untrusted when the text may read untrusted
   * files, and a tainted call may write any file under the working directory.
   */
  shellTools?: ShellToolRule[] | undefined
  /** Longest argument JSON, in characters, a human is shown in a taint approval; a longer call is refused. Default 100000. */
  maxApprovalArgumentChars?: number
  /**
   * Absolute Host directories whose files the agent did not write but whose content is `internal`; they never apply
   * inside an environment.
   */
  trustedFileRoots?: string[] | undefined
  /**
   * Most `internal` file labels kept in memory; an evicted label reads as unlabeled. `untrusted` labels are never
   * evicted. Default 10000.
   */
  maxTrackedFiles?: number
  /** Whether a tainted Session switches the egress of its leased environments to `strict`. Default true. */
  signalEgress?: boolean
}

/** Settings as written in cordis.yml. */
export type ConfigInput = Config

const policy: z<SinkPolicy> = z.union([z.const('allow'), z.const('approve'), z.const('refuse')])
const sinkClass: z<SinkClass> = z.union([
  z.const('external-send'), z.const('external-write'), z.const('egress-widen'), z.const('credential-use'),
  z.const('capability-install'), z.const('environment-widen'), z.const('memory-write'), z.const('space-write-shared'),
  z.const('unclassified-tool'),
])

const sinkToolRule: z<SinkToolRule> = z.object({
  tool: z.string().required(),
  sink: sinkClass.required(),
  argument: z.string(),
  values: z.array(z.union([z.string(), z.boolean()])),
})

const fileCommandRule: z<FileCommandRule> = z.object({
  tool: z.string().required(),
  argument: z.string().required(),
  read: z.array(z.string()).default([]),
  write: z.array(z.string()).default([]),
})

const shellToolRule: z<ShellToolRule> = z.object({ tool: z.string().required(), argument: z.string().required(), dynamic: z.boolean() })

const DEFAULT_SINKS: Readonly<Record<SinkClass, SinkPolicy>> = {
  'external-send': 'approve',
  'external-write': 'approve',
  'egress-widen': 'approve',
  'credential-use': 'approve',
  'capability-install': 'approve',
  'environment-widen': 'approve',
  'memory-write': 'approve',
  'space-write-shared': 'approve',
  'unclassified-tool': 'approve',
}

const SHELL_ESCALATION = ['danger-full-access', 'workspace-write']
const SHELL_TOOL_NAMES = ['bash', 'pwsh', 'terminal_send', 'run_code']
const SANDBOX_ESCALATION_TOOLS = [...SHELL_TOOL_NAMES, 'write', 'edit']
// Tools whose arguments can carry data to a remote host or external MCP server.
const OUTBOUND_SEND_TOOLS = [
  'web_fetch', 'web_search',
  'feed_read', 'feed_search', 'canti_feed_read', 'canti_feed_search',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
]
const SHARED_WRITE_TOOLS = [
  'workspace_act', 'canti_content_edit', 'canti_content_organize', 'canti_space_apply', 'canti_project_apply', 'canti_project_plan',
  'canti_task_apply', 'canti_task_transition', 'canti_team_apply', 'canti_artifact_submit', 'data_change_apply',
  'team_task_create', 'team_task_update', 'record_team_insight',
]

const DEFAULT_SINK_TOOLS: readonly SinkToolRule[] = [
  { tool: 'environment', sink: 'environment-widen', argument: 'action', values: ['request_change', 'restore'] },
  ...SANDBOX_ESCALATION_TOOLS.map((tool): SinkToolRule =>
    ({ tool, sink: 'environment-widen', argument: 'sandbox_permissions', values: SHELL_ESCALATION })),
  // Any tool whose arguments can reach a remote host or server is an external send under taint, even when attested read-only.
  ...OUTBOUND_SEND_TOOLS.map((tool): SinkToolRule => ({ tool, sink: 'external-send' })),
  // Shell text under taint may send data out, and no list of commands covers every program the text can start.
  ...SHELL_TOOL_NAMES.map((tool): SinkToolRule => ({ tool, sink: 'external-write' })),
  { tool: 'capability_request', sink: 'capability-install' },
  {
    tool: 'plugin_manager', sink: 'capability-install', argument: 'action',
    values: ['set_plugin', 'set_bundle', 'install_bundle', 'remove_bundle', 'set_version_exemption'],
  },
  // `review_update` sends the package target to a remote registry from the Host under danger-full-access.
  { tool: 'plugin_manager', sink: 'external-send', argument: 'action', values: ['review_update'] },
  ...SHARED_WRITE_TOOLS.map((tool): SinkToolRule => ({ tool, sink: 'space-write-shared' })),
  // A fact stored from a tainted turn is labeled `untrusted` by the memory tool; only a request to raise it needs a decision.
  { tool: 'memory_remember', sink: 'memory-write', argument: 'requestVerified', values: [true] },
]

const DEFAULT_FILE_COMMANDS: readonly FileCommandRule[] = [
  { tool: 'str_replace_editor', argument: 'command', read: ['view'], write: ['create'] },
]

const DEFAULT_SHELL_TOOLS: readonly ShellToolRule[] = [
  { tool: 'bash', argument: 'command' },
  { tool: 'pwsh', argument: 'command' },
  { tool: 'terminal_send', argument: 'text' },
  { tool: 'run_code', argument: 'code', dynamic: true },
]

const DEFAULT_UNTRUSTED_TOOLS: readonly string[] = [
  'web_fetch', 'web_search', 'browser_*', 'computer_*', 'channel_*', 'stagehand_*', 'cua', 'cua_driver_native__*',
  'messages_*', 'feed_list', 'feed_read', 'feed_search', 'feed_*', 'canti_feed_read', 'canti_feed_search', 'canti_feed_*',
  'plugin_market', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  // Output of other sessions, jobs, terminals, delegated work, and Space/data/project readers, which may carry untrusted text.
  'workflow', 'ralph', 'job_output', 'terminal_read', 'query_team_memory', 'session_search', 'session_event_*', 'session_trace',
  'space_list', 'space_read', 'space_collaborators',
  'canti_space_query', 'canti_team_query', 'canti_project_query', 'canti_task_query', 'canti_*_query',
  'canti_agent_observe', 'canti_content_read', 'canti_content_find',
  'data_tree_query', 'data_history_query', 'data_*_query', 'data_object_read', 'data_reference_resolve', 'data_change_observe',
  'project_execution_next', 'project_graph_overview', 'project_graph_expand', 'project_graph_path', 'project_graph_inspect',
  'project_graph_changes', 'project_graph_*',
  'workspace_get', 'workspace_list', 'workspace_activity', 'team_task_get', 'team_task_list',
  // Library items, mail, and calendar events written by others, and compacted history that replays original tool results.
  'zotero_read', 'connector_read', 'connector_search', 'history_recall',
]

/**
 * Exact tool names whose calls need no decision under taint, beyond local read-only tools providers attest: they
 * cannot send data to a remote host, write outside the Session's workspace, widen sandbox or egress, use credentials,
 * or install capabilities. Sink rules and workspace/skill path checks run first.
 */
const DEFAULT_ROUTINE_TOOLS: readonly string[] = [
  // File tools: writes/edits stay inside the Session workspace and outside skill definitions; labels track written files.
  'read', 'read_image', 'glob', 'grep', 'lsp', 'write', 'edit', 'str_replace_editor', 'working_directory',
  // Session-local state and human interaction.
  'todo_write', 'create_goal', 'get_goal', 'update_goal', 'ask_user_question', 'exit_plan_mode', 'present', 'skill',
  'load_workspace_dependencies',
  // Local read-only queries and observers (no remote host arguments).
  'list_agents', 'list_subagent_models', 'job_list', 'job_output', 'schedule_list', 'terminal_list', 'terminal_read',
  'cordis_inspect_list', 'cordis_inspect_query', 'resident_charter_read', 'memory_recall', 'query_team_memory',
  'session_search', 'session_event_read', 'session_event_search', 'session_event_trace', 'session_trace',
  'history_recall', 'bus_list_threads', 'bus_thread_read', 'space_list', 'space_read', 'space_collaborators',
  'workspace_get', 'workspace_list', 'workspace_activity',
  'canti_space_query', 'canti_team_query', 'canti_project_query', 'canti_task_query', 'canti_agent_observe',
  'canti_content_read', 'canti_content_find', 'feed_list', 'feed_sources',
  'data_tree_query', 'data_history_query', 'data_object_read', 'data_reference_resolve', 'data_change_observe',
  'project_execution_next', 'project_graph_overview', 'project_graph_expand', 'project_graph_path',
  'project_graph_inspect', 'project_graph_changes', 'team_task_get', 'team_task_list', 'wait_agent',
  // Control of the Session's own jobs, terminals, and children.
  'job_kill', 'interrupt_agent', 'terminal_close', 'terminal_signal',
  // Standard harness peer messaging and schedule tools (explicit sink rules still take precedence).
  'send_message', 'schedule_create', 'schedule_update', 'schedule_delete',
  'bus_send', 'bus_reply', 'dispatch_swarm_wave', 'handoff_teammate',
  // Tools with sink rules for sensitive actions; the remaining actions are local reads or labeled writes.
  'environment', 'plugin_manager', 'memory_remember', 'memory_request_forget',
]

/** A list that stays undefined when the file omits it; a bare array schema would load as an empty list and hide the default. */
function optionalList<T>(list: z<T[]>): z<T[] | undefined> {
  return z.union([z.const(undefined), list])
}

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  sinks: z.object({
    'external-send': policy,
    'external-write': policy,
    'egress-widen': policy,
    'credential-use': policy,
    'capability-install': policy,
    'environment-widen': policy,
    'memory-write': policy,
    'space-write-shared': policy,
    'unclassified-tool': policy,
  }),
  sinkTools: optionalList(z.array(sinkToolRule)),
  mcpSink: z.union([sinkClass, z.const('none')]),
  untrustedTools: optionalList(z.array(z.string())),
  routineTools: optionalList(z.array(z.string())),
  memoryRecallTools: optionalList(z.array(z.string())),
  fileReadTools: optionalList(z.array(z.string())),
  fileWriteTools: optionalList(z.array(z.string())),
  fileEditTools: optionalList(z.array(z.string())),
  fileCommandRules: optionalList(z.array(fileCommandRule)),
  pathArguments: optionalList(z.array(z.string())),
  shellTools: optionalList(z.array(shellToolRule)),
  maxApprovalArgumentChars: z.number().step(1).min(16),
  trustedFileRoots: optionalList(z.array(z.string())),
  maxTrackedFiles: z.number().step(1).min(1),
  signalEgress: z.boolean(),
})

/** A sink rule after validation. */
export interface SinkToolSpec {
  readonly tool: string
  readonly sink: SinkClass
  readonly argument: string | undefined
  readonly values: readonly (string | boolean)[]
}

/** A file tool whose operation depends on one argument. */
export interface FileCommandSpec {
  readonly argument: string
  readonly read: ReadonlySet<string>
  readonly write: ReadonlySet<string>
}

/** A shell, terminal, or program tool after validation. */
export interface ShellToolSpec {
  /** Argument that holds the text. */
  readonly argument: string
  /** Whether the text is a program that computes paths and opens files itself. */
  readonly dynamic: boolean
}

/** Fully resolved settings; no field is optional. */
export interface TaintSpec {
  /** Policy per sink class. */
  readonly sinks: Readonly<Record<SinkClass, SinkPolicy>>
  /** Rules that make named tools sinks. */
  readonly sinkTools: readonly SinkToolSpec[]
  /** Sink class of an unattested MCP tool, or undefined when disabled. */
  readonly mcpSink: SinkClass | undefined
  /** Patterns of tools whose results are untrusted. */
  readonly untrustedTools: readonly RegExp[]
  /** Exact tool names that need no decision under taint. */
  readonly routineTools: ReadonlySet<string>
  /** Tools whose result lists recalled facts. */
  readonly memoryRecallTools: ReadonlySet<string>
  /** Tools that read files. */
  readonly fileReadTools: ReadonlySet<string>
  /** Tools that replace a whole file. */
  readonly fileWriteTools: ReadonlySet<string>
  /** Tools that change part of a file. */
  readonly fileEditTools: ReadonlySet<string>
  /** File tools whose operation depends on an argument, by tool name. */
  readonly fileCommands: ReadonlyMap<string, FileCommandSpec>
  /** Argument names that hold a file path. */
  readonly pathArguments: readonly string[]
  /** Shell, terminal, and program tools by name. */
  readonly shellTools: ReadonlyMap<string, ShellToolSpec>
  /** Longest argument JSON shown in an approval. */
  readonly maxApprovalArgumentChars: number
  /** Normalized absolute directories with `internal` content. */
  readonly trustedFileRoots: readonly string[]
  /** Most file labels kept. */
  readonly maxTrackedFiles: number
  /** Whether a tainted Session switches egress to `strict`. */
  readonly signalEgress: boolean
}

const NAME_PATTERN = /^[A-Za-z0-9_.:-]+$/u
const GLOB_PATTERN = /^[A-Za-z0-9_.:*-]+$/u

function names(field: string, values: readonly string[], pattern: RegExp, what: string): readonly string[] {
  for (const value of values) {
    if (!pattern.test(value)) throw new TaintConfigInvalid(field, `'${value}' is not ${what}.`)
  }
  return values
}

function globOf(pattern: string): RegExp {
  const escaped = pattern.replaceAll('.', String.raw`\.`).replaceAll('*', '.*')
  return new RegExp(`^${escaped}$`, 'u')
}

function ruleOf(rule: SinkToolRule, index: number): SinkToolSpec {
  const field = `sinkTools[${String(index)}]`
  names(`${field}.tool`, [rule.tool], NAME_PATTERN, 'a tool name')
  const values = rule.values ?? []
  if ((rule.argument === undefined) !== (values.length === 0)) {
    throw new TaintConfigInvalid(field, "'argument' and a non-empty 'values' list are given together or not at all.")
  }
  return { tool: rule.tool, sink: rule.sink, argument: rule.argument, values }
}

function rootOf(root: string): string {
  if (!isAbsolute(root)) throw new TaintConfigInvalid('trustedFileRoots', `'${root}' is not an absolute path.`)
  return resolvePath(root)
}

/**
 * Validate the settings and fill every default: the policy of each sink class, the rule, tool, and path lists, and the limits.
 * @param config - settings as loaded; every field may be absent.
 * @returns the complete settings the gate runs on.
 * @throws TaintConfigInvalid when a name, pattern, rule, path, or limit is invalid; nothing is registered.
 */
export function resolveTaintSpec(config: ConfigInput): TaintSpec {
  const sinks: Record<SinkClass, SinkPolicy> = { ...DEFAULT_SINKS }
  for (const sink of SINK_CLASSES) sinks[sink] = config.sinks?.[sink] ?? sinks[sink]
  const maxApprovalArgumentChars = config.maxApprovalArgumentChars ?? 100_000
  if (!Number.isInteger(maxApprovalArgumentChars) || maxApprovalArgumentChars < 16) {
    throw new TaintConfigInvalid('maxApprovalArgumentChars', 'must be an integer of at least 16.')
  }
  const maxTrackedFiles = config.maxTrackedFiles ?? 10_000
  if (!Number.isInteger(maxTrackedFiles) || maxTrackedFiles < 1) {
    throw new TaintConfigInvalid('maxTrackedFiles', 'must be an integer of at least 1.')
  }
  const pathArguments = names('pathArguments', config.pathArguments ?? ['file_path', 'path'], NAME_PATTERN, 'an argument name')
  if (pathArguments.length === 0) throw new TaintConfigInvalid('pathArguments', 'must name at least one argument.')
  const shellTools = new Map<string, ShellToolSpec>()
  for (const [index, rule] of (config.shellTools ?? DEFAULT_SHELL_TOOLS).entries()) {
    names(`shellTools[${String(index)}]`, [rule.tool, rule.argument], NAME_PATTERN, 'a tool or argument name')
    shellTools.set(rule.tool, { argument: rule.argument, dynamic: rule.dynamic ?? false })
  }
  const fileCommands = new Map<string, FileCommandSpec>()
  for (const [index, rule] of (config.fileCommandRules ?? DEFAULT_FILE_COMMANDS).entries()) {
    names(`fileCommandRules[${String(index)}]`, [rule.tool, rule.argument], NAME_PATTERN, 'a tool or argument name')
    fileCommands.set(rule.tool, { argument: rule.argument, read: new Set(rule.read), write: new Set(rule.write) })
  }
  const mcpSink = config.mcpSink ?? 'external-send'
  return {
    sinks,
    sinkTools: (config.sinkTools ?? DEFAULT_SINK_TOOLS).map(ruleOf),
    mcpSink: mcpSink === 'none' ? undefined : mcpSink,
    untrustedTools: names('untrustedTools', config.untrustedTools ?? DEFAULT_UNTRUSTED_TOOLS, GLOB_PATTERN, 'a tool name or * pattern').map(globOf),
    routineTools: new Set(names('routineTools', config.routineTools ?? DEFAULT_ROUTINE_TOOLS, NAME_PATTERN, 'a tool name')),
    memoryRecallTools: new Set(names('memoryRecallTools', config.memoryRecallTools ?? ['memory_recall'], NAME_PATTERN, 'a tool name')),
    fileReadTools: new Set(names('fileReadTools', config.fileReadTools ?? ['read', 'read_image', 'grep', 'glob'], NAME_PATTERN, 'a tool name')),
    fileWriteTools: new Set(names('fileWriteTools', config.fileWriteTools ?? ['write'], NAME_PATTERN, 'a tool name')),
    fileEditTools: new Set(names('fileEditTools', config.fileEditTools ?? ['edit'], NAME_PATTERN, 'a tool name')),
    fileCommands,
    pathArguments,
    shellTools,
    maxApprovalArgumentChars,
    trustedFileRoots: (config.trustedFileRoots ?? []).map(rootOf),
    maxTrackedFiles,
    signalEgress: config.signalEgress ?? true,
  }
}
