/** Resident Session ownership survives switching from the organization profile to either stock SDK profile. */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident'
import { appliedCharterRevisionSchema, charterRevisionKey, residentDomainSpec } from '@moonweaveai/cantilune-experimental-resident/src/schema.ts'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, resolveExampleLaunch, runLoaderSmoke } from '@moonweaveai/cantilune-loader-smoke'
import { materializeProfilePatch } from '@moonweaveai/cantilune-session-snapshot'
import { descriptorOf } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { expect, it } from 'vitest'
import { charterDraft } from '../../resident/tests/harness.ts'

const repo = new URL('../../../../', import.meta.url)
const binScript = fileURLToPath(new URL('apps/cli/src/bin.ts', repo))
const tsconfigPath = fileURLToPath(new URL('tsconfig.json', repo))
const patches = ['../cordis.patch.yml', './fixtures/triage-ownership.patch.yml']
  .map(path => fileURLToPath(new URL(path, import.meta.url)))

async function seedResident(cwd: string): Promise<void> {
  const resident = ResidentId('triage-owner')
  const backend = new JsonStorageBackend(join(cwd, '.dsh', 'storages'))
  try {
    const unit = await backend.kv.open(descriptorOf(residentDomainSpec))
    try {
      await unit.putRecord('residents', resident, { id: resident, name: 'Research Analyst', state: 'active', charterRevision: 1, createdAt: 10 })
      await unit.putRecord('charter_revisions', charterRevisionKey(resident, 1), appliedCharterRevisionSchema.parse({
        state: 'applied', residentId: resident, revision: 1, createdAt: 10,
        charter: { ...charterDraft(), residentId: resident, revision: 1 },
      }))
    } finally {
      await unit.close()
    }
  } finally {
    await backend.close()
  }
}

async function checkSdk(cwd: string, profile: 'sdk' | 'sdk-minimal', protectedId: string, ordinaryId: string): Promise<void> {
  const launch = resolveExampleLaunch({
    srcBin: binScript, tsconfigPath, sourceImport: 'tsx/esm', configArgs: ['--profile', profile],
    env: { DSH_HOME: join(cwd, '.dsh'), DSH_TELEMETRY_DISABLED: '1', CANTILUNE_API_KEY: 'keyless-no-call' },
  })
  const child = spawn(launch.command, launch.args, {
    cwd, env: { ...process.env, ...launch.env }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })

  async function send(id: number, method: string, params?: object): Promise<Record<string, unknown>> {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    for (;;) {
      const line = await lines.next()
      if (line.done) throw new Error(`${profile} exited before ${method}. ${stderr}`)
      const response = JSON.parse(line.value) as Record<string, unknown>
      if (response.id === id) return response
    }
  }

  try {
    expect(await send(1, 'initialize', {
      cwd, provider: 'cantilune-official', model: 'cantilune-v4-flash',
    })).toHaveProperty('result')
    expect(await send(2, 'session/resume', { sessionId: protectedId })).toMatchObject({
      error: { message: expect.stringContaining('requires its resident owner') as string },
    })
    const ordinary = await send(3, 'session/resume', { sessionId: ordinaryId })
    expect(ordinary, JSON.stringify(ordinary)).toHaveProperty('result')
    expect(await send(4, 'shutdown')).toHaveProperty('result')
    expect((await exited)[0], stderr).toBe(0)
  } finally {
    clearTimeout(timeout)
    child.stdin.end()
    if (child.exitCode === null) child.kill('SIGKILL')
    await exited
  }
}

it.each([
  ['sdk', 'zstd'], ['sdk-minimal', 'none'],
] as const)('%s rejects cross-profile mutable triage resume while retaining ordinary Session access', async (profile, compression) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-org-triage-owner-')))
  try {
    const patchDirectory = join(cwd, '.patches')
    await mkdir(patchDirectory)
    const materialized = patches.map((source, index) => materializeProfilePatch(source, cwd, 'headless', patchDirectory, index))
    await seedResident(cwd)
    const { stdout } = await runLoaderSmoke({
      label: 'organization profile with triage ownership',
      cwd, binScript, configPath: materialized[0]!, tsconfigPath, sourceImport: 'tsx/esm',
      binArgs: ['--profile', 'headless', ...materialized.flatMap(patch => ['--patch', patch]), 'Check ownership.'],
      env: {
        DSH_PERMISSION_MODE: 'workspace-write', DSH_TELEMETRY_DISABLED: '1', DSH_TEST_TRIAGE_COMPRESSION: compression,
      },
    })
    expect(stdout).toContain('ORG_TRIAGE_OWNERSHIP_OK')
    const { protectedId, ordinaryId } = JSON.parse(await readFile(join(cwd, 'triage-ownership.json'), 'utf8')) as {
      protectedId: string
      ordinaryId: string
    }
    await checkSdk(cwd, profile, protectedId, ordinaryId)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
