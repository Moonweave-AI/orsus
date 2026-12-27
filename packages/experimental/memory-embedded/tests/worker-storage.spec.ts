/** The memory database on its own thread: no SQLite on the Host thread, bounded waiting, and recovery. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmbeddedMemoryError } from '../src/errors.ts'
import { sha256Hex } from '../src/lexical.ts'
import { EmbeddedMemoryStorage } from '../src/storage.ts'
import type { ObservationRecord, WorkingState } from '../src/types.ts'
import { WorkerEmbeddedStorage, type EmbeddedStorageThreadLimits } from '../src/worker-client.ts'

vi.setConfig({ testTimeout: 60_000 })

const tenant = 'thread'
const namespace = 'project:thread'
const at = '2026-06-01T10:00:00.000Z'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function open(limits: Partial<EmbeddedStorageThreadLimits> = {}, dbPath?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orsus-memory-thread-'))
  cleanups.push(() => { rmSync(directory, { recursive: true, force: true }) })
  const failures: Error[] = []
  const storage = new WorkerEmbeddedStorage({ dbPath: dbPath ?? join(directory, 'memory.sqlite') }, {
    queueLimit: 64, callTimeoutMs: 30_000, onFailure: error => failures.push(error), ...limits,
  })
  cleanups.push(() => storage.close())
  return { storage, failures, directory }
}

const observation = (eventId: string, content: string): ObservationRecord => ({
  schema_version: 'observation.v1', observation_id: `obs_${eventId}`, tenant_id: tenant, owner_id: 'owner',
  namespace, session_id: 'chat', sequence: 0, source_id: 'chat', source_event_id: eventId,
  dedup_key: `${tenant}:chat:${eventId}`, event_time: at, received_at: at, time_precision: 'instant',
  time_basis: 'event_timestamp', time_quality: 'verified_clock', speaker_id: 'alice', speaker_role: 'user',
  source_kind: 'direct_statement', modality: 'text', content, object_uri: null, content_sha256: sha256Hex(content),
  parent_observation_id: null, original_source_id: 'chat', evidence_family_id: `family_${eventId}`,
  tool_execution_id: null, acl_version: 1, retention_policy_id: 'default', idempotency_key: `chat:${eventId}`,
  metadata: {},
})

const workingState = (seen: ObservationRecord): WorkingState => ({
  tenant_id: tenant, namespace, session_id: 'chat', active_goal: 'remember', constraints: [], pending_actions: [],
  unresolved_questions: [], recent_observations: [seen], updated_at: seen.received_at, version: 1,
})

const commit = (storage: WorkerEmbeddedStorage, eventId: string, reduce?: (seen: ObservationRecord) => WorkingState) =>
  storage.commitObservation({
    observation: observation(eventId, `Alice said ${eventId}.`),
    enqueue_segmentation_job: false,
    ...reduce === undefined ? {} : { reduce_working_state: (_previous: WorkingState | null, seen: ObservationRecord) => reduce(seen) },
  })

/** The thread of a store that has answered at least one call. */
async function threadOf(storage: WorkerEmbeddedStorage): Promise<Worker> {
  const post = vi.spyOn(Worker.prototype, 'postMessage')
  await storage.getScopeState(tenant, namespace)
  const worker = post.mock.contexts.at(-1)
  post.mockRestore()
  if (!(worker instanceof Worker)) throw new Error('No storage thread took the call')
  return worker
}

