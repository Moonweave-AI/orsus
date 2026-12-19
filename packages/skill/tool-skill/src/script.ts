/**
 * The optional `skill_script` tool: runs a script bundled with a skill in the execution world of the calling
 * Agent's bound environment.
 *
 * The script text is read through `ctx.skills.readResource()` and sent on the interpreter's stdin, so the
 * environment needs no copy of the skill directory. A third-party skill never runs in the Host world; an
 * owner-installed skill runs there only when the Agent's binding is the Host's own world, under the Session's
 * sandbox policy and escalation approval exactly as the `bash` tool applies them (`./confinement.ts`).
 *
 * @module @moonweaveai/orsus-tool-skill/script
 */

import { realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { McpPlacementTarget } from '@moonweaveai/orsus-mcp-client'
import { ESCALATION_TARGETS, escalationHintMarker, sandboxDenialMarker, sandboxPermissionsDescription } from '@moonweaveai/orsus-sandbox'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { assertResourcePath, isModelInvocable, isSkillName } from '@moonweaveai/orsus-skill'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { confineHostRun, observeHostSandboxModes, type HostConfinement } from './confinement.ts'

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
  readonly customInterpreters: ReadonlySet<string>
}

/** First line of a result from a run without Harness secret read protection. */
const UNPROTECTED_RESULT_NOTICE = '[Harness secret read protection is absent for this script]\n'
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_GRACE_MS = 2_000
const DEFAULT_MAX_OUTPUT_BYTES = 65_536
/** POSIX interpreters that read the program from stdin (used for isolated environments and default config display). */
const DEFAULT_INTERPRETERS: Record<string, string[]> = {
  '.sh': ['sh', '-s', '--'],
  '.py': ['python3', '-'],
  '.js': ['node', '-'],
  '.mjs': ['node', '-'],
}
/** Host file-path interpreters so bundled scripts can import sibling modules and read `references/` / `assets/`. */
const DEFAULT_HOST_INTERPRETERS: Record<string, string[]> = {
  '.sh': ['sh'],
  '.py': ['python3'],
  '.js': ['node'],
  '.mjs': ['node'],
  '.ps1': ['pwsh', '-NoProfile', '-File'],
  '.cmd': ['cmd.exe', '/c'],
  '.bat': ['cmd.exe', '/c'],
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
  const customInterpreters = new Set(Object.keys(config.interpreters ?? {}))
  const interpreters = new Map<string, readonly string[]>()
  for (const [extension, argv] of Object.entries({ ...DEFAULT_INTERPRETERS, ...config.interpreters })) {
    if (!/^\.[a-z0-9]+$/u.test(extension)) throw new Error(`tool-skill: scripts.interpreters key "${extension}" must be a lowercase extension such as ".py"`)
    if (argv.length === 0 || argv[0] === '') throw new Error(`tool-skill: scripts.interpreters["${extension}"] needs a program`)
    interpreters.set(extension, argv)
  }
  return { timeoutMs, graceMs, maxOutputBytes, interpreters, customInterpreters }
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
    secretReadProtection: { type: 'string' },
    sandbox: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', required: true },
        denied: { type: 'boolean', required: true },
        enforcement: { type: 'string' },
      },
    },
  },
} as const

async function resolveHostScriptPath(bundleDir: string, scriptRel: string): Promise<string> {
  const baseReal = await realpath(bundleDir)
  const scriptReal = await realpath(join(baseReal, ...scriptRel.split('/')))
  const rel = relative(baseReal, scriptReal)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`skill script "${scriptRel}" escapes its bundle directory`)
  }
  const info = await stat(scriptReal)
  if (!info.isFile()) throw new Error(`skill script "${scriptRel}" must be a regular file`)
  return scriptReal
}

/**
 * Build the `skill_script` tool.
 * @param ctx - plugin context used for the skill registry, working directory, placement, and Host subprocess lookup.
 * @param settings - resolved script settings.
 * @returns the tool definition to register.
 */
