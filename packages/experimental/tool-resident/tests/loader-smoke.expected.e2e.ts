/** Exercise charter tools and resident storage across two real headless processes. */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, TopicKey } from '@moonweaveai/dsh-experimental-resident'
import {
  appliedCharterRevisionSchema, charterRevisionKey, draftCharterRevisionSchema, residentDomainSpec,
} from '@moonweaveai/dsh-experimental-resident/src/schema.ts'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@moonweaveai/dsh-loader-smoke'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import * as JsonlSessionPersistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { materializeProfilePatch } from '@moonweaveai/dsh-session-snapshot'
import { descriptorOf } from '@moonweaveai/dsh-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/dsh-storage-json'
import { expect, it } from 'vitest'
import { charterDraft } from '../../resident/tests/harness.ts'

const repo = new URL('../../../../', import.meta.url)
const binScript = fileURLToPath(new URL('apps/cli/src/bin.ts', repo))
const tsconfigPath = fileURLToPath(new URL('tsconfig.json', repo))
const authoredPatch = fileURLToPath(new URL('./fixtures/headless.patch.yml', import.meta.url))
const replayFile = fileURLToPath(new URL('snapshots/session/resident-charter-tools/session.v4.jsonl', repo))
const session = SessionId('charter-tool-smoke')
const resident = ResidentId('charter-tool-resident')
const revisionKey = charterRevisionKey(resident, 1)
const original = appliedCharterRevisionSchema.parse({
  state: 'applied', residentId: resident, revision: 1, createdAt: 10,
  charter: { ...charterDraft({ budget: { dailyTokenLimit: 1000 } }), residentId: resident, revision: 1 },
})

async function seedSession(cwd: string): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlSessionPersistence, { root: join(cwd, '.dsh', 'sessions'), compression: 'none' })
    const handle = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: session, cwd, createdAt: 10, isSeeded: false, delegationDepth: 0,
    })
    try {
      await handle.append([{
        type: 'permission/preset', seq: SessionSeq(0), time: 10, data: { preset: 'workspace-write' },
      }])
    } finally {
      await handle.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

async function residentStorage<T>(
  cwd: string, use: (unit: Awaited<ReturnType<JsonStorageBackend['kv']['open']>>) => Promise<T>,
): Promise<T> {
  const backend = new JsonStorageBackend(join(cwd, '.dsh', 'storages'))
  try {
    const unit = await backend.kv.open(descriptorOf(residentDomainSpec))
    try {
      return await use(unit)
    } finally {
      await unit.close()
    }
  } finally {
    await backend.close()
  }
}

async function seedResident(cwd: string): Promise<void> {
  await residentStorage(cwd, async (unit) => {
    await unit.putRecord('residents', resident, { id: resident, name: 'Research Analyst', state: 'active', charterRevision: 1, createdAt: 10 })
    await unit.putRecord('charter_revisions', revisionKey, original)
    await unit.putRecord('resident_thread', session, {
      residentId: resident, sessionId: session, topicKey: TopicKey('charter-review'), kind: 'work', state: 'open', lastActivityAt: 10,
    })
  })
}

async function draftsAfterRun(cwd: string) {
  const { tables } = await residentStorage(cwd, unit => unit.loadAll())
  expect(tables['residents']?.[resident]).toMatchObject({ state: 'active', charterRevision: 1 })
  expect(tables['charter_revisions']?.[revisionKey]).toEqual(original)
  const drafts = Object.entries(tables['charter_revisions'] ?? {})
    .filter(([key]) => key !== revisionKey)
    .map(([key, record]) => {
      const draft = draftCharterRevisionSchema.parse(record)
      expect(key).toBe(`draft:${draft.id}`)
      expect(draft).toMatchObject({
        residentId: resident, baseRevision: 1, reason: 'Reduce daily spending.',
        charter: { residentId: resident, revision: 2, budget: { dailyTokenLimit: 500 } },
        proposer: { kind: 'agent', residentId: resident, sessionId: session },
      })
      return draft
    })
  return drafts
}

async function runCharterTurn(cwd: string, configPath: string, task: string): Promise<string> {
  const { stdout } = await runLoaderSmoke({
    label: 'resident charter tools through the headless profile',
    cwd, binScript, configPath, tsconfigPath, sourceImport: 'tsx/esm',
    binArgs: ['--profile', 'headless', '--patch', configPath, '--json', '--session-id', session, task],
    env: {
      DSH_SNAPSHOT_FILE: replayFile,
      DSH_SNAPSHOT_OVERRIDE: undefined,
      DSH_SNAPSHOT_CHILD_FILES: undefined,
      DSH_PERMISSION_MODE: 'workspace-write',
      DSH_TELEMETRY_DISABLED: '1',
    },
  })
  const events = stdout.trimEnd().split('\n').map(
    line => JSON.parse(line) as { type?: string; status?: string; result?: string },
  )
  expect(events[0]).toMatchObject({ type: 'session', sessionId: session })
  expect(events.filter(event => event.type === 'tool_call')).toEqual([
    expect.objectContaining({ tool: 'resident_charter_read' }),
    expect.objectContaining({ tool: 'resident_charter_propose' }),
    expect.objectContaining({ tool: 'resident_charter_read' }),
  ])
  const results = events.filter(event => event.type === 'tool_result')
  expect(results.map(event => event.status)).toEqual(['completed', 'completed', 'completed'])
  expect(results[0]?.result).toBe(JSON.stringify(original.charter))
  expect(results[2]?.result).toBe(JSON.stringify(original.charter))
  const receipt: unknown = JSON.parse(results[1]?.result ?? 'null')
  expect(receipt).toMatchObject({ baseRevision: 1, state: 'draft' })
  if (typeof receipt !== 'object' || receipt === null || !('proposalId' in receipt) || typeof receipt.proposalId !== 'string') {
    throw new Error('The tool did not return the durable proposal id.')
  }
  return receipt.proposalId
}

it('keeps durable drafts separate from the applied charter across a cold headless reopen', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-resident-charter-smoke-')))
  try {
    const patchDirectory = join(cwd, '.patches')
    await mkdir(patchDirectory)
    const configPath = materializeProfilePatch(authoredPatch, cwd, 'headless', patchDirectory, 0)
    await seedSession(cwd)
    await seedResident(cwd)

    const first = await runCharterTurn(cwd, configPath, 'Read the active charter and propose a lower budget.')
    const beforeRestart = await draftsAfterRun(cwd)
    expect(beforeRestart.map(draft => draft.id)).toEqual([first])

    const second = await runCharterTurn(cwd, configPath, 'Read the active charter again and file an independent proposal.')
    const afterRestart = await draftsAfterRun(cwd)
    expect(second).not.toBe(first)
    expect(afterRestart.map(draft => draft.id).sort()).toEqual([first, second].sort())
    expect(afterRestart).toEqual(expect.arrayContaining(beforeRestart))
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, LOADER_SMOKE_TEST_TIMEOUT_MS * 2)
