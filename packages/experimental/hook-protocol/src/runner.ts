/**
 * Execute command hooks through `ctx.shell`, using its credential scrub,
 * process-group cancellation, and timeout machinery. The bridge supplies the
 * trusted stdin payload and dialect environment, then this module decodes the
 * captured outcome.
 * @module @moonweaveai/orsus-hook-protocol/runner
 */

import { spawn } from 'node:child_process'
import type { ShellExecutor } from '@moonweaveai/orsus-shell'
import { parseHookOutput, parsePortableHookOutput } from './codec.ts'
import type { CommandHook, HookOutput, PortableHookEvent, PortableHookOutput } from './types.ts'

/** Bounded default timeout (30s) for portable Agent Plugins 1.1.0 hook handlers. */
export const DEFAULT_PORTABLE_HOOK_TIMEOUT_MS = 30_000

/** Default per-stream byte cap (1 MiB) for portable Agent Plugins 1.1.0 hook stdout/stderr. */
export const DEFAULT_PORTABLE_HOOK_MAX_OUTPUT_BYTES = 1024 * 1024

/** Default grace period (2s) between `SIGTERM` and `SIGKILL` escalation for portable hook processes. */
export const DEFAULT_PORTABLE_HOOK_KILL_GRACE_MS = 2_000

/**
 * The reference default per-hook timeout, in ms (10 minutes) — the value both
 * Claude Code and Codex apply to a hook whose config sets no `timeout`. It
 * lives here, once, as the protocol's default; the bridges' `defaultTimeoutMs`
 * config defaults to it, and a per-hook {@link CommandHook.timeoutSec} is the
 * override API.
 */
export const DEFAULT_HOOK_TIMEOUT_MS = 600_000

/** Everything a single hook invocation needs beyond its command line. */
export interface RunHookOptions {
  /** The JSON payload object written to the hook's stdin (the bridge builds it). */
  payload: unknown
  /** Extra env vars for the hook process (`CLAUDE_PROJECT_DIR`, …); the bridge builds these. */
  env?: Record<string, string>
  /** Working directory for the hook (defaults to the executor's own default when omitted). */
  cwd?: string
  /** Explicit owning-operation signal; firing it cancels the hook run. */
  readonly signal: AbortSignal
  /** Whether to append a trailing newline to the stdin payload (CC yes, Codex no). */
  trailingNewline: boolean
  /**
   * Timeout applied when the hook's config sets no `timeout` of its own. The
   * bridge owns the default (its `defaultTimeoutMs` config, reference default
   * {@link DEFAULT_HOOK_TIMEOUT_MS}) and passes it in explicitly.
   */
  defaultTimeoutMs: number
  /**
   * The event this hook is firing for (e.g. `'PreToolUse'`). When set, a
   * structured `hookSpecificOutput` block whose `hookEventName` names a DIFFERENT
   * event is treated as malformed and its event-scoped fields are discarded (see
   * {@link parseHookOutput}). Omit it to apply any block as-is.
   */
  expectedEventName?: string
}

/** The {@link HookOutput} plus the wall-clock duration of the run (for `hook/result`). */
export interface RunHookResult {
  output: HookOutput
  /** Wall-clock duration of the run, from `now` — durable on the `hook/result` event. */
  durationMs: number
}

/**
 * Run `hook` with serialized stdin and decode its outcome. A hook-specific
 * timeout in seconds overrides the default; trusted environment entries merge
 * after the executor scrub. Infrastructure rejection becomes an outcome with
 * no exit code, so this function never throws or crashes the calling turn.
 * @param bash - The executor service the command runs through.
 * @param hook - the configured command; its `timeoutSec` (wire unit: seconds) overrides the default timeout.
 * @param options - the invocation's payload, env, cwd, signal, stdin framing, and default timeout.
 * @param now - millisecond clock used for the reported duration.
 * @returns the decoded output plus the run's wall-clock duration.
 */
