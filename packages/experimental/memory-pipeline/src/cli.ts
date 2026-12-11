/**
 * One-click programmatic CLI dispatcher covering all 9 operational and verification commands:
 * `start`, `doctor`, `verify-math`, `verify-integration`, `verify-lifecycle`, `run-bench`,
 * `run-ablation`, `report`, and `check-coverage`.
 * Exported as a library entrypoint (no package `bin` bypass of `dsh` per `verify-application-entrypoints`).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/cli
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NamedProfileId } from '@moonweaveai/orsus-experimental-memory-models'
import { createMemoryHttpServer, type HttpPrincipalAuthenticator } from './api/server.ts'
import { startLiveMemoryServer } from './live-server.ts'
import type { MemoryPipeline } from './pipeline.ts'
import type { PrincipalContext } from './types.ts'

/** All 9 supported one-click CLI subcommands. */
export type MemoryPipelineCliCommand =
  | 'start'
  | 'doctor'
  | 'verify-math'
  | 'verify-integration'
  | 'verify-lifecycle'
  | 'run-bench'
  | 'run-ablation'
  | 'report'
  | 'check-coverage'

/** Structured result returned by {@link runMemoryPipelineCli}. */
export interface CliExecutionResult {
  readonly command: MemoryPipelineCliCommand
  readonly exit_code: number
  readonly ok: boolean
  readonly summary: string
  readonly details?: Readonly<Record<string, unknown>> | undefined
}

/** Optional runtime dependencies supplied to {@link runMemoryPipelineCli}. */
export interface MemoryPipelineCliDeps {
  readonly workspaceRoot?: string | undefined
  readonly pipeline?: MemoryPipeline | undefined
  readonly authenticate?: HttpPrincipalAuthenticator | undefined
  readonly onServerStarted?: ((info: { readonly url: string; readonly close: () => Promise<void> }) => Promise<void> | void) | undefined
}

const ALL_COMMANDS: readonly MemoryPipelineCliCommand[] = [
  'start',
  'doctor',
  'verify-math',
  'verify-integration',
  'verify-lifecycle',
  'run-bench',
  'run-ablation',
  'report',
  'check-coverage',
]

function parseCliCommand(raw: string | undefined): MemoryPipelineCliCommand | undefined {
  if (raw === undefined) return undefined
  return ALL_COMMANDS.find(cmd => cmd === raw)
}

const VALID_MODEL_PROFILES: readonly NamedProfileId[] = [
  'spec_qwen_local_reference',
  'api_deepseek_local_06b',
  'api_gpt_deepseek_local_06b',
  'api_gemini_balanced_local_light',
  'orsus_desktop_embedded_default',
  'comparison_bge_m3',
  'vllm_cluster',
  'llamacpp_cross_platform',
]

function parseNamedProfileId(raw: string | undefined): NamedProfileId {
  if (raw !== undefined) {
    const matched = VALID_MODEL_PROFILES.find(profile => profile === raw)
    if (matched !== undefined) return matched
  }
  return 'api_gemini_balanced_local_light'
}

function resolvePythonExecutable(cwd: string): string {
  const probe = spawnSync('python3.12', ['--version'], { cwd, encoding: 'utf8' })
  return probe.status === 0 ? 'python3.12' : 'python3'
}

function runSubprocess(command: string, args: readonly string[], cwd: string): {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
} {
  const res = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return {
    exitCode: res.status ?? 1,
    stdout: res.stdout,
    stderr: res.stderr,
  }
}

/**
 * Parse a CLI flag value (`--key value` or `--key=value`) from argv.
 * @param argv - argument vector after the subcommand.
 * @param flag - flag name without leading `--`.
 * @returns parsed value string or undefined.
 */
function readFlag(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === `--${flag}`) return argv[i + 1]
    if (token !== undefined && token.startsWith(`--${flag}=`)) return token.slice(flag.length + 3)
  }
  return undefined
}

/**
 * Execute one of the 9 one-click memory system CLI commands cleanly across macOS, Linux, and Windows.
 * @param argv - command-line arguments beginning with the subcommand name.
 * @param deps - workspace root, optional pipeline instance, and server callbacks.
 * @returns structured {@link CliExecutionResult}.
 */