describe('operations', () => {
  it('prepares no SQLite statement on the calling thread and answers as the in-thread store does', async () => {
    const { storage, directory } = open()
    await storage.ready()
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec')
    const committed = await commit(storage, 'one')
    expect(committed.observation.sequence).toBe(1)
    const read = await storage.listSessionObservations(tenant, namespace, 'chat', 1, 10)
    expect(read.map(item => item.content)).toEqual(['Alice said one.'])
    expect(await storage.listCancelledRetainObservationIds(tenant, namespace, ['obs_one'])).toEqual(new Set())
    expect(prepare).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
    expect(storage.getDatabasePath()).toBe(join(directory, 'memory.sqlite'))
    expect(storage.supportsFactReadSnapshots).toBe(true)
  })

  it('runs a function it was given on the calling thread, inside the transaction', async () => {
    const { storage } = open()
    const sequences: number[] = []
    await commit(storage, 'one', (seen) => {
      sequences.push(seen.sequence)
      return workingState(seen)
    })
    expect(sequences).toEqual([1])
    expect(await storage.getWorkingState(tenant, namespace, 'chat')).toMatchObject({ recent_observations: [{ observation_id: 'obs_one' }] })
    const aliases = await storage.transactEntityAliases(tenant, namespace, rows => rows)
    expect(aliases.rows).toEqual([])
  })

  it('rolls back and rethrows the very value a given function threw', async () => {
    const { storage } = open()
    const refused = new RangeError('refused')
    await expect(commit(storage, 'one', () => { throw refused })).rejects.toBe(refused)
    expect(await storage.listSessionObservations(tenant, namespace, 'chat', 1, 10)).toEqual([])
    expect((await commit(storage, 'two')).observation.sequence).toBe(1)
  })

  it('keeps the class and code of a storage failure', async () => {
    const { storage } = open()
    await commit(storage, 'one')
    const changed = storage.commitObservation({
      observation: observation('one', 'Different words.'), enqueue_segmentation_job: false,
    })
    await expect(changed).rejects.toBeInstanceOf(EmbeddedMemoryError)
    await expect(storage.commitObservation({
      observation: observation('one', 'Different words.'), enqueue_segmentation_job: false,
    })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONTENT_CONFLICT' })
  })

  it('fails only the call whose argument cannot be sent', async () => {
    const { storage } = open()
    const unsendable = storage.call('getScopeState', [tenant, Symbol('namespace')])
    await expect(unsendable).rejects.toThrow()
    await expect(storage.getScopeState(tenant, namespace)).resolves.toMatchObject({ acl_version: 1 })
  })

  it('finishes the calls already made when closed, and refuses later ones', async () => {
    const { storage, directory } = open()
    const pending = [commit(storage, 'one'), commit(storage, 'two')]
    await storage.close()
    await Promise.all(pending)
    await expect(storage.getScopeState(tenant, namespace)).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    const reopened = new EmbeddedMemoryStorage({ dbPath: join(directory, 'memory.sqlite') })
    cleanups.push(() => { reopened.close() })
    expect(await reopened.listSessionObservations(tenant, namespace, 'chat', 1, 10)).toHaveLength(2)
  })

  it('refuses a call beyond the queue limit without running it', async () => {
    const { storage } = open({ queueLimit: 2 })
    const results = await Promise.allSettled([commit(storage, 'one'), commit(storage, 'two'), commit(storage, 'three')])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled', 'rejected'])
    expect(await storage.listSessionObservations(tenant, namespace, 'chat', 1, 10)).toHaveLength(2)
  })
})

describe('a thread that fails', () => {
  it('is restarted after it died, and the stored data is still there', async () => {
    const { storage, failures } = open()
    await commit(storage, 'one')
    const worker = await threadOf(storage)
    await worker.terminate()
    await vi.waitFor(() => { expect(failures).toHaveLength(1) })
    expect(failures[0]?.message).toContain('stopped')
    expect(await storage.listSessionObservations(tenant, namespace, 'chat', 1, 10)).toHaveLength(1)
  })

  it('fails the call it was running with an unknown outcome and runs the waiting one on a new thread', async () => {
    const { storage } = open()
    const worker = await threadOf(storage)
    vi.spyOn(worker, 'postMessage').mockImplementationOnce(() => undefined)
    const running = commit(storage, 'lost')
    const waiting = commit(storage, 'next')
    void worker.terminate()
    await expect(running).rejects.toThrow('may or may not')
    await expect(running).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await expect(waiting).resolves.toMatchObject({ observation: { sequence: 1 } })
  })

  it('is restarted when a running call passes the deadline', async () => {
    const { storage, failures } = open({ callTimeoutMs: 3000 })
    const worker = await threadOf(storage)
    vi.spyOn(worker, 'postMessage').mockImplementationOnce(() => undefined)
    await expect(commit(storage, 'stuck')).rejects.toThrow('did not answer within 3 seconds')
    expect(failures).toHaveLength(1)
    await expect(commit(storage, 'after')).resolves.toMatchObject({ dedup_hit: false })
  })

  it('is left stopped for a minute after failing three times, and says so', async () => {
    const { storage, failures } = open()
    for (let failure = 1; failure <= 3; failure += 1) {
      const worker = await threadOf(storage)
      await worker.terminate()
      await vi.waitFor(() => { expect(failures).toHaveLength(failure) })
    }
    await expect(storage.getScopeState(tenant, namespace)).rejects.toThrow('keeps failing')
  })

  it('reports a database it cannot open to ready and to every call', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orsus-memory-thread-'))
    cleanups.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const path = join(directory, 'broken.sqlite')
    writeFileSync(path, 'this is not a database, and is long enough for SQLite to read a header from it'.repeat(20))
    const { storage, failures } = open({}, path)
    const early = storage.getScopeState(tenant, namespace)
    await expect(storage.ready()).rejects.toThrow()
    await expect(early).rejects.toThrow()
    expect(failures).toHaveLength(1)
  })
})
