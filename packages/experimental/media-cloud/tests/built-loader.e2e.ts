/** Keyless composition checks for the published provider entry points. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { it } from 'vitest'

const execFileAsync = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/loader.mjs', import.meta.url))
const hasArtifacts = existsSync(new URL('../../../../vendor/loader/lib/index.js', import.meta.url))

it.skipIf(!hasArtifacts).each(['openai', 'google', 'bfl'])(
  'delivers an image through the published %s subpath in a real Loader composition',
  { retry: 0, timeout: 30_000 },
  async (provider) => {
    const home = await mkdtemp(join(tmpdir(), 'orsus-media-cloud-loader-'))
    try {
      await execFileAsync(process.execPath, ['--expose-internals', fixture, provider], {
        cwd: home,
        env: { ORSUS_HOME: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
        timeout: 25_000,
      })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)
