/** Persist a resident's approval decisions through the shipped Headless profile with a keyless adapter. */

import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import { appliedCharterRevisionSchema, charterRevisionKey, residentDomainSpec } from '@moonweaveai/orsus-experimental-resident/src/schema.ts'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@moonweaveai/orsus-loader-smoke'
import { materializeProfilePatch } from '@moonweaveai/orsus-session-snapshot'
import { descriptorOf } from '@moonweaveai/orsus-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/orsus-storage-json'
import { expect, it } from 'vitest'
import { charterDraft } from '../../resident/tests/harness.ts'

const repo = new URL('../../../../', import.meta.url)
const binScript = fileURLToPath(new URL('apps/cli/src/bin.ts', repo))
const tsconfigPath = fileURLToPath(new URL('tsconfig.json', repo))
const bundlePatch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const fixturePatch = fileURLToPath(new URL('./fixtures/resident-agent.patch.yml', import.meta.url))
const resident = ResidentId('org-profile-resident')

async function seedResident(cwd: string): Promise<void> {
  const backend = new JsonStorageBackend(join(cwd, '.dsh', 'storages'))
  try {
    const unit = await backend.kv.open(descriptorOf(residentDomainSpec))
    try {
      await unit.putRecord('residents', resident, { id: resident, name: 'Research Analyst', state: 'active', charterRevision: 1, createdAt: 10 })
      await unit.putRecord('charter_revisions', charterRevisionKey(resident, 1), appliedCharterRevisionSchema.parse({
        state: 'applied', residentId: resident, revision: 1, createdAt: 10,
        charter: { ...charterDraft(), autonomy: { ...charterDraft().autonomy, read: 4 }, residentId: resident, revision: 1 },
      }))
    } finally {
      await unit.close()
    }
  } finally {
    await backend.close()
  }
}

async function assertCharterUnchanged(cwd: string): Promise<void> {
  const backend = new JsonStorageBackend(join(cwd, '.dsh', 'storages'))
  try {
    const residents = await backend.kv.open(descriptorOf(residentDomainSpec))
    const { tables: residentTables } = await residents.loadAll()
    expect(residentTables.charter_revisions).toEqual({
      [charterRevisionKey(resident, 1)]: expect.objectContaining({ state: 'applied', residentId: resident }) as object,
    })
  } finally {
    await backend.close()
  }
}

it('reads the charter and persists both approval outcomes', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-org-profile-smoke-')))
  try {
    const patchDirectory = join(cwd, '.patches')
    await mkdir(patchDirectory)
    const patches = [bundlePatch, fixturePatch].map((source, index) => materializeProfilePatch(source, cwd, 'headless', patchDirectory, index))
    await seedResident(cwd)
    const { stdout, stderr } = await runLoaderSmoke({
      label: 'organization profile through the headless profile',
      cwd, binScript, configPath: patches[0]!, tsconfigPath, sourceImport: 'tsx/esm',
      binArgs: ['--profile', 'headless', ...patches.flatMap(patch => ['--patch', patch]), 'Say hello.'],
      env: {
        ORSUS_API_KEY: undefined, ORSUS_BASE_URL: undefined,
        ORSUS_PERMISSION_MODE: 'workspace-write', ORSUS_TELEMETRY_DISABLED: '1',
      },
    })
    expect(stdout).toContain('ORG_PROFILE_OK')
    // Headless has no Space or Connection, so only the Web-facing rows report pending services.
    expect(stderr.trim().split('\n')).toEqual([
      'orsus: warning: 3 entries did not activate',
      'space-peer-auth (@moonweaveai/orsus-experimental-space-peer-auth): pending (waiting for services: connection, spaceRegistry)',
      'resident-profile-controller (@moonweaveai/orsus-experimental-resident-profile-controller): pending (waiting for service: spaceRegistry)',
      'client-ui-knowledge (@moonweaveai/orsus-experimental-client-ui-knowledge): pending (waiting for services: spaceRegistry, verifiedSpaceMember)',
    ])
    const created = JSON.parse(await readFile(join(cwd, 'resident-agent.json'), 'utf8')) as {
      resident: string
      session: string
      memory: string
      hasMemoryEngine: boolean
      charterRead: boolean
      approvals: { type: string; id: string }[]
    }
    expect(created).toMatchObject({ resident, memory: 'MemoryPipelineServiceAdapter', hasMemoryEngine: true, charterRead: true })
    expect(created.session).not.toBe('')
    await assertCharterUnchanged(cwd)
    const [first, , second] = created.approvals
    expect(first?.id).toEqual(expect.any(String))
    expect(second?.id).toEqual(expect.any(String))
    expect(first?.id).not.toBe(second?.id)
    expect(created.approvals).toEqual([
      { type: 'approval/asked', id: first?.id, toolName: 'send_report' },
      { type: 'approval/decided', id: first?.id, outcome: 'allowed-once', by: 'principal-owner', source: 'inbox' },
      { type: 'approval/asked', id: second?.id, toolName: 'delete_report' },
      { type: 'approval/decided', id: second?.id, outcome: 'rejected', by: 'principal-owner', source: 'inbox' },
    ])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
