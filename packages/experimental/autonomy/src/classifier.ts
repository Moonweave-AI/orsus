/**
 * Action-class classification of tool calls: declared classes, dynamic
 * classifiers, and the built-in file, shell, web, and task mappings.
 * @module @moonweaveai/dsh-experimental-autonomy/classifier
 */

import { isAbsolute, relative, resolve, sep } from 'node:path'
import { stage2ClassOf } from './action-classes.ts'
import type { ActionClass, ActionClassification, AutonomyActionClass, ClassifierCall, ToolClassifier } from './types.ts'

/** Tools that only observe. */
const READ_TOOLS: ReadonlySet<string> = new Set(['read', 'read_image', 'grep', 'glob', 'web_search', 'web_fetch', 'look'])
/** Tools that write the file named by `file_path`. */
const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])
/** Shell tools whose `command` runs in `workdir` (default: the Session worktree). */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh'])
/** `str_replace_editor` commands that do not modify files. */
const EDITOR_READ_COMMANDS: ReadonlySet<string> = new Set(['view'])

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
    if (READ_TOOLS.has(name)) return { kind: 'class', actionClass: 'read' }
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
