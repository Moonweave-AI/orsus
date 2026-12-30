/**
 * Model-facing PowerShell Consumer of the `ctx.shell` capability seam. Intended for
 * Windows compositions where a PowerShell executor (e.g.
 * `@moonweaveai/orsus-pwsh-local`) backs `ctx.shell`; the tool contract is
 * PowerShell-dialect: native `C:\...` paths and `$env:NAME` variables.
 *
 * Behavior mirrors `orsus-tool-bash` call-for-call: foreground and
 * `run_in_background` execution (with a job registry composed, every call
 * registers its process with `ctx.jobs` as it starts, and a foreground call
 * waits on its job until the timeout passes), the managed `ORSUS_*` environment through the
 * shared `shell-env` registry, the per-call sandbox policy resolution (the
 * calling session's mode and cwd travel to the confining executor), the
 * sandbox-denial rendering with the same-turn escalation surface
 * (`sandbox_permissions` + `justification` resolved through
 * `ctx.approval`), and the bash marker/truncation rendering story. UI
 * presentation mirrors the bash tool's too: a completed foreground call is
 * a terminal card with the parsed exit-status pill, using the shared
 * exit-status parse from `@moonweaveai/orsus-shell`.
 *
 * @module @moonweaveai/orsus-tool-pwsh
 */

import { isAbsolute, posix, resolve as resolvePath } from 'node:path'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type {} from '@moonweaveai/orsus-working-directory'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { defineTool, TOOL_ABORTED } from '@moonweaveai/orsus-tools'
import type { GenericCallView, TerminalCallView, ToolDefinition, ToolExecution, ToolResult, ToolResultView } from '@moonweaveai/orsus-tools'
import { HarnessError } from '@moonweaveai/orsus-llm'
import { followJobRegistry } from '@moonweaveai/orsus-jobs'
import type { JobId, JobRegistry, JobView } from '@moonweaveai/orsus-jobs'
import type {} from '@moonweaveai/orsus-shell-env'
import type {} from '@moonweaveai/orsus-user-approval'
import type { SandboxExecutionPolicy, SandboxMode } from '@moonweaveai/orsus-sandbox'
import { ESCALATION_TARGETS, SandboxReadDenyUnenforceableError, approveEscalation, sandboxPermissionsDescription, validateEscalationArgs } from '@moonweaveai/orsus-sandbox'
import type { SandboxPolicyService } from '@moonweaveai/orsus-sandbox-policy'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellRunResult } from '@moonweaveai/orsus-shell'
import { parseExitStatus, shellPresentationMeta } from '@moonweaveai/orsus-shell'
import { processJob, processOutcome, processSources, ringDelta } from './background.ts'
import { renderPwshJobRead, renderPwshPromoted, renderPwshResult } from './render.ts'
import type { RenderablePwshResult } from './render.ts'

declare module '@moonweaveai/orsus-jobs' {
  interface JobKindMap {
    pwsh: 'pwsh'
  }
}

export const name = 'tool-pwsh'
export const inject = ['tools', 'shell', 'systemPrompt', 'shellEnv', 'workingDirectory']

/* jscpd:ignore-start -- the pwsh Config mirrors tool-bash's by design, like render/background. */
/** Configuration for the pwsh tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}

/** Runtime configuration schema for the pwsh tool plugin. */
export const Config: z<Config> = z.object({
  enableRunInBackground: z.boolean().default(true),
  promoteOnTimeout: z.boolean().default(true),
})
/* jscpd:ignore-end */

/** Parsed tool args; execute validates value constraints absent from ParameterSchemaSpec. */
interface PwshToolArgs {
  command: string
  description: string
  timeoutMs?: number
  workdir?: string
  run_in_background?: boolean
  sandbox_permissions?: string
  justification?: string
}

/** The canonical foreground result of one pwsh call (the `output.schema` value shape). */
interface PwshForegroundResult {
  cwd: string
  kind: 'foreground'
  exitCode: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  aborted: boolean
  /** The reason the command was stopped from outside this call, such as a human kill of its job. */
  stopped?: string
  timeoutMs: number
  stdout: { text: string; truncated: boolean; spillPath?: string }
  stderr: { text: string; truncated: boolean; spillPath?: string }
  sandbox?: { mode: string; denied: boolean; enforcement?: string; runnerFailed?: boolean }
}

