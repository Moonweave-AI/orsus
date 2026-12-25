/**
 * Opt-in acceptance: the RO-Crate 1.2 export passes the published `roc-validator` (PyPI, CLI `rocrate-validator`).
 * The validator runs through `uvx` in a throwaway tool environment, never a host-wide install, and fetches the
 * published context over the network on first use. Skips cleanly when `uvx` is missing or `ORSUS_ROC_VALIDATOR=skip`.
 * `ORSUS_ROC_VALIDATOR_SPEC` overrides the pinned requirement, for example `roc-validator==0.14.0`.
 */

import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { RoCrateOptions } from '../src/index.ts'
import { bootEvidence, type BootedEvidence } from './support/harness.ts'
import { seedLedger } from './support/ledger-fixture.ts'

const run = promisify(execFile)
const spec = process.env.ORSUS_ROC_VALIDATOR_SPEC ?? 'roc-validator==0.14.0'

function uvxAvailable(): boolean {
  if (process.env.ORSUS_ROC_VALIDATOR === 'skip') return false
  return spawnSync('uvx', ['--version'], { stdio: 'ignore', timeout: 10_000 }).status === 0
}

const options: RoCrateOptions = {
  name: 'Benchmark evidence',
  description: 'Claims and sources recorded while reproducing the benchmark.',
  license: { id: 'https://creativecommons.org/licenses/by/4.0/', name: 'CC BY 4.0' },
}

interface ValidatorReport {
  readonly passed: boolean
  readonly issues?: readonly { readonly severity?: string; readonly message?: string; readonly violatingEntity?: string }[]
}

let booted: BootedEvidence | undefined
let directory: string | undefined

afterEach(async () => {
  await booted?.dispose()
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  booted = undefined
  directory = undefined
})

describe.skipIf(!uvxAvailable())('RO-Crate export against the published roc-validator', () => {
  it('passes the RO-Crate 1.2 profile at REQUIRED severity', async () => {
    booted = await bootEvidence()
    await seedLedger(booted)
    directory = await mkdtemp(join(tmpdir(), 'orsus-evidence-roc-'))
    const crate = join(directory, 'crate')
    const reportPath = join(directory, 'report.json')
    await mkdir(crate)
    await writeFile(join(crate, 'ro-crate-metadata.json'), JSON.stringify(booted.evidence.exportRoCrate(options), null, 2))

    try {
      await run('uvx', [
        '--from', spec, 'rocrate-validator', '--disable-color', '-y', 'validate',
        '-p', 'ro-crate-1.2', '--no-paging', '-l', 'required', '-f', 'json', '-o', reportPath,
        '--cache-path', join(directory, 'http-cache'), crate,
      ], { timeout: 240_000 })
    } catch (validatorExit) {
      // Exit status 1 means the validator found issues; the report read below lists them. A missing report fails the test.
      void validatorExit
    }
    const report = JSON.parse(await readFile(reportPath, 'utf8')) as ValidatorReport

    expect(report.issues ?? []).toEqual([])
    expect(report.passed).toBe(true)
  }, 300_000)
})
