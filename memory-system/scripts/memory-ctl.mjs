/**
 * One-click control CLI for the Orsus Verifiable Agent Memory System (`memory-system/scripts/memory-ctl.mjs`).
 *
 * Commands:
 *   node memory-system/scripts/memory-ctl.mjs start [--storage embedded|postgres] [--db-path <path>] [--host 127.0.0.1] [--port 8787] [--profile api_gemini_balanced_local_light|api_deepseek_local_06b] [--check-only]
 *   node memory-system/scripts/memory-ctl.mjs doctor [--profile api_gemini_balanced_local_light|api_deepseek_local_06b]
 *   node memory-system/scripts/memory-ctl.mjs verify-math
 *   node memory-system/scripts/memory-ctl.mjs verify-integration [vitest args...]
 *   node memory-system/scripts/memory-ctl.mjs verify-lifecycle [--pipeline-url http://127.0.0.1:8787] [--categories ...]
 *   node memory-system/scripts/memory-ctl.mjs run-bench --split <split> [--suite zh_heldout] [--conditions baselines] ...
 *   node memory-system/scripts/memory-ctl.mjs run-ablation --split <split> [--suite zh_heldout] ...
 *   node memory-system/scripts/memory-ctl.mjs report
 *   node memory-system/scripts/memory-ctl.mjs check-coverage [--mode=structural|--mode=full] [--lifecycle-report FILE --postgres-soak-report FILE]
 *
 * Pure ESM Node.js (macOS/Linux/Windows); never prints secrets or API keys.
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const WORKTREE_ROOT = resolve(SCRIPT_DIR, '..', '..')

const SUPPORTED_COMMANDS = [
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

function readFlag(argv, name) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === `--${name}`) return argv[i + 1]
    if (arg && arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3)
  }
  return undefined
}

function hasFlag(argv, name) {
  return argv.some(arg => arg === `--${name}` || arg.startsWith(`--${name}=`))
}

function resolvePythonBin() {
  const probe = spawnSync('python3.12', ['--version'], { cwd: WORKTREE_ROOT, encoding: 'utf8' })
  return probe.status === 0 ? 'python3.12' : 'python3'
}

function runInherited(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: options.cwd ?? WORKTREE_ROOT,
    stdio: 'inherit',
    env: options.env ?? process.env,
  })
  return res.status ?? 1
}

function checkTcpPort(host, port, timeoutMs = 1500) {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port })
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolvePromise(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

async function checkHttpHealth(url, timeoutMs = 3000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const resp = await fetch(url, { signal: ctrl.signal })
    const body = await resp.json().catch(() => null)
    return { ok: resp.ok, status: resp.status, body }
  } catch {
    return { ok: false, status: 0, body: null }
  } finally {
    clearTimeout(timer)
  }
}

async function waitFor(predicate, maxWaitMs, intervalMs = 500) {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return false
}

async function ensurePostgresRunning() {
  const pgHost = process.env.MEMORY_PG_HOST ?? '127.0.0.1'
  const pgPort = Number(process.env.MEMORY_PG_PORT ?? '5439')
  if (await checkTcpPort(pgHost, pgPort)) {
    return { ok: true, host: pgHost, port: pgPort, started: false }
  }
  const composeFile = resolve(WORKTREE_ROOT, 'memory-system/infra/docker-compose.yml')
  if (!existsSync(composeFile)) {
    return { ok: false, host: pgHost, port: pgPort, started: false, error: 'docker-compose.yml not found' }
  }
  console.log(`[memory-ctl] PostgreSQL not reachable on ${pgHost}:${pgPort}; starting ParadeDB PG17 via docker compose...`)
  const code = runInherited('docker', ['compose', '-f', composeFile, 'up', '-d'])
  if (code !== 0) {
    return { ok: false, host: pgHost, port: pgPort, started: false, error: `docker compose exited with ${code}` }
  }
  const ready = await waitFor(() => checkTcpPort(pgHost, pgPort), 30_000, 1000)
  return { ok: ready, host: pgHost, port: pgPort, started: true, error: ready ? undefined : 'timed out waiting for PG17' }
}

async function ensureModelWorkerRunning() {
  const workerBase = (process.env.LOCAL_MODEL_WORKER_URL ?? 'http://127.0.0.1:8765').replace(/\/$/u, '')
  const initial = await checkHttpHealth(`${workerBase}/internal/health`, 2500)
  if (initial.ok) {
    return { ok: true, url: workerBase, started: false }
  }
  const workerDir = resolve(WORKTREE_ROOT, 'memory-system/model-worker')
  if (!existsSync(workerDir)) {
    return { ok: false, url: workerBase, started: false, error: 'memory-system/model-worker directory not found' }
  }
  console.log(`[memory-ctl] Local <=3B model worker not reachable on ${workerBase}; starting via uv...`)
  const child = spawn('uv', ['run', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', '8765'], {
    cwd: workerDir,
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  const ready = await waitFor(async () => (await checkHttpHealth(`${workerBase}/internal/health`, 2500)).ok, 60_000, 1500)
  return { ok: ready, url: workerBase, started: true, error: ready ? undefined : 'timed out waiting for local worker' }
}

function buildLiveServerRunnerCode() {
  return [
    '(async () => {',
    "  const { startLiveMemoryServer } = await import('./packages/experimental/memory-pipeline/src/live-server.ts');",
    '  const host = process.env.MEMORY_API_HOST || "127.0.0.1";',
    '  const port = Number(process.env.MEMORY_API_PORT || "8787");',
    '  const storageMode = process.env.MEMORY_STORAGE_MODE === "embedded" ? "embedded" : "postgres";',
    '  const embeddedDbPath = process.env.MEMORY_EMBEDDED_DB_PATH || undefined;',
    '  const profile = process.env.MEMORY_API_PROFILE || "api_gemini_balanced_local_light";',
    '  const checkOnly = process.env.MEMORY_API_CHECK_ONLY === "1";',
    '  const live = await startLiveMemoryServer({ host, port, storageMode, embeddedDbPath, profile });',
    '  const healthResp = await fetch(`${live.url}/v1/health/ready`);',
    '  const healthBody = await healthResp.json();',
    '  console.log(JSON.stringify({ event: "orsus_memory_api_ready", url: live.url, storageMode, profile, health: healthBody }));',
    '  if (checkOnly) { await live.close(); process.exit(healthResp.ok ? 0 : 1); }',
    '  const shutdown = async () => { await live.close(); process.exit(0); };',
    '  process.on("SIGINT", () => { void shutdown(); });',
    '  process.on("SIGTERM", () => { void shutdown(); });',
    '})().catch((err) => {',
    '  console.error("[memory-ctl] Live server error:", err instanceof Error ? err.message : String(err));',
    '  process.exit(1);',
    '});',
  ].join('\n')
}

async function startCommand(rest) {
  const host = readFlag(rest, 'host') ?? process.env.MEMORY_API_HOST ?? '127.0.0.1'
  const port = readFlag(rest, 'port') ?? process.env.MEMORY_API_PORT ?? '8787'
  const storageMode = readFlag(rest, 'storage') ?? process.env.MEMORY_STORAGE_MODE ?? 'postgres'
  const dbPath = readFlag(rest, 'db-path') ?? process.env.MEMORY_EMBEDDED_DB_PATH ?? ''
  const profile = readFlag(rest, 'profile') ?? process.env.MEMORY_API_PROFILE ?? 'api_gemini_balanced_local_light'
  const checkOnly = hasFlag(rest, 'check-only')

  if (storageMode !== 'embedded' && storageMode !== 'postgres') {
    console.error(`[memory-ctl] Invalid --storage "${storageMode}"; expected "embedded" or "postgres".`)
    return 2
  }

  if (storageMode === 'postgres') {
    const pg = await ensurePostgresRunning()
    if (!pg.ok) {
      console.error(`[memory-ctl] PostgreSQL unavailable on ${pg.host}:${pg.port}: ${pg.error ?? 'connection refused'}`)
      return 1
    }
  }
  const worker = await ensureModelWorkerRunning()
  if (!worker.ok) {
    console.warn(`[memory-ctl] WARNING: Local <=3B model worker unavailable on ${worker.url} (${worker.error ?? 'down'}); continuing in degraded BM25 mode.`)
  }

  return runInherited('pnpm', ['exec', 'tsx', '-e', buildLiveServerRunnerCode()], {
    env: {
      ...process.env,
      MEMORY_API_HOST: host,
      MEMORY_API_PORT: String(port),
      MEMORY_STORAGE_MODE: storageMode,
      ...(dbPath ? { MEMORY_EMBEDDED_DB_PATH: dbPath } : {}),
      MEMORY_API_PROFILE: profile,
      MEMORY_API_CHECK_ONLY: checkOnly ? '1' : '0',
    },
  })
}

async function doctorCommand(rest) {
  const pgHost = process.env.MEMORY_PG_HOST ?? '127.0.0.1'
  const pgPort = Number(process.env.MEMORY_PG_PORT ?? '5439')
  const pgReachable = await checkTcpPort(pgHost, pgPort)
  const storageMode = readFlag(rest, 'storage') ?? process.env.MEMORY_STORAGE_MODE ?? 'postgres'
  const apiUrl = (readFlag(rest, 'pipeline-url') ?? `http://127.0.0.1:${process.env.MEMORY_API_PORT ?? '8787'}`).replace(/\/$/u, '')
  const apiHealth = await checkHttpHealth(`${apiUrl}/v1/health/ready`, 2500)
  console.log(JSON.stringify({
    product: 'orsus',
    storage_mode: storageMode,
    postgres: { host: pgHost, port: pgPort, reachable: pgReachable },
    http_api: { url: apiUrl, reachable: apiHealth.ok, status: apiHealth.status },
  }, null, 2))

  const forwarded = []
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === '--pipeline-url' || arg === '--storage') {
      i += 1
      continue
    }
    if (arg.startsWith('--pipeline-url=') || arg.startsWith('--storage=')) continue
    forwarded.push(arg)
  }

  const doctorScript = resolve(WORKTREE_ROOT, 'memory-system/model-worker/scripts/run_doctor.ts')
  const doctorArgs = hasFlag(forwarded, 'profile')
    ? ['exec', 'tsx', doctorScript, ...forwarded]
    : ['exec', 'tsx', doctorScript, '--profile', 'api_gemini_balanced_local_light', ...forwarded]
  const code = runInherited('pnpm', doctorArgs)
  return (storageMode === 'embedded' || pgReachable) && code === 0 ? 0 : 1
}

async function verifyMathCommand() {
  const vitestCode = runInherited('pnpm', ['exec', 'vitest', 'run', 'packages/experimental/memory-math/tests'])
  const pyBin = resolvePythonBin()
  const oracleScript = resolve(WORKTREE_ROOT, 'memory-system/oracles/verify_math_oracles.py')
  const pyCode = existsSync(oracleScript) ? runInherited(pyBin, [oracleScript]) : 0
  return vitestCode === 0 && pyCode === 0 ? 0 : 1
}

async function verifyIntegrationCommand(rest) {
  return runInherited('pnpm', [
    'exec',
    'vitest',
    'run',
    'packages/experimental/memory-embedded/tests',
    'packages/experimental/memory-pg/tests',
    'packages/experimental/memory-pipeline/tests',
    ...rest,
  ])
}

async function withLiveServerIfNeeded(explicitUrl, fn) {
  const targetUrl = (explicitUrl ?? `http://127.0.0.1:${process.env.MEMORY_API_PORT ?? '8787'}`).replace(/\/$/u, '')
  const existing = await checkHttpHealth(`${targetUrl}/v1/health/ready`, 2000)
  if (existing.ok) {
    return fn(targetUrl)
  }
  if (explicitUrl !== undefined) {
    console.error(`[memory-ctl] Specified --pipeline-url ${explicitUrl} is not reachable.`)
    return 1
  }
  const storageMode = process.env.MEMORY_STORAGE_MODE === 'embedded' ? 'embedded' : 'postgres'
  if (storageMode === 'postgres') {
    const pg = await ensurePostgresRunning()
    if (!pg.ok) {
      console.error(`[memory-ctl] Cannot auto-start live server: PostgreSQL unavailable (${pg.error ?? 'down'}).`)
      return 1
    }
  }
  const ephemeralPort = '18787'
  const ephemeralUrl = `http://127.0.0.1:${ephemeralPort}`
  const autoProfile = process.env.MEMORY_API_PROFILE ?? 'api_gemini_balanced_local_light'
  console.log(`[memory-ctl] Auto-starting temporary live HTTP server (${storageMode}, profile=${autoProfile}) on ${ephemeralUrl}...`)
  const child = spawn('pnpm', ['exec', 'tsx', '-e', buildLiveServerRunnerCode()], {
    cwd: WORKTREE_ROOT,
    env: {
      ...process.env,
      MEMORY_API_HOST: '127.0.0.1',
      MEMORY_API_PORT: ephemeralPort,
      MEMORY_STORAGE_MODE: storageMode,
      MEMORY_API_PROFILE: autoProfile,
      MEMORY_API_CHECK_ONLY: '0',
    },
    stdio: 'ignore',
  })
  try {
    const ready = await waitFor(async () => (await checkHttpHealth(`${ephemeralUrl}/v1/health/ready`, 2000)).ok, 30_000, 500)
    if (!ready) {
      console.error('[memory-ctl] Timed out waiting for temporary live HTTP server.')
      return 1
    }
    return await fn(ephemeralUrl)
  } finally {
    child.kill('SIGTERM')
  }
}

async function verifyLifecycleCommand(rest) {
  const skipVitest = hasFlag(rest, 'skip-vitest')
  const forwarded = rest.filter(a => a !== '--skip-vitest')
  const vitestCode = skipVitest
    ? 0
    : runInherited('pnpm', ['exec', 'vitest', 'run', 'packages/experimental/memory-pipeline/tests/lifecycle-and-api.spec.ts'])
  if (vitestCode !== 0) return vitestCode

  const explicitUrl = readFlag(forwarded, 'pipeline-url')
  const tsLifecycleRunner = resolve(WORKTREE_ROOT, 'memory-system/eval/runner/run_live_lifecycle.ts')
  if (explicitUrl === undefined && existsSync(tsLifecycleRunner)) {
    return runInherited('pnpm', ['exec', 'tsx', tsLifecycleRunner, ...forwarded])
  }

  const runner = resolve(WORKTREE_ROOT, 'memory-system/eval/runner/lifecycle_runner.py')
  if (!existsSync(runner)) {
    console.error(`[memory-ctl] Lifecycle runner not found at ${runner}`)
    return 1
  }
  const pyBin = resolvePythonBin()
  return withLiveServerIfNeeded(explicitUrl, (pipelineUrl) => {
    const args = hasFlag(forwarded, 'pipeline-url')
      ? [runner, ...forwarded]
      : [runner, '--pipeline-url', pipelineUrl, ...forwarded]
    return runInherited(pyBin, args)
  })
}

async function runEvalCommand(kind, rest) {
  const split = readFlag(rest, 'split')
  if (!split) {
    console.error('[memory-ctl] Pass --split before starting an evaluation.')
    return 2
  }
  const hasFreeze = Boolean(readFlag(rest, 'plan-freeze'))
  const allowUnfrozen = hasFlag(rest, 'allow-unfrozen-pilot')
  if (split === 'held_out_test' ? !hasFreeze || allowUnfrozen : hasFreeze || !allowUnfrozen) {
    console.error('[memory-ctl] Use --plan-freeze for held_out_test and --allow-unfrozen-pilot for pilot or validation.')
    return 2
  }
  const runner = resolve(WORKTREE_ROOT, 'memory-system/eval/runner/eval_runner.py')
  if (!existsSync(runner)) {
    console.error(`[memory-ctl] Evaluation runner not found at ${runner}`)
    return 1
  }
  const pyBin = resolvePythonBin()
  const defaultConditions = kind === 'run-ablation' ? 'ablations' : 'baselines'
  const hasBridgeUrl = hasFlag(rest, 'bridge-url')
  const explicitUrl = readFlag(rest, 'pipeline-url')
  if (hasBridgeUrl) {
    const args = [
      runner,
      ...(hasFlag(rest, 'suite') ? [] : ['--suite', 'zh_heldout']),
      ...(hasFlag(rest, 'conditions') ? [] : ['--conditions', defaultConditions]),
      ...rest,
    ]
    return runInherited(pyBin, args)
  }
  return withLiveServerIfNeeded(explicitUrl, (pipelineUrl) => {
    const args = [
      runner,
      ...(hasFlag(rest, 'suite') ? [] : ['--suite', 'zh_heldout']),
      ...(hasFlag(rest, 'conditions') ? [] : ['--conditions', defaultConditions]),
      ...(hasFlag(rest, 'pipeline-url') ? [] : ['--pipeline-url', pipelineUrl]),
      ...rest,
    ]
    return runInherited(pyBin, args)
  })
}

async function reportCommand() {
  const pyBin = resolvePythonBin()
  const generator = resolve(WORKTREE_ROOT, 'memory-system/eval/runner/report_generator.py')
  if (existsSync(generator)) {
    const code = runInherited(pyBin, [generator])
    if (code !== 0) return code
  }
  const progressPath = resolve(WORKTREE_ROOT, 'memory-system/progress.json')
  const reportPath = resolve(WORKTREE_ROOT, 'memory-system/reports/final_evaluation_report.md')
  const summary = {
    report_path: existsSync(reportPath) ? 'memory-system/reports/final_evaluation_report.md' : null,
    progress: existsSync(progressPath) ? JSON.parse(readFileSync(progressPath, 'utf8')).three_axis_status ?? null : null,
  }
  console.log(JSON.stringify(summary, null, 2))
  return 0
}

async function checkCoverageCommand(rest) {
  const pyBin = resolvePythonBin()
  const script = resolve(WORKTREE_ROOT, 'memory-system/scripts/extract_and_verify_ledgers.py')
  if (!existsSync(script)) {
    console.error(`[memory-ctl] Spec ledger verifier not found at ${script}`)
    return 1
  }
  const mode = readFlag(rest, 'mode') ?? 'structural'
  const ledgerArgs = [script, '--check', `--mode=${mode}`]
  for (const name of ['lifecycle-report', 'postgres-soak-report']) {
    if (!hasFlag(rest, name)) continue
    const path = readFlag(rest, name)
    if (!path || path.startsWith('--')) {
      console.error(`Supply an evidence file after --${name}`)
      return 1
    }
    ledgerArgs.push(`--${name}`, path)
  }
  const ledgerCode = runInherited(pyBin, ledgerArgs)
  if (ledgerCode !== 0) return ledgerCode
  if (mode === 'full') {
    const hardcodingGate = resolve(WORKTREE_ROOT, 'memory-system/scripts/check_no_hardcoding.py')
    if (!existsSync(hardcodingGate)) {
      console.error(`[memory-ctl] No-hardcoding gate not found at ${hardcodingGate}`)
      return 1
    }
    return runInherited(pyBin, [hardcodingGate, '--check'])
  }
  return 0
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || !SUPPORTED_COMMANDS.includes(command)) {
    console.error(`Usage: node memory-system/scripts/memory-ctl.mjs <${SUPPORTED_COMMANDS.join('|')}> [options]`)
    process.exit(2)
  }

  let exitCode = 0
  if (command === 'start') exitCode = await startCommand(rest)
  else if (command === 'doctor') exitCode = await doctorCommand(rest)
  else if (command === 'verify-math') exitCode = await verifyMathCommand()
  else if (command === 'verify-integration') exitCode = await verifyIntegrationCommand(rest)
  else if (command === 'verify-lifecycle') exitCode = await verifyLifecycleCommand(rest)
  else if (command === 'run-bench') exitCode = await runEvalCommand('run-bench', rest)
  else if (command === 'run-ablation') exitCode = await runEvalCommand('run-ablation', rest)
  else if (command === 'report') exitCode = await reportCommand()
  else if (command === 'check-coverage') exitCode = await checkCoverageCommand(rest)

  process.exit(exitCode)
}

main().catch((err) => {
  console.error('[memory-ctl] Fatal error:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
