/**
 * Action-class classification of tool calls: declared classes, dynamic
 * classifiers, and the built-in file, shell, web, and task mappings.
 * @module @moonweaveai/orsus-experimental-autonomy/classifier
 */

import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { stage2ClassOf } from './action-classes.ts'
import { shellCommandOf } from './safety-floor.ts'
import type { ActionClass, ActionClassification, AutonomyActionClass, ClassifierCall, ToolClassifier } from './types.ts'

/** Tools that only observe. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  'read', 'read_image', 'grep', 'glob', 'web_search', 'web_fetch', 'look',
  'feed_search', 'feed_read', 'feed_list', 'feed_sources', 'canti_feed_search', 'canti_feed_read',
  // Puts a question to the Session's own user; nothing outside the Session changes.
  'ask_user_question',
])
/** Tools that write the file named by `file_path`. */
const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])
/** Shell tools whose `command` runs in `workdir` (default: the Session worktree). */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh'])
/** `str_replace_editor` commands that do not modify files. */
const EDITOR_READ_COMMANDS: ReadonlySet<string> = new Set(['view'])

/** Direct internet-access tool names that always contact external network services. */
const DIRECT_INTERNET_TOOLS: ReadonlySet<string> = new Set([
  'web_search', 'web_fetch',
  'feed_search', 'feed_read', 'canti_feed_search', 'canti_feed_read',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
])

