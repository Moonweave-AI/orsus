import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/cantilune-session'
import { descriptorOf } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { CharterProposalId, ResidentId, TopicKey } from '../src/index.ts'
import { charterProposalKey } from '../src/charter-proposal.ts'
import { charterPatchSchema, charterRevisionKey, draftCharterRevisionSchema, residentDomainSpec } from '../src/schema.ts'
import { approval, boot, bootStorage, charterDraft, makeRoot, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, stopHost } from './threads-fixtures.ts'

describe('resident charter proposals', () => {
  it('treats undefined patch fields as omitted', () => {
    expect(charterPatchSchema.parse({ purpose: 'Research', presetId: undefined })).toEqual({ purpose: 'Research' })
  })

  it('stores independent drafts, checks approval at application, and preserves the stale draft', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters: charters } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const agent = await residents.openThread(resident.id, TopicKey('research'))
    const session = agent.session.id
    expect(charters.charterForSession(session)).toEqual(resident.charter)

    const [first, second] = await Promise.all([
      charters.proposeCharter(session, { baseRevision: 1, patch: { budget: { dailyTokenLimit: 200 } }, reason: 'Set a smaller budget' }),
      charters.proposeCharter(session, { baseRevision: 1, patch: { purpose: 'Review project plans' }, reason: 'Update responsibilities' }),
    ])
    expect(first).not.toBe(second)
    expect(charters.charterForSession(session)).toEqual(resident.charter)
    const saved = () => host.disk.media.records('resident', 'charter_revisions')
    expect(saved()[charterProposalKey(first)]).toMatchObject({
      state: 'draft', id: first, residentId: resident.id, baseRevision: 1, reason: 'Set a smaller budget',
      charter: { residentId: resident.id, revision: 2, budget: { dailyTokenLimit: 200 } },
      proposer: { kind: 'agent', residentId: resident.id, sessionId: session },
    })
    expect(saved()[charterRevisionKey(resident.id, 2)]).toBeUndefined()
    const rejectApproval = residents.registerCharterResolver({ verifyApproval: () => 'not-human' })
    await expect(charters.applyCharterProposal(first, approval)).rejects.toMatchObject({ code: 'approval-rejected' })
    rejectApproval()
    await expect(charters.applyCharterProposal(first, approval)).resolves.toMatchObject({
      charterRevision: 2, charter: { budget: { dailyTokenLimit: 200 } },
    })
    await expect(charters.applyCharterProposal(second, approval)).rejects.toMatchObject({
      code: 'revision-conflict', expected: 1, current: 2,
    })
    expect(saved()[charterProposalKey(second)]).toMatchObject({ state: 'draft', baseRevision: 1 })
    expect(saved()[charterRevisionKey(resident.id, 2)]).toMatchObject({ state: 'applied', approvedBy: { kind: 'human' } })
    await expect(charters.applyCharterProposal(CharterProposalId('missing'), approval)).rejects.toMatchObject({ code: 'proposal-not-found' })
    await expect(charters.proposeCharter(session, { baseRevision: 1, patch: {}, reason: 'Stale' })).rejects.toMatchObject({
      code: 'revision-conflict', expected: 1, current: 2,
    })
    await stopHost(host.ctx)
    const restarted = await bootHost(host.disk)
    expect(restarted.ctx.residentCharters.charterForSession(session)).toMatchObject({ revision: 2, budget: { dailyTokenLimit: 200 } })
    await expect(restarted.ctx.residentCharters.applyCharterProposal(second, approval)).rejects.toMatchObject({ code: 'revision-conflict' })
  })

  it('detaches queued proposals and the approval that was submitted for validation', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const session = (await residents.openThread(resident.id, TopicKey('work'))).session.id
    const proposal = await residentCharters.proposeCharter(session, {
      baseRevision: 1, patch: { purpose: 'Review projects' }, reason: 'Change responsibilities',
    })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const expectedTime = approval.at.getTime()
    const checked: Array<{ principal: string; at: number; requestId: string }> = []
    residents.registerCharterResolver({
      async verifyApproval(ref) {
        entered.resolve(undefined)
        await release.promise
        checked.push({ principal: ref.principal, at: ref.at.getTime(), requestId: ref.requestId })
        return 'accepted' as const
      },
    })

    const submittedApproval = { ...approval, at: new Date(approval.at) }
    const applying = residentCharters.applyCharterProposal(proposal, submittedApproval)
    await entered.promise
    const request = {
      baseRevision: 2,
      patch: { budget: { dailyTokenLimit: 200 } },
      reason: 'Lower the daily budget',
    }
    const queued = residentCharters.proposeCharter(session, request)
    request.baseRevision = 1
    request.patch.budget.dailyTokenLimit = 999
    request.reason = 'Mutated'
    submittedApproval.at.setTime(0)
    submittedApproval.principal = 'other-principal'
    submittedApproval.requestId = 'other-request'
    release.resolve(undefined)

    await expect(applying).resolves.toMatchObject({ charterRevision: 2 })
    const draftId = await queued
    expect(checked).toEqual([{ principal: approval.principal, at: expectedTime, requestId: approval.requestId }])
    const saved = host.disk.media.records('resident', 'charter_revisions')
    expect(saved[charterRevisionKey(resident.id, 2)]).toMatchObject({
      approvedBy: { principal: approval.principal, at: expectedTime, requestId: approval.requestId },
    })
    expect(saved[charterProposalKey(draftId)]).toMatchObject({
      baseRevision: 2, charter: { budget: { dailyTokenLimit: 200 } }, reason: 'Lower the daily budget',
    })
  })

  it('drains a held approval before clearing charter resolvers and closing storage', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const session = (await residents.openThread(resident.id, TopicKey('work'))).session.id
    const request = { baseRevision: 1, patch: { budget: { dailyTokenLimit: 100 } }, reason: 'Limit spending' }
    const draft = await residentCharters.proposeCharter(session, request)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    residents.registerCharterResolver({
      async verifyApproval() {
        entered.resolve(undefined)
        await release.promise
        return 'accepted' as const
      },
    })

    const applying = residentCharters.applyCharterProposal(draft, approval)
    await entered.promise
    let unloaded = false
    const unloading = host.unloadResident().then(() => { unloaded = true })
    try {
      await expect.poll(() => {
        try {
          residentCharters.charterForSession(session)
          return false
        } catch (error: unknown) {
          return error instanceof Error && error.message.includes('shutting down')
        }
      }).toBe(true)
      await expect(residentCharters.proposeCharter(session, request)).rejects.toMatchObject({ code: 'charters-closed' })
      await expect(residentCharters.applyCharterProposal(draft, approval)).rejects.toMatchObject({ code: 'charters-closed' })
      expect(unloaded).toBe(false)
    } finally {
      release.resolve(undefined)
      await unloading
    }

    await expect(applying).resolves.toMatchObject({ charterRevision: 2, charter: { budget: { dailyTokenLimit: 100 } } })
    expect(host.disk.media.records('resident', 'charter_revisions')[charterRevisionKey(resident.id, 2)])
      .toMatchObject({ state: 'applied' })
  })

  it('rejects invalid proposals, unrelated Sessions, and a Session of an archived resident', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters: charters } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const session = (await residents.openThread(resident.id, TopicKey('work'))).session.id
    const request = { baseRevision: 1, patch: {}, reason: 'No change' }
    const unrelated = SessionId('fork-without-durable-binding')
    expect(() => charters.charterForSession(unrelated)).toThrow('does not belong')
    await expect(charters.proposeCharter(unrelated, request)).rejects.toMatchObject({ code: 'session-unbound' })
    await expect(charters.proposeCharter(session, { ...request, reason: ' ' })).rejects.toMatchObject({ code: 'input-invalid' })
    await expect(charters.proposeCharter(session, {
      ...request, patch: { autonomy: { ...resident.charter.autonomy, 'spend': 4 } },
    })).rejects.toMatchObject({ code: 'charter-invalid' })
    expect(Object.keys(host.disk.media.records('resident', 'charter_revisions'))).toEqual([charterRevisionKey(resident.id, 1)])
    await residents.archive(resident.id, approval)
    expect(() => charters.charterForSession(session)).toThrow('does not belong')
    await expect(charters.proposeCharter(session, request)).rejects.toMatchObject({ code: 'session-unbound' })
  })

  it('stores a human-authored draft charter without advancing active revision', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters: charters } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const proposalId = await charters.draftCharter(
      resident.id,
      { baseRevision: 1, patch: { purpose: 'New purpose' }, reason: 'Human edit' },
      { kind: 'human', principal: 'human-user' },
    )
    expect(proposalId).toBeDefined()
    const current = residents.get(resident.id)!
    expect(current.charterRevision).toBe(1)
    expect(current.charter.purpose).toBe(resident.charter.purpose)

    await expect(charters.draftCharter(
      resident.id,
      { baseRevision: 99, patch: {}, reason: 'Stale' },
      { kind: 'human', principal: 'human-user' },
    )).rejects.toMatchObject({ code: 'revision-conflict' })
  })

  it('refuses to draft for an unknown or archived resident', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters: charters } = host.ctx
    const human = { kind: 'human', principal: 'human-user' } as const
    const request = { baseRevision: 1, patch: { purpose: 'New purpose' }, reason: 'Human edit' }
    await expect(charters.draftCharter(ResidentId('ghost'), request, human)).rejects.toMatchObject({ code: 'not-found' })
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await residents.archive(resident.id, approval)
    await expect(charters.draftCharter(resident.id, request, human)).rejects.toMatchObject({ code: 'archived' })
  })
})