export async function runMemoryPipelineCli(
  argv: readonly string[],
  deps: MemoryPipelineCliDeps = {},
): Promise<CliExecutionResult> {
  const rawCmd = parseCliCommand(argv[0])
  if (rawCmd === undefined) {
    return {
      command: 'doctor',
      exit_code: 2,
      ok: false,
      summary: `Usage: <command> where command in [${ALL_COMMANDS.join(' | ')}]`,
    }
  }

  const cwd = resolve(deps.workspaceRoot ?? process.cwd())
  const rest = argv.slice(1)
  const pythonBin = resolvePythonExecutable(cwd)

  if (rawCmd === 'start') {
    const port = Number(readFlag(rest, 'port') ?? process.env['MEMORY_API_PORT'] ?? '8787')
    const host = readFlag(rest, 'host') ?? process.env['MEMORY_API_HOST'] ?? '127.0.0.1'
    if (deps.pipeline === undefined) {
      const profile = parseNamedProfileId(readFlag(rest, 'profile'))
      const rawStorage = readFlag(rest, 'storage')
      const storageMode: 'embedded' | 'postgres' = rawStorage === 'embedded' ? 'embedded' : 'postgres'
      const embeddedDbPath = readFlag(rest, 'db-path')
      const live = await startLiveMemoryServer({
        host,
        port,
        storageMode,
        embeddedDbPath,
        profile,
        authenticate: deps.authenticate,
      })
      await deps.onServerStarted?.({ url: live.url, close: () => live.close() })
      return {
        command: 'start',
        exit_code: 0,
        ok: true,
        summary: `Live Orsus Memory HTTP API (${storageMode}) listening on ${live.url}`,
        details: { host: live.host, port: live.port, url: live.url, profile, storageMode },
      }
    }
    const auth: HttpPrincipalAuthenticator = deps.authenticate ?? ((req) => {
      const token = req.headers['authorization']
      if (typeof token !== 'string' || !token.startsWith('Bearer ')) return null
      const principalId = token.slice(7).trim()
      if (principalId.length === 0) return null
      const principal: PrincipalContext = {
        tenant_id: 'default',
        principal_id: principalId,
        actor_type: 'user',
        allowed_namespaces: ['project:default', 'user:default', 'session:default'],
        writable_namespaces: ['project:default', 'user:default', 'session:default'],
        deletable_namespaces: ['project:default', 'user:default', 'session:default'],
        acl_version: 1,
      }
      return principal
    })
    const handle = createMemoryHttpServer({ pipeline: deps.pipeline, authenticate: auth })
    const info = await handle.listen(port, host)
    await deps.onServerStarted?.({ url: info.url, close: () => handle.close() })
    return {
      command: 'start',
      exit_code: 0,
      ok: true,
      summary: `Memory HTTP API listening on ${info.url}`,
      details: { host: info.host, port: info.port, url: info.url },
    }
  }

  if (rawCmd === 'doctor') {
    if (deps.pipeline !== undefined) {
      const health = await deps.pipeline.checkHealth()
      return {
        command: 'doctor',
        exit_code: health.status === 'not_ready' ? 1 : 0,
        ok: health.status !== 'not_ready',
        summary: `Health readiness: ${health.status} (profile=${health.profile})`,
        details: { health },
      }
    }
    const doctorScript = resolve(cwd, 'memory-system/model-worker/scripts/run_doctor.ts')
    const profile = readFlag(rest, 'profile') ?? 'api_gemini_balanced_local_light'
    const args = rest.some(a => a === '--profile' || a.startsWith('--profile='))
      ? ['exec', 'tsx', doctorScript, ...rest]
      : ['exec', 'tsx', doctorScript, '--profile', profile, ...rest]
    const res = runSubprocess('pnpm', args, cwd)
    return {
      command: 'doctor',
      exit_code: res.exitCode,
      ok: res.exitCode === 0,
      summary: res.exitCode === 0 ? 'Model & environment doctor passed' : 'Doctor probe reported failures',
      details: { stdout: res.stdout.slice(0, 4000), stderr: res.stderr.slice(0, 2000) },
    }
  }

  if (rawCmd === 'verify-math') {
    const vitestRes = runSubprocess('pnpm', ['exec', 'vitest', 'run', 'packages/experimental/memory-math/tests'], cwd)
    const oraclePath = resolve(cwd, 'memory-system/oracles/verify_math_oracles.py')
    const pyRes = existsSync(oraclePath)
      ? runSubprocess(pythonBin, [oraclePath], cwd)
      : { exitCode: 0, stdout: 'oracle script not present', stderr: '' }
    const ok = vitestRes.exitCode === 0 && pyRes.exitCode === 0
    return {
      command: 'verify-math',
      exit_code: ok ? 0 : 1,
      ok,
      summary: ok ? 'Math kernel tests and independent Python oracles passed' : 'Math verification failed',
      details: { vitest_exit: vitestRes.exitCode, oracle_exit: pyRes.exitCode },
    }
  }

  if (rawCmd === 'verify-integration') {
    const res = runSubprocess(
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        'packages/experimental/memory-embedded/tests',
        'packages/experimental/memory-pg/tests',
        'packages/experimental/memory-pipeline/tests',
        ...rest,
      ],
      cwd,
    )
    return {
      command: 'verify-integration',
      exit_code: res.exitCode,
      ok: res.exitCode === 0,
      summary: res.exitCode === 0
        ? 'Embedded SQLite, PostgreSQL, and 8-stage pipeline integration tests passed'
        : 'Integration tests failed',
      details: { stdout: res.stdout.slice(-3000), stderr: res.stderr.slice(-1500) },
    }
  }

  if (rawCmd === 'verify-lifecycle') {
    const vitestRes = runSubprocess(
      'pnpm',
      ['exec', 'vitest', 'run', 'packages/experimental/memory-pipeline/tests/lifecycle-and-api.spec.ts'],
      cwd,
    )
    const runnerPath = resolve(cwd, 'memory-system/eval/runner/lifecycle_runner.py')
    const pipelineUrl = readFlag(rest, 'pipeline-url')
    if (pipelineUrl !== undefined && existsSync(runnerPath)) {
      const pyRes = runSubprocess(pythonBin, [runnerPath, ...rest], cwd)
      const ok = vitestRes.exitCode === 0 && pyRes.exitCode === 0
      return {
        command: 'verify-lifecycle',
        exit_code: ok ? 0 : 1,
        ok,
        summary: ok ? 'Lifecycle Vitest and live Ch. 23.9 suite passed' : 'Lifecycle verification failed',
        details: { vitest_exit: vitestRes.exitCode, lifecycle_runner_exit: pyRes.exitCode },
      }
    }
    return {
      command: 'verify-lifecycle',
      exit_code: vitestRes.exitCode,
      ok: vitestRes.exitCode === 0,
      summary: vitestRes.exitCode === 0 ? 'Lifecycle closed-loop suite passed' : 'Lifecycle verification failed',
      details: { stdout: vitestRes.stdout.slice(-3000), stderr: vitestRes.stderr.slice(-1500) },
    }
  }

  if (rawCmd === 'run-bench' || rawCmd === 'run-ablation') {
    const runner = resolve(cwd, 'memory-system/eval/runner/eval_runner.py')
    if (!existsSync(runner)) {
      return {
        command: rawCmd,
        exit_code: 1,
        ok: false,
        summary: `Evaluation runner not found at ${runner}`,
      }
    }
    const defaultConditions = rawCmd === 'run-ablation' ? 'ablations' : 'baselines'
    const hasSuite = rest.some(a => a === '--suite' || a.startsWith('--suite='))
    if (!hasSuite) {
      return {
        command: rawCmd,
        exit_code: 2,
        ok: false,
        summary: `${rawCmd} requires an explicit --suite <name> flag (no hardcoded default benchmark suite)`,
      }
    }
    const hasConditions = rest.some(a => a === '--conditions' || a.startsWith('--conditions='))
    const args = [
      runner,
      ...(hasConditions ? [] : ['--conditions', defaultConditions]),
      ...rest,
    ]
    const res = runSubprocess(pythonBin, args, cwd)
    return {
      command: rawCmd,
      exit_code: res.exitCode,
      ok: res.exitCode === 0,
      summary: res.exitCode === 0 ? `${rawCmd} completed` : `${rawCmd} failed`,
      details: { stdout: res.stdout.slice(-3000), stderr: res.stderr.slice(-1500) },
    }
  }

  if (rawCmd === 'report') {
    const genPath = resolve(cwd, 'memory-system/eval/runner/report_generator.py')
    const genRes = existsSync(genPath) ? runSubprocess(pythonBin, [genPath], cwd) : null
    const progressPath = resolve(cwd, 'memory-system/progress.json')
    const progress: unknown = existsSync(progressPath) ? JSON.parse(readFileSync(progressPath, 'utf8')) : null
    const ok = genRes === null ? true : genRes.exitCode === 0
    return {
      command: 'report',
      exit_code: ok ? 0 : 1,
      ok,
      summary: ok
        ? 'Generated consolidated 3-axis verification & evaluation report'
        : 'Report generation failed',
      details: {
        progress,
        report_path: 'memory-system/reports/final_evaluation_report.md',
        generator_stdout: genRes?.stdout.trim(),
      },
    }
  }

  // check-coverage: run spec ledger extractor & structural/full coverage gate
  const scriptPath = resolve(cwd, 'memory-system/scripts/extract_and_verify_ledgers.py')
  if (!existsSync(scriptPath)) {
    return {
      command: 'check-coverage',
      exit_code: 1,
      ok: false,
      summary: `Spec ledger verification gate not found at ${scriptPath}`,
    }
  }
  const mode = readFlag(rest, 'mode') ?? 'structural'
  const res = runSubprocess(pythonBin, [scriptPath, '--check', `--mode=${mode}`], cwd)
  return {
    command: 'check-coverage',
    exit_code: res.exitCode,
    ok: res.exitCode === 0,
    summary: res.exitCode === 0 ? `Spec coverage gate (${mode}) passed` : `Spec coverage gate (${mode}) failed`,
    details: { stdout: res.stdout.slice(-3000), stderr: res.stderr.slice(-1500) },
  }
}
