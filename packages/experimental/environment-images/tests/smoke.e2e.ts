/**
 * Opt-in image smoke test. It needs a Docker-compatible runtime (`docker` or `podman`, or the command in
 * ORSUS_IMAGE_SMOKE_RUNTIME), a built catalog, and `ORSUS_ENV_IMAGE_REGISTRY`, the registry prefix that serves the catalog
 * images (for example `localhost:5001`), or ORSUS_IMAGE_SMOKE_LOCAL=1 to test existing <repository>:local images.
 * Without them it skips and says why. For each catalog image it starts a
 * container with the isolation settings of the Docker provider, runs every tool of the image and its catalog parents,
 * starts every lazy service, checks its settle time and the VNC/CDP connections, drives the egress relay end to end
 * over container loopback, and prints one `IMAGE_MEASUREMENT` JSON line with the numbers that the package README records.
 */
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { IMAGES_DIR, serviceProcessName, shippedRecipes } from './support.ts'
import { IMAGE_NAMES, loadCatalog, type ImageName, type ImageTool } from '../src/index.ts'

const run = promisify(execFile)
const IDLE_SETTLE_MS = 5_000
const POLL_MS = 100
const MIB = 1024 * 1024

// The relay copies container loopback TCP to a Unix socket; the script plays the Host side of that socket.
const RELAY_SCRIPT = `
const { createServer, connect } = require('node:net')
const { spawn } = require('node:child_process')
const upstream = createServer(socket => { socket.on('data', chunk => socket.end('echo:' + chunk)) })
upstream.listen('/tmp/relay-upstream.sock', () => {
  const relay = spawn('node', ['/opt/orsus/egress-relay.mjs', 'tcp:18080=/tmp/relay-upstream.sock'], { stdio: 'ignore' })
  const attempt = (left) => {
    const client = connect(18080, '127.0.0.1')
    let reply = ''
    client.on('connect', () => client.write('ping'))
    client.on('data', chunk => { reply += chunk })
    client.on('close', () => {
      if (reply === 'echo:ping') { relay.kill(); upstream.close(); process.exit(0) }
      if (left === 0) { relay.kill(); process.exit(1) }
      setTimeout(() => attempt(left - 1), 200)
    })
    client.on('error', () => undefined)
  }
  setTimeout(() => attempt(20), 300)
})
`

function findRuntime(): string | undefined {
  const candidates = process.env.ORSUS_IMAGE_SMOKE_RUNTIME === undefined ? ['docker', 'podman'] : [process.env.ORSUS_IMAGE_SMOKE_RUNTIME]
  return candidates.find(command => spawnSync(command, ['version'], { stdio: 'ignore', timeout: 10_000 }).status === 0)
}

const runtime = findRuntime()
const registry = process.env.ORSUS_ENV_IMAGE_REGISTRY
const localImages = process.env.ORSUS_IMAGE_SMOKE_LOCAL === '1'
const catalog = loadCatalog(`${IMAGES_DIR}images.json`)
const recipes = shippedRecipes()

/** Tools of an image plus those of every catalog parent, outermost image last. */
function toolsOf(name: ImageName): ImageTool[] {
  const { recipe } = recipes[name]
  const parents = recipe.inputs.flatMap(input => (input.source.kind === 'catalog' ? toolsOf(input.source.name) : []))
  return [...parents, ...recipe.tools]
}

const skipReason = runtime === undefined
  ? 'no container runtime (docker or podman) answered `version`'
  : catalog.images.length === 0
    ? 'images.json lists no built image; run images/build.sh first'
    : registry === undefined && !localImages
      ? 'ORSUS_ENV_IMAGE_REGISTRY is not set to the registry that serves the catalog images'
      : undefined
if (skipReason !== undefined) console.warn(`image smoke test skipped: ${skipReason}`)

