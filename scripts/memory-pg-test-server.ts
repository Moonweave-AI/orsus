/**
 * Start or stop the disposable PostgreSQL server that the memory PostgreSQL test suites require.
 *
 * `start` runs the image and server options of the `postgres` service in `memory-system/infra/docker-compose.yml`
 * in a new container labelled {@link MEMORY_PG_TEST_LABEL}, publishes it on an ephemeral `127.0.0.1` port with no
 * named volume, waits until the init script's roles accept TCP connections, and prints `MEMORY_PG_HOST`,
 * `MEMORY_PG_PORT` and `MEMORY_PG_CONTAINER`. With `--github-env` it also appends them to `$GITHUB_ENV`.
 * `stop <container>` stops a container that carries the label; Docker then removes it and its anonymous volume.
 * The suites verify the label and the published port before connecting (`memory-pg/tests/helpers/pg-test-env.ts`).
 */

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'

/** Docker label that marks a container as a disposable memory PostgreSQL test server. */
export const MEMORY_PG_TEST_LABEL = { key: 'orsus.memory-pg.purpose', value: 'test' } as const

const root = resolve(import.meta.dirname, '..')
const composeFile = resolve(root, 'memory-system/infra/docker-compose.yml')
const initDirectory = resolve(root, 'memory-system/infra/init')

/** Image and server arguments read from the compose `postgres` service. */
export interface TestServerSpec {
  readonly image: string
  readonly command: readonly string[]
  readonly database: string
}

/** Connection settings a started test server exports to the suites. */
export interface TestServerEnv {
  readonly MEMORY_PG_HOST: string
  readonly MEMORY_PG_PORT: string
  readonly MEMORY_PG_CONTAINER: string
}

/** Runs one Docker command and returns its standard output. */
export type DockerRunner = (args: readonly string[]) => string

const runDocker: DockerRunner = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * Read the test server's image and arguments from the compose file so tests and development use one server definition.
 * @param composeText - Contents of `memory-system/infra/docker-compose.yml`.
 * @returns Image, server arguments and database name of the `postgres` service.
 */
export function readTestServerSpec(composeText: string): TestServerSpec {
  const compose = yaml.load(composeText) as { services?: { postgres?: { image?: unknown; command?: unknown } } }
  const service = compose.services?.postgres
  if (typeof service?.image !== 'string' || !Array.isArray(service.command) || !service.command.every(item => typeof item === 'string')) {
    throw new Error(`${composeFile}: services.postgres needs a string image and a string-list command`)
  }
  return { image: service.image, command: service.command, database: 'agent_memory' }
}

/**
 * Build the `docker run` arguments for a disposable, labelled test server.
 * @param spec - Server definition from {@link readTestServerSpec}.
 * @param name - Container name.
 * @returns Arguments after `docker`.
 */
export function testServerRunArgs(spec: TestServerSpec, name: string): string[] {
  return [
    'run', '--detach', '--rm', '--name', name,
    '--label', `${MEMORY_PG_TEST_LABEL.key}=${MEMORY_PG_TEST_LABEL.value}`,
    '--env', 'POSTGRES_USER=postgres', '--env', 'POSTGRES_PASSWORD=memory_postgres_dev',
    '--env', `POSTGRES_DB=${spec.database}`, '--env', 'TZ=UTC',
    '--publish', '127.0.0.1::5432',
    '--volume', `${initDirectory}:/docker-entrypoint-initdb.d:ro`,
    spec.image, ...spec.command,
  ]
}

/**
 * Start a test server and wait until its roles accept TCP connections.
 * @param docker - Docker command runner.
 * @param wait - Delay between readiness probes.
 * @param attempts - Readiness probes before the start fails.
 * @returns The variables the suites read.
 */
export async function startTestServer(
  docker: DockerRunner = runDocker,
  wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms) }),
  attempts = 120,
): Promise<TestServerEnv> {
  const spec = readTestServerSpec(readFileSync(composeFile, 'utf8'))
  const name = `orsus-memory-pg-test-${randomBytes(4).toString('hex')}`
  docker(testServerRunArgs(spec, name))
  const published = docker(['port', name, '5432/tcp']).trim().split('\n')[0] ?? ''
  const port = /^127\.0\.0\.1:(\d+)$/u.exec(published)?.[1]
  if (port === undefined) {
    docker(['stop', name])
    throw new Error(`docker port ${name}: expected 127.0.0.1:<port>, got ${JSON.stringify(published)}`)
  }
  const probe = ['exec', name, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', spec.database, '-tAc', "SELECT count(*) FROM pg_roles WHERE rolname IN ('memory_app', 'memory_migrator')"]
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      if (docker(probe).trim() === '2') return { MEMORY_PG_HOST: '127.0.0.1', MEMORY_PG_PORT: port, MEMORY_PG_CONTAINER: name }
    } catch {
      // The server refuses TCP connections until the entrypoint has run the init script and restarted it.
    }
    await wait(500)
  }
  docker(['stop', name])
  throw new Error(`${name} did not accept connections with the memory roles after ${String(attempts)} probes`)
}

/**
 * Stop a labelled test server; refuses any container without {@link MEMORY_PG_TEST_LABEL}.
 * @param name - Container name printed by `start`.
 * @param docker - Docker command runner.
 */
export function stopTestServer(name: string, docker: DockerRunner = runDocker): void {
  const label = docker(['inspect', '--format', `{{index .Config.Labels "${MEMORY_PG_TEST_LABEL.key}"}}`, name]).trim()
  if (label !== MEMORY_PG_TEST_LABEL.value) {
    throw new Error(`${name} is not a memory PostgreSQL test server (label ${MEMORY_PG_TEST_LABEL.key}=${JSON.stringify(label)}); not stopping it`)
  }
  docker(['stop', name])
}

/**
 * Format the server variables as `NAME=value` lines.
 * @param env - Variables returned by {@link startTestServer}.
 * @returns One line per variable, newline-terminated.
 */
export function formatTestServerEnv(env: TestServerEnv): string {
  return Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join('')
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv
  if (command === 'start' && rest.every(arg => arg === '--github-env')) {
    const lines = formatTestServerEnv(await startTestServer())
    process.stdout.write(lines)
    if (rest.length > 0) {
      const target = process.env.GITHUB_ENV
      if (target === undefined || target === '') throw new Error('--github-env needs GITHUB_ENV')
      appendFileSync(target, lines)
    }
    return
  }
  const [container] = rest
  if (command === 'stop' && rest.length === 1 && container !== undefined) {
    stopTestServer(container)
    return
  }
  throw new Error('usage: memory-pg-test-server start [--github-env] | stop <container>')
}

const scriptPath = fileURLToPath(import.meta.url)
if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`memory-pg-test-server: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
