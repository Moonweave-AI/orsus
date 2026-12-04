/**
 * Deployment configuration of `@moonweaveai/dsh-experimental-taint`: the Schemastery loader schema and the
 * `resolve` step that validates it and fills every default.
 * @module @moonweaveai/dsh-experimental-taint/config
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
}

/** Deployment settings of the taint gate. */
export interface Config {
  /** Policy per sink class while the turn carries untrusted influence; an absent class takes the default of {@link resolveTaintSpec}. */
  sinks?: Partial<Record<SinkClass, SinkPolicy>>
  /** Rules that make named tools sinks. */
  sinkTools: SinkToolRule[]
  /** Sink class of an MCP tool that no provider attested read-only; `none` disables the rule. */
  mcpSink: SinkClass | 'none'
  /** Tool names or `*` patterns whose results are untrusted. */
  untrustedTools: string[]
  /** Tools whose result lists recalled facts with their trust. */
  memoryRecallTools: string[]
  /** Tools that read files; the result carries the file's label. */
  fileReadTools: string[]
  /** Tools that replace a whole file; the file takes the writer's label. */
  fileWriteTools: string[]
  /** Tools that change part of a file; the file keeps the lower of its old label and the writer's label. */
  fileEditTools: string[]
  /** Tools that read, replace, or edit a file depending on one argument. */
  fileCommandRules: FileCommandRule[]
  /** Argument names that hold a file path. */
  pathArguments: string[]
  /** Tools that run shell, terminal, or program text; their results are untrusted when the text touches untrusted files. */
  shellTools: ShellToolRule[]
  /** Command names or phrases that send data to an outside host when found in shell text; the call is an `external-write` sink. */
  shellEgressCommands: string[]
  /** Longest argument JSON, in characters, a human is shown in a taint approval; a longer call is refused. */
  maxApprovalArgumentChars: number
  /** Absolute directories whose files the agent did not write but whose content is `internal`. */
  trustedFileRoots: string[]
  /** Most `internal` file labels kept in memory; an evicted label reads as unlabeled. `untrusted` labels are never evicted. */
  maxTrackedFiles: number
  /** Whether a tainted Session switches the egress of its leased environments to `strict`. */
  signalEgress: boolean
}

/** Settings as written in cordis.yml. */
export type ConfigInput = Partial<Config>

const policy: z<SinkPolicy> = z.union([z.const('allow'), z.const('approve'), z.const('refuse')])
const sinkClass: z<SinkClass> = z.union([
  z.const('external-send'), z.const('external-write'), z.const('egress-widen'), z.const('credential-use'),
  z.const('capability-install'), z.const('environment-widen'), z.const('memory-write'), z.const('space-write-shared'),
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

const shellToolRule: z<ShellToolRule> = z.object({ tool: z.string().required(), argument: z.string().required() })

const DEFAULT_SINKS: Readonly<Record<SinkClass, SinkPolicy>> = {
  'external-send': 'approve',
  'external-write': 'approve',
  'egress-widen': 'refuse',
  'credential-use': 'approve',
  'capability-install': 'approve',
  'environment-widen': 'refuse',
  'memory-write': 'approve',
  'space-write-shared': 'approve',
}

const SHELL_ESCALATION = ['danger-full-access', 'workspace-write']
const SHARED_WRITE_TOOLS = [
  'workspace_act', 'canti_content_edit', 'canti_content_organize', 'canti_space_apply', 'canti_project_apply', 'canti_project_plan',
  'canti_task_apply', 'canti_task_transition', 'canti_team_apply', 'canti_artifact_submit', 'data_change_apply',
  'team_task_create', 'team_task_update', 'record_team_insight',
]

const DEFAULT_SINK_TOOLS: readonly SinkToolRule[] = [
  { tool: 'environment', sink: 'environment-widen', argument: 'action', values: ['request_change', 'restore'] },
  ...['bash', 'pwsh', 'terminal_send', 'run_code'].map((tool): SinkToolRule =>
    ({ tool, sink: 'environment-widen', argument: 'sandbox_permissions', values: SHELL_ESCALATION })),
  { tool: 'capability_request', sink: 'capability-install' },
  {
    tool: 'plugin_manager', sink: 'capability-install', argument: 'action',
    values: ['set_plugin', 'set_bundle', 'install_bundle', 'remove_bundle', 'set_version_exemption'],
  },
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
  { tool: 'run_code', argument: 'code' },
]

const DEFAULT_SHELL_EGRESS: readonly string[] = [
  'curl', 'wget', 'nc', 'ncat', 'telnet', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'git push', 'sendmail',
]

const DEFAULT_UNTRUSTED_TOOLS: readonly string[] = [
  'web_fetch', 'web_search', 'browser_*', 'computer_*', 'channel_*', 'stagehand_*', 'cua', 'cua_driver_native__*',
  'messages_*', 'feed_*', 'canti_feed_*', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  // Output of other sessions, jobs, terminals, and delegated work, which may carry what those read.
  'workflow', 'ralph', 'job_output', 'terminal_read', 'query_team_memory', 'session_search', 'session_event_search', 'session_event_read',
]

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
  }),
  sinkTools: z.array(sinkToolRule).default(DEFAULT_SINK_TOOLS.map(rule => ({ ...rule }))),
  mcpSink: z.union([sinkClass, z.const('none')]).default('external-send'),
  untrustedTools: z.array(z.string()).default([...DEFAULT_UNTRUSTED_TOOLS]),
  memoryRecallTools: z.array(z.string()).default(['memory_recall']),
  fileReadTools: z.array(z.string()).default(['read', 'read_image', 'grep', 'glob']),
  fileWriteTools: z.array(z.string()).default(['write']),
  fileEditTools: z.array(z.string()).default(['edit']),
  fileCommandRules: z.array(fileCommandRule).default(
    DEFAULT_FILE_COMMANDS.map(rule => ({ ...rule, read: [...rule.read], write: [...rule.write] })),
  ),
  pathArguments: z.array(z.string()).default(['file_path', 'path']),
  shellTools: z.array(shellToolRule).default(DEFAULT_SHELL_TOOLS.map(rule => ({ ...rule }))),
  shellEgressCommands: z.array(z.string()).default([...DEFAULT_SHELL_EGRESS]),
  maxApprovalArgumentChars: z.number().step(1).min(16).default(100_000),
  trustedFileRoots: z.array(z.string()).default([]),
  maxTrackedFiles: z.number().step(1).min(1).default(10_000),
  signalEgress: z.boolean().default(true),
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
  /** Shell, terminal, and program tools: tool name to the argument that holds the text. */
  readonly shellTools: ReadonlyMap<string, string>
  /** Patterns that find an outbound-data command in shell text. */
  readonly shellEgress: readonly RegExp[]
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

