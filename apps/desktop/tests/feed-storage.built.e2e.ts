/** Exercise the built feed storage probe in real Electron with no provider network access. */
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

it.skipIf(!hasDisplay)('retains the same opaque account scope after an Electron restart', { retry: 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'orsus-feed-storage-'))
  try {
    const built = fileURLToPath(new URL('../lib/types/feed-storage.js', import.meta.url))
    if (!existsSync(built)) throw new Error('Build desktop artifacts before running the feed storage smoke')
    const fixture = fileURLToPath(new URL('./fixtures/feed-storage-smoke.mjs', import.meta.url))
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const identities: string[] = []
    for (const phase of ['seed', 'restart']) {
      const result = await execa(executable, [fixture, built, root, phase], {
        env: { ELECTRON_RUN_AS_NODE: undefined },
        timeout: 20_000, forceKillAfterDelay: 3000, reject: false,
      })
      expect(result.exitCode, result.stderr).toBe(0)
      const match = /^FEED_STORAGE_IDENTITY ([a-f0-9]{64})$/m.exec(result.stdout)
      if (!match?.[1]) throw new Error('Missing opaque feed storage identity')
      identities.push(match[1])
    }
    expect(identities[0]).toBe(identities[1])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