/* jscpd:ignore-start -- minimal mirror of orsus-tool-bash's validation and execute plumbing (Agent Note). */
function validatePwshArgs(args: PwshToolArgs, effectiveMode: SandboxMode | undefined): void {
  if (args.command.trim().length === 0) {
    throw new Error('invalid command: expected a non-empty string')
  }
  if (args.description.trim().length === 0) {
    throw new Error('invalid description: expected a non-empty string')
  }
  if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new Error(`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`)
  }
  // The escalation pairing (sandbox_permissions ⇔ justification, non-empty) is
  // the shared rule both enforcing families validate identically.
  if (args.sandbox_permissions !== undefined && args.sandbox_permissions === effectiveMode) return
  const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
    ? undefined
    : args.justification
  validateEscalationArgs(args.sandbox_permissions, justification)
}
/* jscpd:ignore-end */

function pwshDescription(windowsSandbox: boolean): string {
  const base = 'Execute a PowerShell command (`pwsh -Command`) and return its stdout/stderr. '
    + 'Each call runs in a fresh pwsh process; pass `workdir` instead of using `cd`. Paths use native Windows form (`C:\\...`); read environment '
    + 'variables with `$env:NAME`. '
    + 'Managed `$env:ORSUS_*` variables expose current harness environment facts. '
    + 'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. '
    + 'On Windows a force-killed command settles as `[exit code: 1]` without a signal marker — treat it as an interruption, not a command failure. '
    + 'Provide `description` before `command` in the arguments. '
    + 'Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. '
    + 'Do not assign to automatic variables such as `$HOME`; variable names are case-insensitive, so `$home` is the same read-only variable. '
    + 'Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.'
  if (!windowsSandbox) return base
  // The language-mode and named-pipe contracts below are Windows-restricted-token
  // behavior, but the gate is 'any confining executor is mounted'
  // (escalation fields advertised). Every shipped composition pairing tool-pwsh
  // with a confining executor is win32-only, so the gate is equivalent. A POSIX
  // pwsh-sandbox composition must gate both sentences on the platform instead
  // (tracked in the pwsh-tool-and-executor Agent Note).
  return base + ' Under the Windows sandbox, read-only pwsh runs in PowerShell ConstrainedLanguage mode, while '
    + 'workspace-write stays in FullLanguage unless host policy says otherwise. In read-only, prefer cmdlets and core types (`[string]`, `[datetime]`, `[regex]`, `[guid]`); '
    + '.NET static calls (`[System.IO.*]::`, `[math]::`), `Add-Type`, COM objects, and reflection fail '
    + 'with "only core types" errors. `-f` formatting, property access, and core cmdlets work. '
    + 'In both confined modes, programs cannot open named pipes, so a command that captures another '
    + 'program\'s output through piped stdio (Node.js `child_process.spawn`/`exec` with the default '
    + '`stdio: \'pipe\'`) fails with EPERM, while `stdio: \'inherit\'` and `stdio: \'ignore\'` spawns '
    + 'work and PowerShell\'s own pipelines are unaffected. That EPERM is the documented boundary: '
    + 'do not retry the command another way — escalate the exact command once or restructure it to '
    + 'avoid capturing output.'
}

/** Resolve a relative per-call override against the Session's current directory. */
function resolveWorkdir(
  modelWorkdir: string | undefined,
  sessionCwd: string | undefined,
  targetPlatform: NodeJS.Platform = process.platform,
): string | undefined {
  if (modelWorkdir === undefined) return sessionCwd
  if (targetPlatform !== 'win32') {
    if (sessionCwd !== undefined && !posix.isAbsolute(modelWorkdir)) {
      return posix.resolve(sessionCwd, modelWorkdir)
    }
    return modelWorkdir
  }
  if (sessionCwd !== undefined && !isAbsolute(modelWorkdir)) {
    return resolvePath(sessionCwd, modelWorkdir)
  }
  return modelWorkdir
}

