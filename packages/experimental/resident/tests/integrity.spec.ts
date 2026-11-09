import { describe, expect, it } from 'vitest'
import { ResidentId, ResidentStoreInvalid } from '../src/index.ts'
import type { ResidentStoreIssue } from '../src/index.ts'
import { charterRevisionKey, charterSchema, residentDomainSpec } from '../src/schema.ts'
import type { CharterRevisionRecord, ResidentRecord } from '../src/schema.ts'
import { boot, bootStorage, charterDraft, makeRoot } from './harness.ts'

/** A valid resident record at `revision`. */
function resident(id: string, revision: number): ResidentRecord {
  return { id: ResidentId(id), name: id, state: 'active', charterRevision: revision, createdAt: 1 }
}

/** A valid revision record for `id`. */
function revisionRecord(id: string, revision: number): Extract<CharterRevisionRecord, { state: 'applied' }> {
  return {
    state: 'applied',
    residentId: ResidentId(id),
    revision,
    charter: charterSchema.parse({ ...charterDraft(), residentId: id, revision }),
    createdAt: 1,
  }
}

/** Store records without the plugin, then close storage. */
async function seed(
  root: string,
  records: { residents?: [string, ResidentRecord][]; revisions?: [string, CharterRevisionRecord][] },
): Promise<void> {
  const { ctx, facility } = await bootStorage(root)
  const domain = await facility.open(residentDomainSpec)
  for (const [key, record] of records.residents ?? []) await domain.table('residents').put(ResidentId(key), record)
  for (const [key, record] of records.revisions ?? []) await domain.table('charter_revisions').put(key, record)
  await domain.close()
  await ctx.fiber.dispose()
}

/** Load the plugin over `root` and return the failure. */
async function loadFailure(root: string): Promise<unknown> {
  return await boot(root).then(() => undefined, (error: unknown) => error)
}

describe('loading stored data with unknown references', () => {
  it('starts over an empty store and over consistent records', async () => {
    const root = await makeRoot()
    await seed(root, { residents: [['a', resident('a', 2)]], revisions: [[charterRevisionKey(ResidentId('a'), 1), revisionRecord('a', 1)], [charterRevisionKey(ResidentId('a'), 2), revisionRecord('a', 2)]] })
    const { ctx } = await boot(root)
    expect(ctx.residents.list().map(item => item.charterRevision)).toEqual([2])
  })

  it('refuses a charter revision of a resident that is not stored', async () => {
    const root = await makeRoot()
    await seed(root, { revisions: [[charterRevisionKey(ResidentId('ghost'), 1), revisionRecord('ghost', 1)]] })
    const failure = await loadFailure(root)
    expect(failure).toBeInstanceOf(ResidentStoreInvalid)
    expect(failure).toMatchObject({
      code: 'store-invalid',
      issues: [{ kind: 'unknown-resident', residentId: 'ghost', revision: 1 }],
    })
    expect((failure as Error).message).toContain("unknown-resident for resident 'ghost' revision 1")
    expect((failure as Error).message).toContain('(1 issue)')
  })

  it('refuses a resident whose current charter revision is not stored', async () => {
    const root = await makeRoot()
    await seed(root, { residents: [['a', resident('a', 3)]], revisions: [[charterRevisionKey(ResidentId('a'), 1), revisionRecord('a', 1)]] })
    expect(await loadFailure(root)).toMatchObject({
      issues: [
        { kind: 'missing-revision', residentId: 'a', revision: 2 },
        { kind: 'missing-revision', residentId: 'a', revision: 3 },
      ],
    })
  })

  it('refuses records stored under a key that differs from their own id', async () => {
    const root = await makeRoot()
    await seed(root, {
      residents: [['wrong', resident('a', 1)]],
      revisions: [['elsewhere', revisionRecord('a', 1)]],
    })
    const failure = await loadFailure(root)
    const issues = (failure as ResidentStoreInvalid).issues
    expect(issues).toEqual<ResidentStoreIssue[]>([
      { kind: 'key-mismatch', residentId: 'a', revision: 1 },
      { kind: 'missing-revision', residentId: 'a', revision: 1 },
      { kind: 'unknown-resident', residentId: 'a', revision: 1 },
      { kind: 'key-mismatch', residentId: 'wrong' },
    ])
    expect((failure as Error).message).toContain("key-mismatch for resident 'wrong'.")
    expect((failure as Error).message).toContain('(4 issues)')
  })

  it('lists issues of several residents in id order and leaves storage readable for repair', async () => {
    const root = await makeRoot()
    await seed(root, {
      residents: [['b', resident('b', 1)]],
      revisions: [
        [charterRevisionKey(ResidentId('c'), 1), revisionRecord('c', 1)],
        [charterRevisionKey(ResidentId('a'), 1), revisionRecord('a', 1)],
      ],
    })
    const failure = await loadFailure(root)
    expect((failure as ResidentStoreInvalid).issues.map(issue => `${issue.residentId}:${issue.kind}`)).toEqual([
      'a:unknown-resident', 'b:missing-revision', 'c:unknown-resident',
    ])

    // The failed start left the stored records untouched.
    const { facility } = await bootStorage(root)
    const domain = await facility.open(residentDomainSpec)
    expect([...domain.table('residents').keys()]).toEqual(['b'])
    expect(domain.table('charter_revisions').size).toBe(2)
  })

  it('does not provide the service after a failed start', async () => {
    const root = await makeRoot()
    await seed(root, { revisions: [[charterRevisionKey(ResidentId('ghost'), 1), revisionRecord('ghost', 1)]] })
    const booted = await bootStorage(root)
    const residentPlugin = await import('../src/index.ts')
    await expect(booted.ctx.plugin(residentPlugin, residentPlugin.Config({}))).rejects.toBeInstanceOf(ResidentStoreInvalid)
    expect(booted.ctx.residents).toBeUndefined()
    // Opening again through the same facility fails with "already open" unless the failed start released the domain.
    const reopened = await booted.facility.open(residentDomainSpec)
    expect(reopened.table('charter_revisions').size).toBe(1)
  })
})

describe('stored records that fail their schema', () => {
  it('fail the domain open before the registry starts', async () => {
    const root = await makeRoot()
    await seed(root, { residents: [['a', { ...resident('a', 1), state: 'archived' }]] })
    await expect(boot(root)).rejects.toMatchObject({ code: 'invalid-record' })
  })

  it('reject a charter that does not carry the record\'s resident id and revision', async () => {
    const root = await makeRoot()
    await seed(root, {
      residents: [['a', resident('a', 1)]],
      revisions: [[charterRevisionKey(ResidentId('a'), 1), { ...revisionRecord('a', 1), revision: 2 }]],
    })
    await expect(boot(root)).rejects.toMatchObject({ code: 'invalid-record' })
  })
})