export async function runHook(
  bash: Pick<ShellExecutor, 'resolve' | 'execute'>,
  hook: CommandHook,
  options: RunHookOptions,
  now: () => number,
): Promise<RunHookResult> {
  const started = now()
  const timeoutMs = hook.timeoutSec !== undefined ? hook.timeoutSec * 1000 : options.defaultTimeoutMs
  const stdin = JSON.stringify(options.payload) + (options.trailingNewline ? '\n' : '')

  const request = {
    command: hook.command,
    timeoutMs,
    stdin,
    signal: options.signal,
    ...options.cwd !== undefined ? { workdir: options.cwd } : {},
    ...options.env !== undefined ? { env: options.env } : {},
  }

  try {
    const result = await (await bash.execute(bash.resolve(request))).result()
    // ShellRunResult.exitCode is `number | null` (null = died by signal); the
    // protocol's exit-code contract is numeric, so a signal death maps to
    // `undefined` (a non-blocking error — no clean exit code to act on).
    const exitCode = result.exitCode ?? undefined
    return {
      output: parseHookOutput(exitCode, result.stdout.text, result.stderr.text, options.expectedEventName),
      durationMs: now() - started,
    }
  } catch (error: unknown) {
    // The executor rejects only on infrastructure faults (unusable workdir,
    // missing shell). A hook that cannot run is a non-blocking error: no exit
    // code, the failure on stderr for the record. The turn proceeds.
    const message = error instanceof Error ? error.message : String(error)
    return {
      output: parseHookOutput(undefined, '', message),
      durationMs: now() - started,
    }
  }
}

/** One portable Agent Plugins 1.1.0 hook handler invocation target (single executable token + args). */
export interface PortableHookHandler {
  /** Single executable token (resolved `./...` path or bare name); never passed to a shell. */
  readonly command: string
  /** Argument vector passed separately from `command`. */
  readonly args?: readonly string[]
}

/** Runtime options for executing one Agent Plugins 1.1.0 portable hook handler (§7.3.3 & §9.1). */
export interface RunPortableHookOptions {
  /** Portable hook event name governing output validation. */
  readonly event: PortableHookEvent
  /** Event input JSON object written to stdin before closing stdin. */
  readonly payload: Readonly<Record<string, unknown>>
  /** Absolute filesystem-resolved plugin root used as both process `cwd` and `PLUGIN_ROOT`. */
  readonly pluginRoot: string
  /** Absolute filesystem-resolved writable data directory exported as `PLUGIN_DATA`. */
  readonly pluginDataDir: string
  /** Optional sanitized base environment; `PLUGIN_ROOT` and `PLUGIN_DATA` always override it. */
  readonly baseEnv?: Readonly<Record<string, string>>
  /** Caller-owned abort signal terminating the hook process. */
  readonly signal: AbortSignal
  /** Timeout in milliseconds (defaults to {@link DEFAULT_PORTABLE_HOOK_TIMEOUT_MS}). */
  readonly timeoutMs?: number
  /** Maximum captured bytes per output stream (defaults to {@link DEFAULT_PORTABLE_HOOK_MAX_OUTPUT_BYTES}). */
  readonly maxOutputBytes?: number
  /** Grace period in ms between `SIGTERM` and `SIGKILL` escalation (defaults to {@link DEFAULT_PORTABLE_HOOK_KILL_GRACE_MS}). */
  readonly killGraceMs?: number
}

/** Decoded result and wall-clock duration of one portable hook invocation. */
export interface RunPortableHookResult {
  readonly output: PortableHookOutput
  readonly durationMs: number
}

/**
 * Execute one Agent Plugins 1.1.0 portable hook handler in a fresh process without a shell.
 * Enforces `PLUGIN_ROOT`/`PLUGIN_DATA` env precedence, single JSON stdin framing + EOF,
 * bounded timeout, per-stream byte cap, and abort cancellation; never throws on handler faults.
 * @param handler - executable token and separate argument array.
 * @param options - event, payload, plugin dirs, signal, and resource bounds.
 * @param now - millisecond clock used for the reported duration.
 * @returns strictly decoded portable output and elapsed duration.
 */