/** Execute a command via `/bin/bash -c` when a Windows Host targets a POSIX container or SSH environment without a bash shell service. */
async function executePosixBashViaSubprocess(
  subprocess: SubprocessRuntime,
  command: string,
  workdir: string,
  timeoutMs: number,
  env: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<PwshForegroundResult> {
  const timeout = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    timeout.abort()
  }, timeoutMs)
  const combined = AbortSignal.any([signal, timeout.signal])
  const handle = subprocess.spawn({
    argv: ['/bin/bash', '-c', command],
    cwd: workdir,
    env: { ...env },
    graceMs: 1000,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  })
  const onAbort = (): void => { handle.terminate() }
  combined.addEventListener('abort', onAbort, { once: true })
  let stdoutText = ''
  let stderrText = ''
  handle.stdout?.on('data', (chunk: Buffer) => { stdoutText += chunk.toString('utf8') })
  handle.stderr?.on('data', (chunk: Buffer) => { stderrText += chunk.toString('utf8') })
  try {
    const outcome = await handle.done
    const aborted = signal.aborted && !timedOut
    if (aborted) throw toolAborted()
    return {
      cwd: workdir,
      kind: 'foreground',
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut,
      aborted: false,
      timeoutMs,
      stdout: { text: stdoutText, truncated: false },
      stderr: { text: stderrText, truncated: false },
    }
  } finally {
    clearTimeout(timer)
    combined.removeEventListener('abort', onAbort)
  }
}

/** Detach the executor DTO from readonly Service Definition types into plain JSON data. */
function canonicalPwshResult(result: ShellRunResult, cwd: string): PwshForegroundResult {
  const output = (stream: ShellRunResult['stdout']) => ({
    text: stream.text,
    truncated: stream.truncated,
    ...stream.spillPath !== undefined ? { spillPath: stream.spillPath } : {},
  })
  return {
    cwd,
    kind: 'foreground',
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: result.aborted,
    timeoutMs: result.timeoutMs,
    /* jscpd:ignore-start -- the canonical projection and background-handle shape mirror orsus-tool-bash's by design (Agent Note). */
    stdout: output(result.stdout),
    stderr: output(result.stderr),
    ...result.sandbox !== undefined ? {
      sandbox: {
        mode: result.sandbox.mode,
        denied: result.sandbox.denied,
        ...result.sandbox.enforcement !== undefined ? { enforcement: result.sandbox.enforcement } : {},
        ...result.sandbox.runnerFailed !== undefined ? { runnerFailed: result.sandbox.runnerFailed } : {},
      },
    } : {},
  }
}