/** Shell command patterns that contact the internet or remote hosts. */
const NETWORK_SHELL_PATTERNS: readonly RegExp[] = [
  /(?:^|[;&|\n]|\$\(|&&|\|\|)\s*(?:sudo\s+)?(?:curl|wget|http|https|httpie|ssh|scp|sftp|rsync|nc|ncat|netcat|telnet|ftp)\b/i,
  /\bgit\b[^;&|\n]*?\b(?:clone|fetch|pull|push|ls-remote)\b/i,
  new RegExp(
    '\\b(?:npm|pnpm|yarn|bun|pip|pip3|uv|poetry|cargo|brew|gem|go|apt|apt-get)\\b'
    + '[^;&|\\n]*?\\b(?:install|add|publish|upgrade|update|download|get)\\b',
    'i',
  ),
  /\bgh\b[^;&|\n]*?\b(?:pr|issue|release|repo|api|workflow|run|gist|auth)\b/i,
]

/** Destructive or high-impact shell command patterns that require approval in `ask` and `auto` modes. */
const RISKY_SHELL_PATTERNS: readonly RegExp[] = [
  new RegExp(
    '\\brm\\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*'
    + '|-[a-zA-Z]*[rR][a-zA-Z]*\\s+-[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*\\s+-[a-zA-Z]*[rR][a-zA-Z]*'
    + '|--recursive\\b[^;&|\\n]*--force\\b|--force\\b[^;&|\\n]*--recursive\\b)',
  ),
  /\bgit\b[^;&|\n]*?\bpush\b/i,
  /\bgit\b[^;&|\n]*?\breset\s+--hard\b/i,
  /\bgit\b[^;&|\n]*?\bclean\b[^;&|\n]*?-[a-z]*f/i,
  /\bgit\b[^;&|\n]*?\bcheckout\s+--\s+\./i,
  /\bgit\b[^;&|\n]*?\bbranch\s+-D\b/,
  /\bgh\s+(?:pr\s+merge|release\b|repo\s+delete|workflow\s+run)\b/i,
  /\b(?:npm|pnpm|yarn|cargo)\s+publish\b/i,
  /\btwine\s+upload\b/i,
  /\bkubectl\s+(?:apply|delete|rollout|patch|replace)\b/i,
  /\bterraform\s+(?:apply|destroy)\b/i,
  /\bdocker\s+(?:rm|rmi|push|system\s+prune|volume\s+(?:rm|prune))\b/i,
  /\bdocker\s+compose\s+down\b[^;&|\n]*?-v\b/i,
  /(?:^|[;&|\n]|\$\(|&&|\|\|)\s*sudo\b/i,
  /\bchmod\s+-R\s+777\b/,
  /\bchown\s+-R\b/,
  /\b(?:mkfs(?:\.[a-z0-9_-]+)?|diskutil\s+(?:apfs\s+)?(?:erasedisk|erasevolume|reformat))\b/i,
  /\bdd\b[^;&|\n]*\bof=\/dev\//i,
  /\b(?:shutdown|reboot|halt|poweroff)\b/i,
  /\bdeploy\b/i,
]

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'])

function isExternalUrl(value: string | undefined): boolean {
  if (value === undefined) return false
  const trimmed = value.trim()
  if (!/^https?:\/\//i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return !LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())
  } catch (_error: unknown) {
    // Unparseable http(s) URL string is treated conservatively as external.
    return true
  }
}

/**
 * Whether a tool call accesses the internet or an external network service (web search/fetch, live feeds,
 * scholar APIs, external browser navigation, network shell commands, or external MCP/connector tools).
 * @param toolName - registered tool name.
 * @param args - parsed tool arguments.
 * @param tool - optional resolved tool definition used to detect MCP server tools.
 * @returns true when the call uses external network access.
 */
export function isInternetToolCall(toolName: string, args: unknown, tool?: Readonly<ToolDefinition>): boolean {
  if (DIRECT_INTERNET_TOOLS.has(toolName)) return true
  if (toolName.startsWith('scholar_') || toolName.startsWith('mcp__') || toolName.startsWith('connector_')) return true
  if (tool?.mcpServer !== undefined) return true
  if (toolName === 'browser_navigate' || toolName.startsWith('browser_') || toolName.startsWith('stagehand_')) {
    const url = stringArg(args, 'url') ?? stringArg(args, 'targetUrl') ?? stringArg(args, 'href')
    if (url === undefined) return false
    if (/^https?:\/\//i.test(url.trim())) return isExternalUrl(url)
    return toolName === 'browser_navigate' && !url.startsWith('about:') && !url.startsWith('file:')
  }
  const command = shellCommandOf(toolName, args)
  if (command !== undefined) {
    return NETWORK_SHELL_PATTERNS.some(pattern => pattern.test(command))
  }
  return false
}

/**
 * Whether a shell command matches a destructive or high-impact operation (recursive force delete, git push/hard
 * reset/clean, PR merge, package publish, cluster/infra apply/destroy, docker prune/rm, or sudo).
 * @param command - shell command string.
 * @returns true when the command is detected as risky.
 */
export function isRiskyShellCommand(command: string | undefined): boolean {
  if (command === undefined || command.trim().length === 0) return false
  return RISKY_SHELL_PATTERNS.some(pattern => pattern.test(command))
}

/** Class given to every tool nothing declares, including MCP tools without a declared class. */
export const DEFAULT_ACTION_CLASS: ActionClass = 'external-send'

/**
 * Default merge and deploy command patterns, matched case-insensitively
 * anywhere in a shell command.
 */
export const DEFAULT_MERGE_DEPLOY_PATTERNS: readonly string[] = [
  String.raw`\bgit\b[^;&|\n]*?\b(?:push|merge)\b`,
  String.raw`\bgh\s+(?:pr\s+merge|release\b|workflow\s+run)`,
  String.raw`\b(?:npm|pnpm|yarn)\s+publish\b`,
  String.raw`\bdocker\s+push\b`,
  String.raw`\bkubectl\s+(?:apply|rollout|delete)\b`,
  String.raw`\bterraform\s+apply\b`,
  String.raw`\bdeploy\b`,
]

/**
 * Whether a path lies inside one of the roots; relative paths resolve against the first root.
 * @param roots - absolute permitted directories; empty permits nothing.
 * @param path - path from the model.
 * @returns true when the resolved path is a root or below one.
 */
export function isWithinRoots(roots: readonly string[], path: string): boolean {
  const first = roots[0]
  if (first === undefined) return false
  const target = resolve(first, path)
  return roots.some((root) => {
    const rel = relative(resolve(root), target)
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  })
}

/** Read one string member of a tool-argument record. */
function stringArg(input: unknown, key: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const value = (input as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

/** Build the scope violation for a path outside the permitted directories. */
function outside(what: string, path: string, roots: readonly string[]): ActionClassification {
  const where = roots.length === 0 ? 'no writable directory is granted' : `permitted: ${roots.join(', ')}`
  return { kind: 'scope-violation', actionClass: 'write-domain', reason: `${what} '${path}' is outside the resident's scope (${where}).` }
}

/** Classify a write to `path`, rejecting paths outside the roots. */
function classifyWrite(what: string, path: string | undefined, roots: readonly string[]): ActionClassification {
  // A write without a readable path cannot be shown to stay in scope.
  if (path === undefined) return outside(what, '(missing path)', roots)
  if (!isWithinRoots(roots, path)) return outside(what, path, roots)
  return { kind: 'class', actionClass: 'write-domain' }
}

/** Ordered classifiers and declarations behind `ctx.autonomy.classify`. */
export class ActionClassifier {
  private readonly declared = new Map<string, { readonly actionClass: AutonomyActionClass }>()
  private readonly classifiers: { readonly classify: ToolClassifier }[] = []
  private readonly mergeDeploy: readonly RegExp[]

  /** @param mergeDeployPatterns - validated pattern sources; each compiled once, case-insensitively. */
  constructor(mergeDeployPatterns: readonly string[]) {
    this.mergeDeploy = mergeDeployPatterns.map(source => new RegExp(source, 'i'))
  }

  /**
   * Declare a tool's class.
   * @param toolName - registered tool name.
   * @param actionClass - its class.
   * @returns a disposer that removes the declaration if it is still the current one.
   */
  declare(toolName: string, actionClass: AutonomyActionClass): () => void {
    const entry = { actionClass }
    this.declared.set(toolName, entry)
    return () => {
      if (this.declared.get(toolName) === entry) this.declared.delete(toolName)
    }
  }

  /**
   * Read an explicit tool class declaration, if one is registered for `toolName`.
   * @param toolName - registered tool name.
   * @returns declared action class, or undefined when none is declared.
   */
  declaredClassOf(toolName: string): AutonomyActionClass | undefined {
    return this.declared.get(toolName)?.actionClass
  }

  /**
   * Ask only the registered classifiers about a call.
   * @param call - the call to classify.
   * @returns the first class a registered classifier gives, or undefined when none classifies it or the first answer is a scope violation.
   */
  registeredClassOf(call: ClassifierCall): AutonomyActionClass | undefined {
    for (const { classify } of this.classifiers) {
      const found = classify(call)
      if (found !== undefined) return found.kind === 'class' ? found.actionClass : undefined
    }
    return undefined
  }

  /**
   * Add a dynamic classifier, asked before declarations and built-ins.
   * @param classifier - the classifier.
   * @returns a disposer that removes it.
   */
  register(classifier: ToolClassifier): () => void {
    const entry = { classify: classifier }
    this.classifiers.unshift(entry)
    return () => {
      const index = this.classifiers.indexOf(entry)
      if (index >= 0) this.classifiers.splice(index, 1)
    }
  }

  /**
   * Classify one call.
   * @param call - tool name, arguments, and permitted write directories.
   * @returns the class or a scope violation.
   */
  classify(call: ClassifierCall): ActionClassification {
    const builtIn = this.classifyBuiltIn(call)
    if (builtIn.kind === 'scope-violation') return builtIn
    for (const { classify } of this.classifiers) {
      const found = classify(call)
      if (found !== undefined) return found
    }
    const declared = this.declared.get(call.toolName)?.actionClass ?? stage2ClassOf(call.toolName, call.input)
    return declared === undefined ? builtIn : { kind: 'class', actionClass: declared }
  }

  /** Classify built-in tools and check the writable paths they name. */
  private classifyBuiltIn(call: ClassifierCall): ActionClassification {
    const name = call.toolName
    if (FILE_WRITE_TOOLS.has(name)) return classifyWrite('Write target', stringArg(call.input, 'file_path'), call.writeRoots)
    if (name === 'str_replace_editor') {
      const command = stringArg(call.input, 'command')
      if (command !== undefined && EDITOR_READ_COMMANDS.has(command)) return { kind: 'class', actionClass: 'read' }
      return classifyWrite('Write target', stringArg(call.input, 'path'), call.writeRoots)
    }
    if (SHELL_TOOLS.has(name)) return this.classifyShell(call)
    if (READ_TOOLS.has(name) || name.startsWith('scholar_')) return { kind: 'class', actionClass: 'read' }
    if (name === 'todo_write') return { kind: 'class', actionClass: 'task' }
    return { kind: 'class', actionClass: DEFAULT_ACTION_CLASS, fallback: true }
  }

  /** Merge/deploy patterns win; otherwise a shell command is a domain write inside the worktree. */
  private classifyShell(call: ClassifierCall): ActionClassification {
    const workdir = stringArg(call.input, 'workdir') ?? '.'
    if (!isWithinRoots(call.writeRoots, workdir)) return outside('Shell working directory', workdir, call.writeRoots)
    const command = stringArg(call.input, 'command') ?? ''
    if (this.mergeDeploy.some(pattern => pattern.test(command))) return { kind: 'class', actionClass: 'merge-deploy' }
    return { kind: 'class', actionClass: 'write-domain' }
  }
}