describe.skipIf(skipReason !== undefined)('built images', () => {
  const entries = IMAGE_NAMES.flatMap(name => catalog.images.filter(entry => entry.name === name))

  it.each(entries.map(entry => [entry.name, localImages ? `${recipes[entry.name].recipe.repository}:local` : `${registry}/${entry.ref}`] as const))('%s starts, runs every tool and service, relays, and reports its idle memory', async (name, ref) => {
    const exec = (id: string, argv: readonly string[], timeout = 60_000) => run(runtime!, ['exec', id, ...argv], { timeout })
    const alive = (id: string, process: string) => exec(id, ['pgrep', '-x', process]).then(() => true, () => false)
    const started = performance.now()
    const { stdout } = await run(runtime!, [
      'run', '-d', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--tmpfs', '/tmp:rw,nosuid,nodev,uid=1000,gid=1000', '--tmpfs', '/workspace:rw,nosuid,nodev,uid=1000,gid=1000', '--tmpfs', '/cache:rw,nosuid,nodev,uid=1000,gid=1000',
      ref,
    ], { timeout: 300_000 })
    const id = stdout.trim()
    try {
      await exec(id, ['true'], 30_000)
      const startMs = Math.round(performance.now() - started)
      for (const tool of toolsOf(name)) {
        await expect(exec(id, tool.argv), `tool ${tool.name} of ${name}`).resolves.toBeDefined()
      }
      await expect(exec(id, ['node', '-e', RELAY_SCRIPT], 30_000), `egress relay of ${name}`).resolves.toBeDefined()

      await new Promise(resolve => setTimeout(resolve, IDLE_SETTLE_MS))
      const memoryMiB = async () => Math.round(Number((await exec(id, ['cat', '/sys/fs/cgroup/memory.current'], 30_000)).stdout.trim()) / MIB)
      const idleMiB = await memoryMiB()

      const lazyMs: Record<string, number> = {}
      for (const service of recipes[name].recipe.lazyServices) {
        const begun = performance.now()
        await run(runtime!, ['exec', '-d', id, ...service.argv], { timeout: 30_000 })
        const process = serviceProcessName(service.argv)
        while (!(await alive(id, process))) {
          if (performance.now() - begun > 30_000) throw new Error(`lazy service ${service.name} of ${name} did not start`)
          await new Promise(resolve => setTimeout(resolve, POLL_MS))
        }
        lazyMs[service.name] = Math.round(performance.now() - begun)
        await new Promise(resolve => setTimeout(resolve, service.settleMs))
        expect(await alive(id, process), `lazy service ${service.name} of ${name} stays alive past ${service.settleMs} ms`).toBe(true)
      }
      if ('browser' in lazyMs) {
        const cdp = await exec(id, ['node', '-e', "fetch('http://127.0.0.1:9222/json/version').then(r=>r.json()).then(v=>{if(!v.webSocketDebuggerUrl)process.exit(1);console.log(v.Browser)}).catch(()=>process.exit(1))"])
        expect(cdp.stdout).toMatch(/Chrom(?:e|ium)\//)
      }
      if ('vnc' in lazyMs) {
        const vnc = await exec(id, ['node', '-e', "const s=require('net').connect(5900,'127.0.0.1');s.once('data',b=>{console.log(b.toString().trim());s.destroy()});s.once('error',()=>process.exit(1));s.setTimeout(5000,()=>process.exit(1))"])
        expect(vnc.stdout).toBe('RFB 003.008\n')
      }

      const servicesMiB = Object.keys(lazyMs).length === 0 ? undefined : await memoryMiB()
      process.stderr.write(`IMAGE_MEASUREMENT ${JSON.stringify({ image: name, startMs, lazyMs, idleMiB, servicesMiB, settleMs: IDLE_SETTLE_MS })}\n`)
      expect(Number.isFinite(idleMiB)).toBe(true)
    } finally {
      await run(runtime!, ['rm', '-f', id], { timeout: 60_000 })
    }
  }, 600_000)
})