function commandPattern(command: string): RegExp {
  const words = command.trim().split(/\s+/u).map(word => word.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`))
  return new RegExp(`(?<![\\w-])${words.join(String.raw`\s+`)}(?![\\w-])`, 'u')
}

function rootOf(root: string): string {
  if (!isAbsolute(root)) throw new TaintConfigInvalid('trustedFileRoots', `'${root}' is not an absolute path.`)
  return resolvePath(root)
}

/**
 * Validate the settings and fill the per-class sink policies the loader leaves absent.
 * @param config - settings as loaded.
 * @returns the complete settings the gate runs on.
 * @throws TaintConfigInvalid when a name, pattern, rule, path, or limit is invalid; nothing is registered.
 */
export function resolveTaintSpec(config: Config): TaintSpec {
  const sinks: Record<SinkClass, SinkPolicy> = { ...DEFAULT_SINKS }
  for (const sink of SINK_CLASSES) sinks[sink] = config.sinks?.[sink] ?? sinks[sink]
  if (!Number.isInteger(config.maxApprovalArgumentChars) || config.maxApprovalArgumentChars < 16) {
    throw new TaintConfigInvalid('maxApprovalArgumentChars', 'must be an integer of at least 16.')
  }
  if (!Number.isInteger(config.maxTrackedFiles) || config.maxTrackedFiles < 1) {
    throw new TaintConfigInvalid('maxTrackedFiles', 'must be an integer of at least 1.')
  }
  const pathArguments = names('pathArguments', config.pathArguments, NAME_PATTERN, 'an argument name')
  if (pathArguments.length === 0) throw new TaintConfigInvalid('pathArguments', 'must name at least one argument.')
  const shellEgress = names('shellEgressCommands', config.shellEgressCommands, /^[A-Za-z0-9_.:-]+(?: [A-Za-z0-9_.:-]+)*$/u, 'a command name or phrase')
  const shellTools = new Map<string, string>()
  for (const [index, rule] of config.shellTools.entries()) {
    names(`shellTools[${String(index)}]`, [rule.tool, rule.argument], NAME_PATTERN, 'a tool or argument name')
    shellTools.set(rule.tool, rule.argument)
  }
  const fileCommands = new Map<string, FileCommandSpec>()
  for (const [index, rule] of config.fileCommandRules.entries()) {
    names(`fileCommandRules[${String(index)}]`, [rule.tool, rule.argument], NAME_PATTERN, 'a tool or argument name')
    fileCommands.set(rule.tool, { argument: rule.argument, read: new Set(rule.read), write: new Set(rule.write) })
  }
  return {
    sinks,
    sinkTools: config.sinkTools.map(ruleOf),
    mcpSink: config.mcpSink === 'none' ? undefined : config.mcpSink,
    untrustedTools: names('untrustedTools', config.untrustedTools, GLOB_PATTERN, 'a tool name or * pattern').map(globOf),
    memoryRecallTools: new Set(names('memoryRecallTools', config.memoryRecallTools, NAME_PATTERN, 'a tool name')),
    fileReadTools: new Set(names('fileReadTools', config.fileReadTools, NAME_PATTERN, 'a tool name')),
    fileWriteTools: new Set(names('fileWriteTools', config.fileWriteTools, NAME_PATTERN, 'a tool name')),
    fileEditTools: new Set(names('fileEditTools', config.fileEditTools, NAME_PATTERN, 'a tool name')),
    fileCommands,
    pathArguments,
    shellTools,
    shellEgress: shellEgress.map(commandPattern),
    maxApprovalArgumentChars: config.maxApprovalArgumentChars,
    trustedFileRoots: config.trustedFileRoots.map(rootOf),
    maxTrackedFiles: config.maxTrackedFiles,
    signalEgress: config.signalEgress,
  }
}
