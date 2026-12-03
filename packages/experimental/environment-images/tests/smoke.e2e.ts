/**
 * Opt-in image smoke test. It needs a Docker-compatible runtime (`docker` or `podman`, or the command in
 * DSH_IMAGE_SMOKE_RUNTIME) and a built catalog. Without either it skips and says why. It runs every tool of
 * each catalog image (including the tools of its catalog parents), then prints one `IMAGE_MEASUREMENT` JSON
 * line per image with the start time and idle memory that the package README records.
 */
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { IMAGES_DIR, shippedRecipes } from './support.ts'
import { IMAGE_NAMES, loadCatalog, type ImageName, type ImageTool } from '../src/index.ts'

const run = promisify(execFile)
const IDLE_SETTLE_MS = 5_000
const MIB = 1024 * 1024

function findRuntime(): string | undefined {
  const candidates = process.env.DSH_IMAGE_SMOKE_RUNTIME === undefined ? ['docker', 'podman'] : [process.env.DSH_IMAGE_SMOKE_RUNTIME]
  return candidates.find(command => spawnSync(command, ['version'], { stdio: 'ignore', timeout: 10_000 }).status === 0)
}

const runtime = findRuntime()
const catalog = loadCatalog(`${IMAGES_DIR}images.json`)
const recipes = shippedRecipes()

/** Tools of an image plus those of every catalog parent, outermost image last. */
function toolsOf(name: ImageName): ImageTool[] {
  const { recipe } = recipes[name]
  const parents = recipe.inputs.flatMap(input => (input.source.kind === 'catalog' ? toolsOf(input.source.name) : []))
  return [...parents, ...recipe.tools]
}

if (runtime === undefined) {
  console.warn('image smoke test skipped: no container runtime (docker or podman) answered `version`')
} else if (catalog.images.length === 0) {
  console.warn('image smoke test skipped: images.json lists no built image; run images/build.sh first')
}

describe.skipIf(runtime === undefined || catalog.images.length === 0)('built images', () => {
  const entries = IMAGE_NAMES.flatMap(name => catalog.images.filter(entry => entry.name === name))

  it.each(entries.map(entry => [entry.name, entry.ref] as const))('%s starts, runs every tool, and reports its idle memory', async (name, ref) => {
    const started = performance.now()
    const { stdout } = await run(runtime!, ['run', '-d', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/agent', '--tmpfs', '/cache', ref], { timeout: 120_000 })
    const id = stdout.trim()
    try {
      await run(runtime!, ['exec', id, 'true'], { timeout: 30_000 })
      const startMs = Math.round(performance.now() - started)
      for (const tool of toolsOf(name)) {
        await expect(run(runtime!, ['exec', id, ...tool.argv], { timeout: 60_000 }), `tool ${tool.name} of ${name}`).resolves.toBeDefined()
      }
      await new Promise(resolve => setTimeout(resolve, IDLE_SETTLE_MS))
      const memory = await run(runtime!, ['exec', id, 'cat', '/sys/fs/cgroup/memory.current'], { timeout: 30_000 })
      const idleMiB = Math.round(Number(memory.stdout.trim()) / MIB)
      console.info(`IMAGE_MEASUREMENT ${JSON.stringify({ image: name, startMs, idleMiB, settleMs: IDLE_SETTLE_MS })}`)
      expect(Number.isFinite(idleMiB)).toBe(true)
    } finally {
      await run(runtime!, ['rm', '-f', id], { timeout: 60_000 })
    }
  }, 300_000)
})