describe('stored charter draft proposer', () => {
  const record = {
    state: 'draft', id: 'proposal-1', residentId: 'ada', baseRevision: 1, reason: 'Change duties',
    charter: { ...charterDraft(), residentId: 'ada', revision: 2 },
    createdAt: 12,
  }

  it('retains the authenticated human principal for a Host-authored draft', () => {
    expect(draftCharterRevisionSchema.parse({ ...record, proposer: { kind: 'human', principal: 'human-1' } }))
      .toMatchObject({ proposer: { kind: 'human', principal: 'human-1' } })
  })

  it('refuses an agent proposer who does not own the draft charter', () => {
    expect(draftCharterRevisionSchema.safeParse({
      ...record, proposer: { kind: 'agent', residentId: 'another-resident', sessionId: 'session' },
    }).success).toBe(false)
  })
})

describe('resident charter migration', () => {
  async function legacyRecords(
    root: string, charter: unknown, links: { revision?: number; threadResident?: string } = {},
  ): Promise<void> {
    const backend = new JsonStorageBackend(root)
    const unit = await backend.kv.open({ ...descriptorOf(residentDomainSpec), version: 1 })
    try {
      await unit.putRecord('residents', 'ada', { id: 'ada', name: 'Ada', state: 'active', charterRevision: links.revision ?? 1, createdAt: 12 })
      await unit.putRecord('charter_revisions', 'ada:1', {
        residentId: 'ada', revision: 1, charter, createdAt: 12,
        approvedBy: { kind: 'human', principal: 'principal-owner', at: 10, requestId: 'provision' },
      })
      await unit.putRecord('pending_forget_requests', '["ada","fact"]', {
        id: 'withdrawal', resident: 'ada', fact: 'fact', reason: 'Expired', source: { session: 'session', seq: 15 },
      })
      await unit.putRecord('resident_thread', 'session', {
        residentId: links.threadResident ?? 'ada', sessionId: 'session', topicKey: 'test', kind: 'work', state: 'open', lastActivityAt: 15,
      })
    } finally {
      await unit.close()
      await backend.close()
    }
  }

  it('marks previous revisions applied and retains the approval, thread binding, and pending forget record', async () => {
    const root = await makeRoot()
    const charter = { ...charterDraft(), residentId: 'ada', revision: 1 }
    await legacyRecords(root, charter)
    const { ctx } = await boot(root)
    expect(ctx.residentCharters.charterForSession(SessionId('session'))).toEqual(charter)
    await ctx.fiber.dispose()

    const { facility } = await bootStorage(root)
    const domain = await facility.open(residentDomainSpec)
    try {
      expect(domain.table('charter_revisions').get('ada:1')).toEqual({
        state: 'applied', residentId: ResidentId('ada'), revision: 1, charter, createdAt: 12,
        approvedBy: { kind: 'human', principal: 'principal-owner', at: 10, requestId: 'provision' },
      })
      expect(domain.table('pending_forget_requests').get('["ada","fact"]')).toMatchObject({ id: 'withdrawal', fact: 'fact' })
    } finally {
      await domain.close()
    }
  })

  it('leaves the previous unit and all its records readable when validation refuses migration', async () => {
    const root = await makeRoot()
    await legacyRecords(root, { malformed: true })
    await expect(boot(root)).rejects.toThrow()
    const backend = new JsonStorageBackend(root)
    const unit = await backend.kv.open({ ...descriptorOf(residentDomainSpec), version: 1 })
    try {
      const old = await unit.loadAll()
      expect(old.tables['charter_revisions']?.['ada:1']).toMatchObject({ charter: { malformed: true }, createdAt: 12 })
      expect(old.tables['charter_revisions']?.['ada:1']).not.toHaveProperty('state')
    } finally {
      await unit.close()
      await backend.close()
    }
  })

  it.each([
    [{ revision: 2 }, 'store-invalid'],
    [{ threadResident: 'missing' }, 'thread-store-invalid'],
  ])('preserves the exact legacy bytes when stored links are inconsistent (%j)', async (links, code) => {
    const root = await makeRoot()
    await legacyRecords(root, { ...charterDraft(), residentId: 'ada', revision: 1 }, links)
    const file = join(root, 'resident.json')
    const previous = await readFile(file)
    await expect(boot(root)).rejects.toMatchObject({ code })
    expect(await readFile(file)).toEqual(previous)
  })

})
