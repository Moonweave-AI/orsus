/**
 * The optional `skill_script` tool: runs a script bundled with a skill in the execution world of the calling
 * Agent's bound environment.
 *
 * The script text is read through `ctx.skills.readResource()` and sent on the interpreter's stdin, so the
 * environment needs no copy of the skill directory. A third-party skill never runs in the Host world; an
 * owner-installed skill runs there only when the Agent's binding is the Host's own world.
 *
 * @module @moonweaveai/dsh-tool-skill/script
 */

import { extname } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { McpPlacementTarget } from '@moonweaveai/dsh-mcp-client'
import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import { assertResourcePath, isModelInvocable, isSkillName } from '@moonweaveai/dsh-skill'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'

/** Script execution settings as written in `cordis.yml`. */
export interface ScriptsConfig {
  /** Registers the `skill_script` tool. Off by default: the tool schema reaches every model request. */
  enabled?: boolean
  /** Milliseconds a script may run before it is terminated. */
  timeoutMs?: number
  /** Milliseconds the subprocess provider waits between termination steps. */
  graceMs?: number
  /** Bytes kept in memory for each of stdout and stderr; overflow keeps the tail. */
  maxOutputBytes?: number
  /**
   * Interpreter argv by lowercase script extension, merged over the POSIX defaults (`.sh`, `.py`, `.js`, `.mjs`).
   * The script text arrives on stdin and `args` follow the argv.
   */
  interpreters?: Record<string, string[]>
}

/** Validated settings after the explicit defaulting step. */
export interface ResolvedScripts {
  readonly timeoutMs: number
  readonly graceMs: number
  readonly maxOutputBytes: number
  readonly interpreters: ReadonlyMap<string, readonly string[]>
}

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_GRACE_MS = 2_000
const DEFAULT_MAX_OUTPUT_BYTES = 65_536
/** POSIX interpreters that read the program from stdin. Windows Hosts configure their own. */
const DEFAULT_INTERPRETERS: Record<string, string[]> = {
  '.sh': ['sh', '-s', '--'],
  '.py': ['python3', '-'],
  '.js': ['node', '-'],
  '.mjs': ['node', '-'],
}

/**
 * Validate script settings and apply defaults.
 * @param config - settings from `cordis.yml`.
 * @returns the resolved settings, or `undefined` when scripts are disabled.
 * @throws when a limit is not a positive integer, or an interpreter entry is empty or its key is not an extension.
 */
export function resolveScripts(config: ScriptsConfig | undefined): ResolvedScripts | undefined {
  if (config?.enabled !== true) return undefined
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const graceMs = config.graceMs ?? DEFAULT_GRACE_MS
  const maxOutputBytes = config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  for (const [field, value] of [['timeoutMs', timeoutMs], ['graceMs', graceMs], ['maxOutputBytes', maxOutputBytes]] as const) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`tool-skill: scripts.${field} must be a positive integer`)
  }
  const interpreters = new Map<string, readonly string[]>()
  for (const [extension, argv] of Object.entries({ ...DEFAULT_INTERPRETERS, ...config.interpreters })) {
    if (!/^\.[a-z0-9]+$/u.test(extension)) throw new Error(`tool-skill: scripts.interpreters key "${extension}" must be a lowercase extension such as ".py"`)
    if (argv.length === 0 || argv[0] === '') throw new Error(`tool-skill: scripts.interpreters["${extension}"] needs a program`)
    interpreters.set(extension, argv)
  }
  return { timeoutMs, graceMs, maxOutputBytes, interpreters }
}

const OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    exitCode: { type: 'number' },
    signal: { type: 'string' },
    stdout: { type: 'string', required: true },
    stderr: { type: 'string', required: true },
    truncated: { type: 'boolean', required: true },
    world: { type: 'string', required: true, enum: ['environment', 'host'] },
  },
} as const

/**
 * Build the `skill_script` tool.
 * @param ctx - plugin context used for the skill registry, working directory, placement, and Host subprocess lookup.
 * @param settings - resolved script settings.
 * @returns the tool definition to register.
 */