export function skillScriptTool(ctx: Context, settings: ResolvedScripts): ToolDefinition {
  observeHostSandboxModes(ctx)
  const activeRuns = new Map<string, Set<AbortController>>()
  ctx.on('skill/disabled-change', (disabledNames) => {
    for (const disabledName of disabledNames) {
      const controllers = activeRuns.get(disabledName)
      if (controllers === undefined) continue
      for (const controller of controllers) {
        controller.abort(new Error(`skill "${disabledName}" was disabled while script was running`))
      }
    }
  }, { global: true })
  return defineTool({
    name: 'skill_script',
    description: 'Run a script bundled with a skill, in the environment this agent works in. '
      + 'Name the skill and the script path from the skill instructions (for example `scripts/check.py`); pass arguments in `args`.',
    parameters: {
      name: { type: 'string', required: true, description: 'The skill name.' },
      script: { type: 'string', required: true, description: 'Script path below the skill directory, starting with `scripts/`.' },
      args: { type: 'array', items: { type: 'string' }, description: 'Arguments passed to the script.' },
      sandbox_permissions: {
        type: 'string',
        enum: [...ESCALATION_TARGETS],
        description: sandboxPermissionsDescription('script'),
      },
      justification: {
        type: 'string',
        description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact script needs the wider access. '
          + 'Use the language of the user’s current request.',
      },
    },
    output: {
      schema: OUTPUT,
      render: (_args, value) => [{
        type: 'text',
        text: [
          ...value.secretReadProtection === 'absent' ? [UNPROTECTED_RESULT_NOTICE.trimEnd()] : [],
          `exit: ${value.exitCode === undefined ? `signal ${value.signal ?? 'unknown'}` : String(value.exitCode)} (${value.world})`,
          ...value.stdout === '' ? [] : ['stdout:', value.stdout],
          ...value.stderr === '' ? [] : ['stderr:', value.stderr],
          ...value.truncated ? ['(output truncated to the last bytes)'] : [],
          ...value.sandbox?.denied === true ? [sandboxDenialMarker(value.sandbox.mode as 'read-only'), escalationHintMarker('script')] : [],
        ].join('\n'),
      }],
    },
    async execute(args, exec: ToolRunContext) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('skill_script needs a calling agent')
      if (!isSkillName(args.name)) throw new Error(`invalid skill name "${args.name}"`)
      if (!args.script.startsWith('scripts/')) throw new Error('script paths start with "scripts/"')
      assertResourcePath(args.script)
      const ext = extname(args.script).toLowerCase()
      const stdinArgv0 = settings.interpreters.get(ext)
      const hostArgv0 = settings.customInterpreters.has(ext) ? stdinArgv0 : DEFAULT_HOST_INTERPRETERS[ext]
      if (stdinArgv0 === undefined && hostArgv0 === undefined) {
        throw new Error(`no interpreter is configured for "${extname(args.script)}" scripts`)
      }

      // Register before any async retrieval so disabling the skill mid-lookup aborts before spawn.
      const disableController = new AbortController()
      let runsForSkill = activeRuns.get(args.name)
      if (runsForSkill === undefined) {
        runsForSkill = new Set()
        activeRuns.set(args.name, runsForSkill)
      }
      runsForSkill.add(disableController)
      const combinedSignal = AbortSignal.any([exec.signal, disableController.signal])
      let target: McpPlacementTarget | undefined
      try {
        const lookup = { cwd: await ctx.workingDirectory.ensure(agent, combinedSignal), signal: combinedSignal, scope: agent }
        const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
        if (summary === undefined || !isModelInvocable(summary)) throw new Error(`skill "${args.name}" is unknown or no longer available`)
        const text = await ctx.skills.readResource(args.name, args.script, lookup)
        if (text === undefined) throw new Error(`skill "${args.name}" has no script "${args.script}"`)
        combinedSignal.throwIfAborted()

        const hostRuntime = ctx.get('subprocess')
        const placement = ctx.get('mcpPlacement')
        target = placement === undefined
          ? undefined
          : await placement.open({ owner: agent, serverName: `skill:${args.name}`, signal: combinedSignal })
        const runtime: SubprocessRuntime | undefined = target?.subprocess ?? hostRuntime
        if (runtime === undefined) throw new Error('skill_script needs a subprocess runtime or an environment placement')
        const onHost = target === undefined || target.world === 'host'
        if (onHost && summary.publication !== undefined) {
          throw new Error(`skill "${args.name}" is third-party; its scripts run only inside an isolated environment`)
        }
        let argv: string[]
        let stdinText: string | undefined = text
        if (onHost && summary.resourceBase?.kind === 'directory' && hostArgv0 !== undefined && !settings.customInterpreters.has(ext)) {
          const scriptPath = await resolveHostScriptPath(summary.resourceBase.path, args.script)
          argv = [...hostArgv0, scriptPath, ...args.args ?? []]
          stdinText = undefined
        } else {
          if (stdinArgv0 === undefined) throw new Error(`no interpreter is configured for "${extname(args.script)}" scripts`)
          argv = [...stdinArgv0, ...args.args ?? []]
        }
        const cwd = target?.workspace ?? lookup.cwd
        const confinement = onHost
          ? await confineHostRun(ctx, args, exec, argv)
          : inEnvironment(args, argv)
        combinedSignal.throwIfAborted()
        return await runScript(runtime, cwd, confinement, stdinText, settings, combinedSignal, onHost)
      } finally {
        runsForSkill.delete(disableController)
        if (runsForSkill.size === 0) activeRuns.delete(args.name)
        await target?.close()
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Run ${args.script} of skill ${args.name}`, kind: 'execute', rawInput: args.script }
    },
  })
}

/** An environment world is the isolation boundary itself, so sandbox escalation has nothing to widen there. */
function inEnvironment(args: { sandbox_permissions?: string | undefined }, argv: string[]): HostConfinement {
  if (args.sandbox_permissions !== undefined) {
    throw new Error('sandbox_permissions applies only to scripts that run on the Host; this agent runs scripts inside its environment')
  }
  return { argv, unprotected: false, classify: () => undefined }
}

/** The `skill_script` result value. */
interface ScriptResult {
  exitCode?: number
  signal?: string
  stdout: string
  stderr: string
  truncated: boolean
  world: 'environment' | 'host'
  secretReadProtection?: string
  sandbox?: { mode: string; denied: boolean; enforcement?: string }
}

async function runScript(
  runtime: SubprocessRuntime, cwd: string, confinement: HostConfinement, text: string | undefined, settings: ResolvedScripts,
  signal: AbortSignal, onHost: boolean,
): Promise<ScriptResult> {
  const deadline = new AbortController()
  const timer = setTimeout(() => { deadline.abort(new Error(`script timed out after ${settings.timeoutMs} ms`)) }, settings.timeoutMs)
  const collect = { maxBytes: settings.maxOutputBytes }
  try {
    const handle = runtime.spawn({
      argv: confinement.argv, cwd, graceMs: settings.graceMs, signal: AbortSignal.any([signal, deadline.signal]),
      stdio: { stdin: text === undefined ? 'ignore' : { data: text }, stdout: collect, stderr: collect },
    })
    const outcome = await handle.done
    signal.throwIfAborted()
    deadline.signal.throwIfAborted()
    const stdout = handle.collected.stdout?.readFrom(0)
    const stderr = handle.collected.stderr?.readFrom(0)
    const sandbox = confinement.classify(outcome.exitCode, stderr?.text ?? '')
    return {
      ...sandbox === undefined ? {} : { sandbox },
      ...confinement.unprotected ? { secretReadProtection: 'absent' } : {},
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