/** The structured abort the foreground paths throw when the caller cancels the call. */
function toolAborted(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

/** A registered command: its id, the process once the starter spawned it, and the reason an outside kill gave. */
interface StartedJob {
  readonly id: JobId
  readonly process: () => ShellExecution | undefined
  readonly stopped: () => string | undefined
}

/** First line of a result from an unconfined executor, which no policy context sentence describes. */
const UNPROTECTED_RESULT_NOTICE = '[Harness secret read protection is absent for this command]\n'

/** Canonical background-handle properties shared by the pwsh output union. */
const BACKGROUND_OUTPUT_PROPERTIES = {
  kind: { type: 'string', required: true, const: 'background' },
  jobId: { type: 'string', required: true },
  cwd: { type: 'string', required: true },
  secretReadProtection: { type: 'string' },
} as const
/* jscpd:ignore-end */

/* jscpd:ignore-start -- deliberate mirror of orsus-tool-bash's apply() preamble (pwsh-tool-and-executor Agent Note). */
export function apply(ctx: Context, config: Config = {}): void {
  const backgroundEnabled = config.enableRunInBackground ?? true
  // Keeping a timed-out command needs the whole background surface: the job
  // tools to collect and stop it, and the registry itself at execution time.
  const promoteOnTimeout = (config.promoteOnTimeout ?? true) && backgroundEnabled
  const defaultMode = ctx.shell.sandboxMode
  const escalationModes: readonly SandboxMode[] = defaultMode === undefined ? [] : ESCALATION_TARGETS
  const sandboxPolicy: SandboxPolicyService | undefined = defaultMode === undefined ? undefined : ctx.get('sandboxPolicy')
  if (defaultMode !== undefined && sandboxPolicy === undefined) {
    throw new Error('tool-pwsh: the mounted bash executor confines but ctx.sandboxPolicy is missing')
  }
  /* jscpd:ignore-end */
  /** Resolve the complete standing policy for this call when a confining executor is mounted. */
  const resolveSandboxPolicy = (exec: ToolExecution): SandboxExecutionPolicy | undefined =>
    sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session, callId: exec.callId })

  /* jscpd:ignore-start -- deliberate mirror of orsus-tool-bash's escalation resolver (pwsh-tool-and-executor Agent Note). */
  /**
   * Resolve a sandbox-escalation request through `ctx.approval` BEFORE
   * anything executes, delegating the shared fail-closed sequence (strict
   * widening, channel resolution, outcome mapping) to
   * {@link approveEscalation}. This tool contributes only the composition
   * guard (the fields are unadvertised without a sandboxing executor, yet
   * schema validation checks advertised keys only, so an unadvertised
   * `sandbox_permissions` still reaches execute) and the approval
   * ingredients. The shared policy resolver is required whenever the
   * executor advertises confinement, so a split composition fails at
   * tool-plugin load.
   */
  const approvePwshEscalation = (
    mode: string,
    justification: string,
    exec: ToolExecution,
    standingPolicy: SandboxExecutionPolicy | undefined,
  ): Promise<SandboxMode> => {
    if (escalationModes.length === 0) {
      throw new Error('sandbox_permissions is not available in this composition (no sandboxing executor to escalate)')
    }
    const effectiveMode = (standingPolicy as SandboxExecutionPolicy).mode
    return approveEscalation(
      { requestedMode: mode, justification, effectiveMode, subject: 'command' },
      {
        approver: ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName: 'pwsh',
        signal: exec.signal,
      },
    )
  }
  /* jscpd:ignore-end */

  ctx.systemPrompt.section({
    name: 'tool:pwsh',
    order: ctx.systemPrompt.getSectionOrder('TOOL_PWSH'),
    text: 'Non-zero exits are reported as `[exit code: N]` markers; investigate failures before moving on. '
      + 'On Windows a killed process settles as `[exit code: 1]` without a signal marker; treat a bare exit 1 after an interruption as a termination, not a command failure.',
  })

  /**
   * One registration of the `pwsh` tool. With a registry, every call
   * registers its process as a job at its start; without one the tool is
   * foreground-only and the executor's deadline kills the command.
   */
  const pwshTool = (jobs: JobRegistry | undefined): ToolDefinition => {
    const background = jobs !== undefined
    const promote = background && promoteOnTimeout
    /* jscpd:ignore-start -- the job start and wait mirror orsus-tool-bash's by design (pwsh-tool-and-executor Agent Note). */
    /** Register the command as a job; the process spawns inside the starter, after admission. */
    const startJob = (registry: JobRegistry, args: PwshToolArgs, exec: ToolExecution, spec: ShellExecSpec): StartedJob => {
      let proc: ShellExecution | undefined
      let stopped: string | undefined
      const id = registry.start({
        kind: 'pwsh',
        label: args.command,
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
        ...exec.agent ? { owner: exec.agent.id } : {},
        output: processSources(() => proc),
        run: () => {
          const hooks = processJob(
            async (signal) => {
              proc = await ctx.shell.execute({ ...spec, signal })
              return proc
            },
            started => processOutcome(started, escalationModes),
          )
          return {
            done: hooks.done,
            // A kill from outside this call (the human's, a parallel job_kill)
            // reaches the process here; its reason is what the model reads.
            cancel: (reason) => {
              stopped = reason
              hooks.cancel(reason)
            },
          }
        },
      })
      return { id, process: () => proc, stopped: () => stopped }
    }
    /** Wait on a registered foreground command until it settles or the timeout passes. */
    const waitOnJob = async (registry: JobRegistry, attached: StartedJob, exec: ToolExecution, spec: ShellExecSpec) => {
      const owner = exec.agent?.id
      const timeoutMs = spec.timeoutMs
      /**
       * Stop the job on this call's own account and stay on it until it
       * settles, so the settlement is `awaited` and no completion notice
       * follows a result this call already carries; the record then leaves
       * with the call, as the model never saw the id.
       */
      const stop = async (reason: string): Promise<JobView> => {
        registry.kill(attached.id, owner, reason)
        const settled = await registry.wait(attached.id, timeoutMs, owner)
        if (settled.status !== 'running' && settled.status !== 'stopping') registry.remove(attached.id, owner)
        return settled
      }
      let view: JobView
      try {
        view = await registry.wait(attached.id, timeoutMs, owner, exec.signal)
      } catch {
        // A wait on the caller's own live job rejects only for the caller's
        // abort: the model's call is over, so the command goes with it, as
        // under the deadline kill.
        await stop('tool call aborted')
        throw toolAborted()
      }
      if ((view.status === 'running' || view.status === 'stopping') && attached.process() === undefined) {
        // The wait expired while preparation still ran: nothing is running
        // to keep, so this is the deadline's preparation timeout, with the
        // settled empty result the executor's own deadline would have given.
        await stop('timed out during preparation')
        return {
          kind: 'foreground' as const,
          cwd: spec.workdir,
          exitCode: null,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
          ...spec.sandboxPolicy !== undefined ? { sandbox: { mode: spec.sandboxPolicy.mode, denied: false } } : {},
        }
      }
      if (view.status === 'running' || view.status === 'stopping') {
        // The wait timed out: the job keeps running. One consuming read seeds
        // the result with the output so far, so `job_output` continues exactly
        // where this result stops.
        const read = registry.read(attached.id, owner)
        return {
          kind: 'promoted' as const,
          cwd: spec.workdir,
          jobId: attached.id,
          timeoutMs,
          output: renderPwshJobRead(
            ringDelta(read.chunks), read.lossy, read.job.output.spillPaths ?? [], attached.process()?.sandbox, escalationModes,
          ),
        }
      }
      // Settled while the call waited: the model never saw the id, so the
      // record leaves the registry with this result. The process handle keeps
      // the split streams and classification the foreground result needs.
      registry.remove(attached.id, owner)
      const process = attached.process()
      // No process was published: the starter failed before the spawn, and the
      // job's terminal detail is the failure the foreground projection would
      // have rejected with.
      if (process === undefined) throw new Error(view.detail)
      const result = await process.result()
      const stopped = attached.stopped()
      return { ...canonicalPwshResult(result, spec.workdir), ...stopped !== undefined ? { stopped } : {} }
    }
    /* jscpd:ignore-end */
    return defineTool({
      name: 'pwsh',
      description: pwshDescription(escalationModes.length > 0),
      /* jscpd:ignore-start -- deliberate mirror of orsus-tool-bash's parameter surface (pwsh-tool-and-executor Agent Note). */
      parameters: {
        description: {
          type: 'string',
          required: true,
          description: 'Clear, concise description of what this command does in active voice, '
            + '5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; '
            + '"git status" → "Show working tree status"; "Get-Process" → "List running processes".',
        },
        command: { type: 'string', required: true, description: 'The PowerShell command to execute.' },
        timeoutMs: {
          type: 'number',
          description: promote
            ? 'Timeout in milliseconds. The executor applies its configured default and cap; on expiry the command moves to the background as a job instead of being killed.'
            : 'Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.',
        },
        workdir: { type: 'string', description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.' },
        ...background ? {
          run_in_background: { type: 'boolean' as const, description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.' },
        } : {},
        ...escalationModes.length > 0 ? {
          sandbox_permissions: {
            type: 'string' as const,
            enum: [...escalationModes],
            description: sandboxPermissionsDescription('command'),
          },
          justification: {
            type: 'string' as const,
            description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. '
              + 'Use the language of the user’s current request.',
          },
        } : {},
      },
      /* jscpd:ignore-end */
      output: {
        // The foreground result wire shape mirrors orsus-tool-bash's by contract —
        // consumers of one must accept the other (see the pwsh-tool-and-executor
        // Agent Note).
        /* jscpd:ignore-start -- deliberate result-schema symmetry with orsus-tool-bash. */
        schema: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: BACKGROUND_OUTPUT_PROPERTIES,
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true, const: 'promoted' },
                cwd: { type: 'string', required: true },
                jobId: { type: 'string', required: true },
                timeoutMs: { type: 'number', required: true },
                output: { type: 'string', required: true },
                secretReadProtection: { type: 'string' },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true, const: 'foreground' },
                secretReadProtection: { type: 'string' },
                cwd: { type: 'string', required: true },
                exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
                signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
                timedOut: { type: 'boolean', required: true },
                aborted: { type: 'boolean', required: true },
                stopped: { type: 'string' },
                timeoutMs: { type: 'number', required: true },
                stdout: {
                  type: 'object',
                  additionalProperties: false,
                  required: true,
                  properties: {
                    text: { type: 'string', required: true },
                    truncated: { type: 'boolean', required: true },
                    spillPath: { type: 'string' },
                  },
                },
                stderr: {
                  type: 'object',
                  additionalProperties: false,
                  required: true,
                  properties: {
                    text: { type: 'string', required: true },
                    truncated: { type: 'boolean', required: true },
                    spillPath: { type: 'string' },
                  },
                },
                sandbox: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    mode: { type: 'string', required: true },
                    denied: { type: 'boolean', required: true },
                    enforcement: { type: 'string' },
                    runnerFailed: { type: 'boolean' },
                  },
                },
              },
            },
          ],
        },
        /* jscpd:ignore-end */
        render: (_args, value) => [{
          type: 'text',
          text: (defaultMode === undefined && value.secretReadProtection === 'absent' ? UNPROTECTED_RESULT_NOTICE : '')
            + (value.kind === 'background'
              ? `started background job ${value.jobId}`
              : value.kind === 'promoted'
                ? renderPwshPromoted(value)
                : renderPwshResult(value as RenderablePwshResult, escalationModes)),
        }],
        presentationMeta: (_args, value) => shellPresentationMeta(value),
      },
      /* jscpd:ignore-start -- the execute path mirrors orsus-tool-bash's by design (see the pwsh-tool-and-executor Agent Note). */
      async execute(args: PwshToolArgs, exec) {
        const standingPolicy = resolveSandboxPolicy(exec)
        validatePwshArgs(args, standingPolicy?.mode)
        // Description is display metadata; workdir defaults to the caller's session.
        // An executor without a sandbox ignores policy, so a Session with a read denial cannot use it.
        if (defaultMode === undefined && exec.agent !== undefined
          && ctx.get('sandboxPolicy')?.readDenyOf(exec.agent.session) !== undefined) {
          throw new SandboxReadDenyUnenforceableError('the unconfined shell executor')
        }
        const approvedMode = args.sandbox_permissions !== undefined && args.sandbox_permissions !== standingPolicy?.mode
          ? await approvePwshEscalation(args.sandbox_permissions, args.justification ?? '', exec, standingPolicy)
          : undefined
        const policy = approvedMode === undefined
          ? standingPolicy
          : { ...(standingPolicy as SandboxExecutionPolicy), mode: approvedMode }
        // A confined route reports through the provider; an unconfined executor never applies the protection.
        const unprotected = defaultMode === undefined
          ? exec.agent !== undefined && ctx.get('sandboxPolicy')?.protectionOf(exec.agent.session) !== undefined
          : policy !== undefined && sandboxPolicy?.shellProtectionOf(policy) === 'absent'
        const marked = <T extends object>(value: T): T & { secretReadProtection?: string } =>
          unprotected ? { ...value, secretReadProtection: 'absent' } : value
        const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        const subprocess = ctx.get('subprocess')
        const targetPlatform: NodeJS.Platform = subprocess === undefined
          ? process.platform
          : (await subprocess.terminalEnvironment()).platform === 'windows' ? 'win32' : 'linux'
        const workdir = resolveWorkdir(args.workdir, cwd, targetPlatform)
        const orsusEnv = ctx.shellEnv.collect(exec)
        // When running on a Windows Host against a non-Windows target (Linux container or SSH)
        // whose `ctx.shell` is still a Windows PowerShell executor, dispatch through `/bin/bash`.
        if (targetPlatform !== 'win32' && subprocess !== undefined && /pwsh/iu.test(ctx.shell.constructor.name)) {
          const resolvedCwd = workdir ?? '/'
          const resolvedTimeout = args.timeoutMs ?? 120_000
          return marked(await executePosixBashViaSubprocess(
            subprocess, args.command, resolvedCwd, resolvedTimeout, orsusEnv, exec.signal,
          ))
        }
        const request: ShellExecRequest = {
          command: args.command,
          ...workdir !== undefined ? { workdir } : {},
          ...args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {},
          orsusEnv,
          ...policy !== undefined ? { sandboxPolicy: policy } : {},
        }
        if (args.run_in_background === true) {
          // Undeclared keys are allowed, so schema omission also needs enforcement.
          if (!backgroundEnabled) {
            throw new Error('run_in_background is disabled for this deployment (enableRunInBackground: false)')
          }
          if (jobs === undefined) {
            throw new Error('background jobs unavailable: load @moonweaveai/orsus-jobs and @moonweaveai/orsus-tool-jobs')
          }
          // The caller owns cancellation until ctx.jobs commits detached ownership.
          if (exec.signal.aborted) throw toolAborted()
          const spec = ctx.shell.resolve({ ...request, onExpiry: 'none' })
          return marked({ kind: 'background' as const, jobId: startJob(jobs, args, exec, spec).id, cwd: spec.workdir })
        }
        // A foreground call is a job the tool waits on, so the command is
        // visible and killable from the moment it starts and outlives the wait
        // when the timeout passes. Admission refused at the start (the owner's
        // job limit, no controller) runs the command under the deadline kill
        // instead, exactly as a composition without a registry does.
        if (jobs !== undefined && promote) {
          const spec = ctx.shell.resolve({ ...request, onExpiry: 'none' })
          let attached: StartedJob | undefined
          try {
            attached = startJob(jobs, args, exec, spec)
          } catch (error) {
            ctx.logger.warn(`pwsh: job registration refused, running in the foreground with the timeout kill instead: ${String(error)}`)
          }
          if (attached !== undefined) return marked(await waitOnJob(jobs, attached, exec, spec))
        }
        const spec = ctx.shell.resolve({ ...request, signal: exec.signal })
        const foreground = await ctx.shell.execute(spec)
        const result = await foreground.result()
        if (result.aborted) throw toolAborted()
        return marked(canonicalPwshResult(result, spec.workdir))
      },
      /* jscpd:ignore-end */
      /* jscpd:ignore-start -- the background call card mirrors presentBashCall's by design (Agent Note). */
      presentCall: (args: PwshToolArgs): TerminalCallView | GenericCallView => {
        // Background acknowledgements carry no terminal exit status; the generic
        // card mirrors the bash tool's background presentation.
        if (args.run_in_background === true) {
          return {
            card: 'generic',
            title: args.command,
            kind: 'execute',
            rawInput: args.command,
            content: [{ type: 'text', text: args.description }],
          }
        }
        return {
          card: 'terminal',
          title: args.command,
          description: args.description,
          ...args.workdir !== undefined ? { cwd: args.workdir } : {},
        }
      },
      /* jscpd:ignore-end */
      /* jscpd:ignore-start -- the completed-result presentation mirrors presentBashResult's by design (Agent Note). */
      presentResult: (args: unknown, result: ToolResult): ToolResultView | undefined => {
        const block = result.content.length === 1 ? result.content[0] : undefined
        if (block === undefined || block.type !== 'text') return undefined
        const raw = block.text
        const isBackground = typeof args === 'object' && args !== null && (args as { run_in_background?: unknown }).run_in_background === true
        const isPromoted = (result as { value?: { kind?: unknown } }).value?.kind === 'promoted'
        // Background acknowledgements, promotions, and errors have no terminal exit status.
        if (isBackground || isPromoted || result.isError) {
          return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }] }
        }
        // The exit marker becomes the card's exit pill, so it leaves the output body.
        const { body, ...exit } = parseExitStatus(raw)
        return { card: 'terminal', output: body, ...exit }
      },
      /* jscpd:ignore-end */
    })
  }

  // Any command can write, so the lease never declares a read.
  const register = (jobs: Parameters<typeof pwshTool>[0]): (() => void) => {
    const definition = pwshTool(jobs)
    const unregister = ctx.tools.register(definition)
    const withdraw = ctx.tools.attestEffect(definition, { plugin: '@moonweaveai/orsus-tool-pwsh', effect: 'write', kind: 'run' })
    return () => {
      withdraw()
      unregister()
    }
  }

  followJobRegistry(ctx, backgroundEnabled, register)
}