export async function runPortableHook(
  handler: PortableHookHandler,
  options: RunPortableHookOptions,
  now: () => number,
): Promise<RunPortableHookResult> {
  const started = now()
  const timeoutMs = options.timeoutMs ?? DEFAULT_PORTABLE_HOOK_TIMEOUT_MS
  const maxBytes = options.maxOutputBytes ?? DEFAULT_PORTABLE_HOOK_MAX_OUTPUT_BYTES
  const killGraceMs = options.killGraceMs ?? DEFAULT_PORTABLE_HOOK_KILL_GRACE_MS
  const env: NodeJS.ProcessEnv = {
    ...(options.baseEnv ?? {}),
    PLUGIN_ROOT: options.pluginRoot,
    PLUGIN_DATA: options.pluginDataDir,
  }
  const stdinBytes = Buffer.from(JSON.stringify(options.payload), 'utf8')

  if (options.signal.aborted) {
    return {
      output: parsePortableHookOutput(options.event, undefined, '', 'portable hook aborted before launch'),
      durationMs: now() - started,
    }
  }

  return await new Promise<RunPortableHookResult>((resolve) => {
    let settled = false
    let timedOut = false
    let aborted = false
    let overflowed = false
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(handler.command, [...(handler.args ?? [])], {
        cwd: options.pluginRoot,
        env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      resolve({
        output: parsePortableHookOutput(options.event, undefined, '', message),
        durationMs: now() - started,
      })
      return
    }

    let killTimer: ReturnType<typeof setTimeout> | undefined
    const terminate = (): void => {
      try {
        child.kill('SIGTERM')
      } catch (_error: unknown) {
        // Process may already have exited before signal delivery.
      }
      if (killTimer !== undefined || settled) return
      killTimer = setTimeout(() => {
        if (settled) return
        try {
          child.kill('SIGKILL')
        } catch (_error: unknown) {
          // Process may already have exited before SIGKILL escalation.
        }
      }, killGraceMs)
      killTimer.unref()
    }

    const onAbort = (): void => {
      aborted = true
      terminate()
    }
    options.signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, timeoutMs)

    const finish = (exitCode: number | undefined, spawnError?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer !== undefined) {
        clearTimeout(killTimer)
        killTimer = undefined
      }
      options.signal.removeEventListener('abort', onAbort)
      const rawOut = Buffer.concat(stdoutChunks).toString('utf8')
      const rawErr = Buffer.concat(stderrChunks).toString('utf8')
      if (spawnError !== undefined) {
        resolve({
          output: parsePortableHookOutput(options.event, undefined, '', spawnError),
          durationMs: now() - started,
        })
        return
      }
      if (timedOut) {
        resolve({
          output: parsePortableHookOutput(options.event, undefined, '', `portable hook timed out after ${String(timeoutMs)}ms`),
          durationMs: now() - started,
        })
        return
      }
      if (aborted) {
        resolve({
          output: parsePortableHookOutput(options.event, undefined, '', 'portable hook aborted'),
          durationMs: now() - started,
        })
        return
      }
      if (overflowed) {
        resolve({
          output: parsePortableHookOutput(options.event, undefined, '', `portable hook output exceeded ${String(maxBytes)} bytes`),
          durationMs: now() - started,
        })
        return
      }
      resolve({
        output: parsePortableHookOutput(options.event, exitCode, rawOut, rawErr),
        durationMs: now() - started,
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > maxBytes) {
        overflowed = true
        terminate()
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
      if (stderrBytes > maxBytes) {
        overflowed = true
        terminate()
        return
      }
      stderrChunks.push(chunk)
    })
    child.on('error', (error) => {
      finish(undefined, error.message)
    })
    child.on('close', (code) => {
      finish(code ?? undefined)
    })
    child.stdin?.on('error', () => {
      // Child may close stdin early before reading; close event carries final exit status.
    })
    child.stdin?.end(stdinBytes)
  })
}
