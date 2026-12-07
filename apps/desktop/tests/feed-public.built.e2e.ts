/** Opt-in public reads through compiled Desktop guests, workers, and retained item operations. */
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'

const require = createRequire(import.meta.url)
const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
const cases = [
  { name: 'We Work Remotely', flow: 'F4', query: 'engineer' },
  { name: 'Reuters', flow: 'F4', summaryAccepted: true, checkAutomatic: true },
  { name: 'CNBC', flow: 'F4', summaryAccepted: true, checkAutomatic: true },
  { name: 'Science Magazine', flow: 'F4', summaryAccepted: true, checkAutomatic: true },
  { name: 'The Wall Street Journal', flow: 'F4', summaryAccepted: true, checkAutomatic: true, rankLabel: 'Most Popular · Opinion' },
  { name: 'VentureBeat', flow: 'F5', input: 'https://venturebeat.com/author/shubham-sharma' },
] as const

it.skipIf(process.env.DSH_TEST_PUBLIC_FEEDS !== '1' || !hasDisplay)
  .each(cases)('reads, searches, and opens public $name items in isolated Desktop guests', async (selection) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-feed-public-'))
    try {
      const built = fileURLToPath(new URL('../lib/types/feed-browser.js', import.meta.url))
      if (!existsSync(built)) throw new Error('Build Desktop artifacts before running public browser reads')
      const fixture = fileURLToPath(new URL('./fixtures/feed-public-smoke.mjs', import.meta.url))
      const executable: unknown = require('electron')
      if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
      const source = feedCatalog.find(item => item.name === selection.name)
      if (!source) throw new Error(`Missing catalog source: ${selection.name}`)
      const result = await execa(executable, [fixture, built, root, JSON.stringify({ ...selection, id: source.id })], {
        env: { ELECTRON_RUN_AS_NODE: undefined, OPENCLI_CDP_INIT_SCRIPT: undefined },
        timeout: 110_000, forceKillAfterDelay: 3000, reject: false,
      })
      expect(result.timedOut, result.stderr).toBe(false)
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout).toContain('FEED_PUBLIC_VERIFIED ' + selection.name)
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  })