export function skillScriptTool(ctx: Context, settings: ResolvedScripts): ToolDefinition {
  return defineTool({
    name: 'skill_script',
    description: 'Run a script bundled with a skill, in the environment this agent works in. '
      + 'Name the skill and the script path from the skill instructions (for example `scripts/check.py`); pass arguments in `args`.',
    parameters: {
      name: { type: 'string', required: true, description: 'The skill name.' },
      script: { type: 'string', required: true, description: 'Script path below the skill directory, starting with `scripts/`.' },
      args: { type: 'array', items: { type: 'string' }, description: 'Arguments passed to the script.' },
    },
    output: {
      schema: OUTPUT,
      render: (_args, value) => [{
        type: 'text',
        text: [
          `exit: ${value.exitCode === undefined ? `signal ${value.signal ?? 'unknown'}` : String(value.exitCode)} (${value.world})`,
          ...value.stdout === '' ? [] : ['stdout:', value.stdout],
          ...value.stderr === '' ? [] : ['stderr:', value.stderr],
          ...value.truncated ? ['(output truncated to the last bytes)'] : [],
        ].join('\n'),
      }],
    },
    async execute(args, exec: ToolRunContext) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('skill_script needs a calling agent')
      if (!isSkillName(args.name)) throw new Error(`invalid skill name "${args.name}"`)
      if (!args.script.startsWith('scripts/')) throw new Error('script paths start with "scripts/"')
      assertResourcePath(args.script)
      const argv0 = settings.interpreters.get(extname(args.script).toLowerCase())
      if (argv0 === undefined) throw new Error(`no interpreter is configured for "${extname(args.script)}" scripts`)

      const lookup = { cwd: await ctx.workingDirectory.ensure(agent, exec.signal), signal: exec.signal, scope: agent }
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
      if (summary === undefined || !isModelInvocable(summary)) throw new Error(`skill "${args.name}" is unknown or no longer available`)
      const text = await ctx.skills.readResource(args.name, args.script, lookup)
      if (text === undefined) throw new Error(`skill "${args.name}" has no script "${args.script}"`)

      const hostRuntime = ctx.get('subprocess')
      const placement = ctx.get('mcpPlacement')
      let target: McpPlacementTarget | undefined
      try {
        target = placement === undefined
          ? undefined
          : await placement.open({ owner: agent, serverName: `skill:${args.name}`, signal: exec.signal })
        const runtime: SubprocessRuntime | undefined = target?.subprocess ?? hostRuntime
        if (runtime === undefined) throw new Error('skill_script needs a subprocess runtime or an environment placement')
        const onHost = target === undefined || target.subprocess === hostRuntime
        if (onHost && summary.publication !== undefined) {
          throw new Error(`skill "${args.name}" is third-party; its scripts run only inside an isolated environment`)
        }
        const argv = [...argv0, ...args.args ?? []]
        return await runScript(runtime, target?.workspace ?? lookup.cwd, argv, text, settings, exec.signal, onHost)
      } finally {
        await target?.close()
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Run ${args.script} of skill ${args.name}`, kind: 'execute', rawInput: args.script }
    },
  })
}

async function runScript(
  runtime: SubprocessRuntime, cwd: string, argv: string[], text: string, settings: ResolvedScripts,
  signal: AbortSignal, onHost: boolean,
): Promise<{ exitCode?: number; signal?: string; stdout: string; stderr: string; truncated: boolean; world: 'environment' | 'host' }> {
  const deadline = new AbortController()
  const timer = setTimeout(() => { deadline.abort(new Error(`script timed out after ${settings.timeoutMs} ms`)) }, settings.timeoutMs)
  const collect = { maxBytes: settings.maxOutputBytes }
  try {
    const handle = runtime.spawn({
      argv, cwd, graceMs: settings.graceMs, signal: AbortSignal.any([signal, deadline.signal]),
      stdio: { stdin: { data: text }, stdout: collect, stderr: collect },
    })
    const outcome = await handle.done
    signal.throwIfAborted()
    deadline.signal.throwIfAborted()
    const stdout = handle.collected.stdout?.readFrom(0)
    const stderr = handle.collected.stderr?.readFrom(0)
    return {
      ...outcome.exitCode === null ? {} : { exitCode: outcome.exitCode },
      ...outcome.signal === null ? {} : { signal: outcome.signal },
      stdout: stdout?.text ?? '',
      stderr: stderr?.text ?? '',
      truncated: stdout?.lossy === true || stderr?.lossy === true,
      world: onHost ? 'host' : 'environment',
    }
  } finally {
    clearTimeout(timer)
  }
}
