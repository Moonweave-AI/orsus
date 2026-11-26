/** Host orchestration uses real Space and commitment ownership stores; memory and deployment identities are explicit ports. */
import { brandString } from '@moonweaveai/dsh-brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader from '@moonweaveai/cordis-plugin-loader'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { FactId, type MemoryFact } from '@moonweaveai/dsh-experimental-memory'
import {
  CommitmentLedger, commitmentDomainSpec, ResidentId, type OffboardingFenceOwner, type ResidentView,
} from '@moonweaveai/dsh-experimental-resident'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import { ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId, RoleId, type MemberRef } from '@moonweaveai/dsh-experimental-org'
import { RequisitionId, type WorkforceRecord } from '../src/types.ts'
import { ServiceOffboardingHost, registerOffboardingHost, createOffboardingHostPlugin, OffboardingHostConfig,
  type OffboardingHostServices } from '../src/offboarding-host.ts'
import { ResidentCredentialGrantLedger, credentialGrantDomainSpec } from '../src/credential-grants.ts'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { WorkforceAdmission } from '../src/admission.ts'
import { activeResident, owner as workforceOwner, ownerApproves, setup } from './harness.ts'
import { charterDraft } from '../../resident/tests/harness.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })
const resident = ResidentId('resident')
const approved = { kind: 'human' as const, principal: 'owner', requestId: 'approval', at: new Date(1000) }
const fence = brandString<OffboardingFenceOwner>(approved.requestId)
const record: WorkforceRecord = { residentId: resident, state: 'offboarding', kind: 'standing', role: 'worker',
  circleId: CircleId('circle'), requisitionId: RequisitionId('req'), hiredAt: 0, since: 1000,
  history: [{ kind: 'transition', seq: 1, from: 'active', to: 'offboarding', at: 1000,
    by: { kind: 'human', principal: 'owner' }, approvalRequestId: 'approval' }] }

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const space = ctx.spaceRegistry
  const root = await space.createSpace('Work')
  const parent = await space.createPage({ spaceId: root.id, title: 'Private drafts', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: 'owner' })
  await space.setAudience(parent.page.id, 'private', 'owner')
  const task = await space.createPage({ spaceId: root.id, title: 'Task', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: 'owner' })
  await space.saveTask(task.page.id, 1, { ownerPrincipalId: resident })
  await space.upsertAgent({ spaceId: root.id, agentId: resident, name: 'Resident', duty: '', instructions: '',
    modelId: 'model', toolPreset: 'default', mayOwnTasks: true, avatar: { kind: 'emoji', value: 'A' } })
  const domain = await ctx.storageDomain.open(commitmentDomainSpec)
  const grants = await ctx.storageDomain.open(credentialGrantDomainSpec)
  const commitments = new CommitmentLedger(domain)
  let grantSeq = 0
  const credentials = new ResidentCredentialGrantLedger(grants, () => 1000, () => `grant-${String(++grantSeq)}`)
  ctx.effect(() => () => domain.close())
  ctx.effect(() => () => grants.close())
  const commitment = await commitments.record({ residentId: resident, to: { kind: 'human', principal: 'counterparty' },
    what: 'Future work', due: 9999999999999, sourceSession: SessionId('session'), sourceSeq: SessionSeq(1) })
  const view: ResidentView = { id: resident, name: 'Resident', state: 'active', charterRevision: 1, createdAt: 0,
    charter: { ...charterDraft(), residentId: resident, revision: 1 } }
  const workforce = {
    record: vi.fn((id: ResidentId): WorkforceRecord | undefined =>
      id === resident ? record : { ...record, residentId: id, state: 'active' }),
    records: vi.fn(() => [record]),
    assembling: vi.fn(() => false),
  }
  const admission = new WorkforceAdmission(workforce)
  const services: OffboardingHostServices = {
    workforce, admission,
    duties: { pause: vi.fn(async () => undefined), isPaused: vi.fn(() => false) },
    credentials,
    residents: { get: vi.fn(() => view), threads: vi.fn(() => []), amendCharter: vi.fn(async () => view) },
    controls: { fenceOffboarding: vi.fn(async () => undefined), releaseOffboardingFence: vi.fn(async () => undefined),
      isResidentFrozen: vi.fn(() => false), verifyEditor: vi.fn(async () => undefined) },
    org: { circles: () => [], roles: () => [{ id: RoleId('lead'), circleId: CircleId('circle'), name: 'lead',
      purpose: 'lead', accountabilities: [] }],
    assignments: () => [{ roleId: RoleId('lead'), member: { kind: 'human', principal: 'owner' }, since: 0 }],
    handoffAssignment: vi.fn(async () => { throw new Error('unused seat') }),
    coordinatorOf: vi.fn((): MemberRef => ({ kind: 'human', principal: 'owner' })) },
    bus: { handoff: vi.fn(async () => { throw new Error('no notification configured') }),
      revokeResident: vi.fn(async () => undefined), restoreResident: vi.fn(async () => undefined) },
    inbox: { revokeResident: vi.fn(async () => undefined), postSystemAlert: vi.fn(async () => { throw new Error('unused alert') }) },
    memory: { listCurrent: vi.fn(async () => ({ items: [] })), hasCurrentFact: vi.fn(async () => true) },
    commitments, space, factPageSize: 2, spacePrincipal: id => id,
    logs: { flush: vi.fn(async () => undefined), list: vi.fn(async () => []), resolveCurrentLog: vi.fn(async () => undefined) },
    destination: vi.fn(() => ({ actor: 'owner', librarian: 'owner', spaceId: root.id,
      draftParentId: parent.page.id, handoffThread: ThreadId('handoff') })),
    freshGrants: vi.fn(async () => ({ scopes: [], memberships: [], bus: false, pages: [], credentials: [] as readonly string[] })),
  }
  const host = new ServiceOffboardingHost(services)
  return { ctx, host, services, admission, commitments, commitment, domain, grants, credentials, space, root, task, view }
}

describe('service offboarding Host', () => {
  it('hands off future commitments and tasks with owning-service CAS and durable replay', async () => {
    const h = await fixture()
    const work = await h.host.work(resident)
    expect(work.map(item => item.kind)).toEqual(['task', 'commitment'])
    for (const item of work) {
      await h.host.transfer(item.id, item, resident, { kind: 'human', principal: 'owner' })
      await h.host.transfer(item.id, item, resident, { kind: 'human', principal: 'owner' })
      await expect(h.host.transfer(item.id, item, resident, { kind: 'human', principal: 'other' })).rejects.toThrow()
    }
    expect(await h.host.work(resident)).toEqual([])
    expect(h.commitments.open(resident)).toEqual([])
    expect(h.domain.table('commitments').get(h.commitment.id)).toMatchObject({
      sourceSession: 'session', to: { kind: 'human', principal: 'counterparty' }, owner: { kind: 'human', principal: 'owner' },
    })
    const taskWork = work[0]!
    const current = h.space.snapshot(h.root.id).taskMeta[0]!
    await h.space.saveTask(h.task.page.id, current.revision, { ownerPrincipalId: 'later-owner' })
    await h.host.transfer(taskWork.id, taskWork, resident, { kind: 'human', principal: 'owner' })
    expect(h.space.snapshot(h.root.id).taskMeta[0]?.ownerPrincipalId).toBe('later-owner')
  })

  it('rejects concurrent task edits and commitment changes before any handoff receipt is written', async () => {
    const h = await fixture()
    const work = await h.host.work(resident)
    await h.space.saveTask(h.task.page.id, 2, { ownerPrincipalId: 'concurrent-owner' })
    await expect(h.host.transfer('task', work[0]!, resident, { kind: 'human', principal: 'owner' })).rejects.toThrow()
    await h.domain.table('commitments').put(h.commitment.id, { ...h.commitment, state: 'done' })
    await expect(h.host.transfer('commitment', work[1]!, resident, { kind: 'human', principal: 'owner' })).rejects.toThrow()
    expect(h.domain.table('handoff_receipts').size).toBe(0)
  })

  it('freezes admissions before flushing writers and releases only with the new approval', async () => {
    const h = await fixture()
    await h.host.freezeAndDrain(resident, fence)
    expect(h.services.controls.fenceOffboarding).toHaveBeenCalledWith(resident, fence)
    expect(h.services.logs.flush).toHaveBeenCalledOnce()
    await h.host.unfreeze(resident, fence, approved)
    expect(h.services.controls.releaseOffboardingFence).toHaveBeenCalledWith(resident, fence)
    vi.mocked(h.services.controls.fenceOffboarding).mockRejectedValueOnce(new Error('freeze failed'))
    vi.mocked(h.services.logs.flush).mockClear()
    await expect(h.host.freezeAndDrain(resident, fence)).rejects.toThrow('freeze failed')
    expect(h.services.logs.flush).not.toHaveBeenCalled()
  })

  it('uses the circle coordinator and rejects inactive or frozen agent successors', async () => {
    const h = await fixture()
    expect(await h.host.successor(record)).toEqual({ kind: 'human', principal: 'owner' })
    vi.mocked(h.services.org.coordinatorOf).mockReturnValue({ kind: 'agent', resident: ResidentId('next') })
    expect(await h.host.successor(record)).toEqual({ kind: 'agent', resident: 'next' })
    vi.mocked(h.services.controls.isResidentFrozen).mockReturnValue(true)
    await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
    vi.mocked(h.services.residents.get).mockReturnValue(undefined)
    await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
  })

  it('never auto-restores historical access and revokes all services before archive', async () => {
    const h = await fixture()
    await h.space.grant(h.task.page.id, resident, 'edit')
    await h.host.revoke('key', resident)
    await h.host.revoke('key', resident)
    expect(h.services.bus.revokeResident).toHaveBeenCalledWith(resident)
    expect(h.services.inbox.revokeResident).toHaveBeenCalledWith(resident)
    expect(h.space.grantsFor(h.task.page.id)).toEqual([])
    await h.host.approveFreshGrants('new', resident, approved)
    expect(h.services.controls.verifyEditor).toHaveBeenCalledWith(resident, approved)
    expect(h.services.freshGrants).toHaveBeenCalledWith(resident, approved)
    expect(h.services.bus.restoreResident).not.toHaveBeenCalled()
    vi.mocked(h.services.freshGrants).mockResolvedValue({ scopes: [], memberships: [], bus: true,
      pages: [{ pageId: h.task.page.id, level: 'view' }], credentials: [] })
    await h.host.approveFreshGrants('new', resident, approved)
    expect(h.services.bus.restoreResident).toHaveBeenCalledWith(resident)
    expect(h.space.grantsFor(h.task.page.id)).toHaveLength(1)
    vi.mocked(h.services.controls.verifyEditor).mockRejectedValueOnce(new Error('unapproved'))
    vi.mocked(h.services.freshGrants).mockClear()
    await expect(h.host.approveFreshGrants('bad', resident, approved)).rejects.toThrow('unapproved')
    expect(h.services.freshGrants).not.toHaveBeenCalled()
  })

  it('writes a private draft page with current facts, source references and trust labels', async () => {
    const h = await fixture()
    const fact: MemoryFact = { id: FactId('fact'), statement: 'Retained fact', entities: [], validFrom: new Date(0),
      source: { session: SessionId('source'), seq: 1 }, trust: 'untrusted' }
    vi.spyOn(h.space, 'sessionBindings').mockReturnValue(
      [{ sessionId: 'source', pageId: h.task.page.id }] as ReturnType<SpaceRegistry['sessionBindings']>)
    vi.mocked(h.services.memory.listCurrent).mockResolvedValueOnce({ items: [fact], next: FactId('fact') })
      .mockResolvedValueOnce({ items: [{ ...fact, id: FactId('hidden'), source: { session: SessionId('hidden'), seq: 1 } }] })
    vi.mocked(h.services.inbox.postSystemAlert).mockResolvedValue({ created: true } as Awaited<ReturnType<
      OffboardingHostServices['inbox']['postSystemAlert']>>)
    await h.host.exportKnowledgeDraft('draft', record)
    const page = h.space.listPages(h.root.id).find(item => item.title.startsWith('Knowledge draft:'))!
    const revision = h.space.resolveReadableRevision(page.id, 'owner')!
    expect(revision.text).toContain('Retained fact')
    expect(revision.text).toContain('untrusted')
    expect(revision.text).toContain('"session":"source"')
    expect(revision.text).not.toContain('hidden')
    expect(h.services.memory.listCurrent).toHaveBeenLastCalledWith(resident, { limit: 2, after: FactId('fact') })
    expect(h.services.inbox.postSystemAlert).toHaveBeenCalledWith(expect.objectContaining({ to: ['owner'], incidentId: 'draft' }))
    vi.mocked(h.services.memory.listCurrent).mockClear()
    await h.host.exportKnowledgeDraft('draft', record)
    expect(h.services.memory.listCurrent).not.toHaveBeenCalled()
    expect(h.space.listPages(h.root.id).filter(item => item.title.startsWith('Knowledge draft:'))).toHaveLength(1)
  })

  it('installs and removes the concrete Host through Cordis effects', async () => {
    const h = await fixture()
    await h.domain.close()
    await h.grants.close()
    const host = await registerOffboardingHost(h.ctx, h.services)
    expect(h.ctx.workforceOffboardingHost).toBe(host)
    vi.mocked(h.services.freshGrants).mockResolvedValueOnce({ scopes: [], memberships: [], bus: false, pages: [],
      credentials: ['vault/api'] })
    await host.approveFreshGrants('startup-grant', resident, approved)
    expect(h.services.residents.amendCharter).toHaveBeenCalledWith(resident, { scopes: [] }, 1, approved)
    await host.work(resident)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    h.ctx.effect(() => async () => { entered.resolve(undefined); await release.promise })
    const closing = h.ctx.fiber.dispose()
    await entered.promise
    await expect(host.work(resident)).rejects.toMatchObject({ stage: 'host-closed' })
    release.resolve(undefined)
    await closing
    expect(h.ctx.get('workforceOffboardingHost')).toBeUndefined()
    expect(() => new ServiceOffboardingHost({ ...h.services, factPageSize: 0 })).toThrow()
  })
})


it('resolves historical descendants without opening writable Sessions and refuses missing logs', async () => {
  const h = await fixture()
  vi.mocked(h.services.residents.threads).mockReturnValue([{ residentId: resident, sessionId: SessionId('root'),
    topicKey: 'main' as import('@moonweaveai/dsh-experimental-resident').TopicKey,
    kind: 'main', state: 'closed', lastActivityAt: 0 }])
  const header = (id: string, parent?: string) => parent === undefined
    ? { version: SESSION_FORMAT_VERSION as 4, id: SessionId(id), createdAt: 0, isSeeded: false }
    : { version: SESSION_FORMAT_VERSION as 4, id: SessionId(id), createdAt: 0, isSeeded: false, parentSession: SessionId(parent) }
  vi.mocked(h.services.logs.list).mockResolvedValue([
    { header: header('grandchild', 'child') }, { header: header('child', 'root') }, { header: header('root') },
    { header: header('unrelated') },
  ])
  await expect(h.host.sessions(resident)).rejects.toMatchObject({ stage: 'session-log-missing' })
  vi.mocked(h.services.logs.resolveCurrentLog).mockImplementation(async id => `/logs/${id}/session.v4.jsonl`)
  expect(await h.host.sessions(resident)).toEqual([
    { sessionId: 'root', directory: '/logs/root' }, { sessionId: 'child', directory: '/logs/child' },
    { sessionId: 'grandchild', directory: '/logs/grandchild' },
  ])
})

it('notifies through a keyed handoff and rejects invalid persisted inventory or missing identity', async () => {
  const h = await fixture()
  const task = (await h.host.work(resident))[0]!
  const envelope = {} as Awaited<ReturnType<OffboardingHostServices['bus']['handoff']>>
  vi.mocked(h.services.bus.handoff).mockResolvedValue(envelope)
  await h.host.notifyHandoff('key', task, resident, { kind: 'human', principal: 'owner' })
  expect(h.services.bus.handoff).toHaveBeenCalledWith('key', { kind: 'human', principal: 'owner' }, expect.objectContaining({
    act: 'handoff', to: { kind: 'human', principal: 'owner' }, threadId: 'handoff',
  }))
  const commitment = (await h.host.work(resident))[1]!
  await expect(h.host.transfer('bad', { ...commitment, id: task.id }, resident, { kind: 'human', principal: 'owner' })).rejects.toThrow()
  await expect(h.host.transfer('bad', commitment, ResidentId('other'), { kind: 'human', principal: 'owner' })).rejects.toThrow()
  vi.mocked(h.services.workforce.record).mockReturnValue(undefined)
  await expect(h.host.notifyHandoff('key', task, resident, { kind: 'human', principal: 'owner' }))
    .rejects.toMatchObject({ stage: 'workforce-record-missing' })
  vi.mocked(h.services.residents.get).mockReturnValue(undefined)
  await expect(h.host.notifyHandoff('key', task, resident, { kind: 'human', principal: 'owner' }))
    .rejects.toMatchObject({ stage: 'resident-missing' })
  await expect(h.host.revoke('key', resident)).rejects.toMatchObject({ stage: 'resident-missing' })
  await expect(h.host.approveFreshGrants('key', resident, {
    kind: 'human', principal: 'owner', requestId: 'rehire', at: new Date(0),
  })).rejects.toMatchObject({ stage: 'resident-missing' })
})

it('requires the offboarding approval before removing charter scopes and explicit approval for new memberships', async () => {
  const h = await fixture()
  vi.mocked(h.services.residents.get).mockReturnValue({ ...h.view,
    charter: { ...h.view.charter, scopes: [{ scope: { kind: 'space-page', id: h.task.page.id }, access: 'write' }] } })
  await h.host.revoke('key', resident)
  expect(h.services.residents.amendCharter).toHaveBeenCalledWith(resident, { scopes: [] }, 1, approved)
  vi.mocked(h.services.workforce.record).mockReturnValue({ ...record, history: [] })
  await expect(h.host.revoke('key', resident)).rejects.toMatchObject({ stage: 'revocation-approval-missing' })
  vi.mocked(h.services.freshGrants).mockResolvedValue({ scopes: [], memberships: [{ spaceId: h.root.id, role: 'member' }],
    bus: false, pages: [], credentials: [] })
  await h.host.approveFreshGrants('new', resident, approved)
  expect(h.space.listMembers(h.root.id).find(member => member.principalId === resident)?.status).toBe('active')
})

it('stops after dependency withdrawal and closes the journal after admitted work settles', async () => {
  const h = await fixture()
  let available = true
  const host = new ServiceOffboardingHost(h.services, () => available)
  vi.mocked(h.services.controls.fenceOffboarding).mockImplementationOnce(async () => { available = false })
  await expect(host.freezeAndDrain(resident, fence)).rejects.toMatchObject({ stage: 'host-closed' })
  expect(h.services.logs.flush).not.toHaveBeenCalled()
  await expect(host.work(resident)).rejects.toMatchObject({ stage: 'host-closed' })
  available = true
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  vi.mocked(h.services.controls.fenceOffboarding).mockImplementationOnce(async () => { entered.resolve(undefined); await release.promise })
  const pending = host.freezeAndDrain(resident, fence)
  const outcome = pending.catch(error => error)
  await entered.promise
  const drain = host.drain()
  release.resolve(undefined)
  await drain
  expect(await outcome).toMatchObject({ stage: 'host-closed' })
  await expect(host.work(resident)).rejects.toMatchObject({ stage: 'host-closed' })
})

it('validates pagination configuration and requires backend log path resolution', async () => {
  const h = await fixture()
  expect(OffboardingHostConfig({ factPageSize: 3 })).toEqual({ factPageSize: 3 })
  expect(() => OffboardingHostConfig({ factPageSize: 0 })).toThrow()
  expect(() => OffboardingHostConfig({ factPageSize: 1.5 })).toThrow()
  await expect(createOffboardingHostPlugin(h.services).apply(h.ctx, { factPageSize: 2 }))
    .rejects.toMatchObject({ stage: 'session-log-paths-unavailable' })
  await h.domain.close()
  await h.grants.close()
  await expect(registerOffboardingHost(h.ctx, { ...h.services, factPageSize: 0 })).rejects.toMatchObject({ stage: 'fact-page-size' })
  const reopened = await h.ctx.storageDomain.open(commitmentDomainSpec)
  await reopened.close()
})

it('checks circle and librarian source access again before private draft publication', async () => {
  const h = await fixture()
  const fact: MemoryFact = { id: FactId('fact'), statement: 'Sensitive fact', entities: [], validFrom: new Date(0),
    source: { session: SessionId('source'), seq: 1 }, trust: 'internal' }
  vi.spyOn(h.space, 'sessionBindings').mockReturnValue(
    [{ sessionId: 'source', pageId: h.task.page.id }] as ReturnType<SpaceRegistry['sessionBindings']>)
  vi.mocked(h.services.memory.listCurrent).mockResolvedValue({ items: [fact] })
  vi.mocked(h.services.inbox.postSystemAlert).mockResolvedValue({ created: true } as Awaited<ReturnType<
    OffboardingHostServices['inbox']['postSystemAlert']>>)
  const create = h.space.createPage.bind(h.space)
  vi.spyOn(h.space, 'createPage').mockImplementationOnce(async (input, authorize) => {
    vi.spyOn(h.space, 'sessionBindings').mockReturnValue([])
    return create(input, authorize)
  })
  await expect(h.host.exportKnowledgeDraft('private', record)).rejects.toMatchObject({ stage: 'source-access-changed' })
  expect(h.space.listPages(h.root.id).some(page => page.title.startsWith('Knowledge draft:'))).toBe(false)
  vi.spyOn(h.space, 'getPage').mockReturnValueOnce(undefined)
  await expect(h.host.exportKnowledgeDraft('private', record)).rejects.toMatchObject({ stage: 'draft-parent-unavailable' })
})

it('excludes facts that are invalidated, unreadable to a circle member, or not copyable by the librarian', async () => {
  const h = await fixture()
  const fact: MemoryFact = { id: FactId('fact'), statement: 'Sensitive fact', entities: [], validFrom: new Date(0),
    source: { session: SessionId('source'), seq: 1 }, trust: 'internal' }
  vi.spyOn(h.space, 'sessionBindings').mockReturnValue(
    [{ sessionId: 'source', pageId: h.task.page.id }] as ReturnType<SpaceRegistry['sessionBindings']>)
  vi.mocked(h.services.memory.listCurrent).mockResolvedValue({ items: [fact] })
  vi.mocked(h.services.inbox.postSystemAlert).mockResolvedValue({ created: true } as Awaited<ReturnType<
    OffboardingHostServices['inbox']['postSystemAlert']>>)
  vi.mocked(h.services.memory.hasCurrentFact).mockResolvedValue(false)
  await h.host.exportKnowledgeDraft('invalid', record)
  const drafts = () => h.space.listPages(h.root.id).filter(page => page.title.startsWith('Knowledge draft:'))
  expect(h.space.resolveReadableRevision(drafts()[0]!.id, 'owner')?.text).toContain('"facts":[]')
  vi.mocked(h.services.memory.hasCurrentFact).mockResolvedValue(true)
  vi.spyOn(h.services.org, 'assignments').mockReturnValue([])
  await h.host.exportKnowledgeDraft('no-readers', record)
  vi.spyOn(h.services.org, 'assignments').mockReturnValue([{ roleId: RoleId('lead'),
    member: { kind: 'agent', resident: ResidentId('reader') }, since: 0 },
  { roleId: RoleId('old'), member: { kind: 'human', principal: 'owner' }, since: 0, until: 1 }])
  await h.host.exportKnowledgeDraft('missing-member-access', record)
  vi.spyOn(h.services.org, 'assignments').mockReturnValue([{ roleId: RoleId('lead'),
    member: { kind: 'human', principal: 'owner' }, since: 0 }])
  const assert = h.space.assertPageAction.bind(h.space)
  const { SpaceStateError } = await import('@moonweaveai/dsh-space')
  vi.spyOn(h.space, 'assertPageAction').mockImplementation((page, actor, action, revision) => {
    if (action === 'copy') throw new SpaceStateError('page/forbidden', 'copy denied')
    return assert(page, actor, action, revision)
  })
  await h.host.exportKnowledgeDraft('no-copy', record)
  vi.mocked(h.space.assertPageAction).mockImplementation((page, actor, action, revision) => {
    if (action === 'copy') throw new Error('ACL storage failed')
    return assert(page, actor, action, revision)
  })
  await expect(h.host.exportKnowledgeDraft('unknown-copy-rights', record)).rejects.toThrow('ACL storage failed')
})

it.each(['assembly', 'probation', 'offboarding', 'archived'] as const)(
  'rejects an agent successor whose workforce record is %s', async (state) => {
    const h = await fixture()
    const next = ResidentId('next')
    vi.mocked(h.services.org.coordinatorOf).mockReturnValue({ kind: 'agent', resident: next })
    vi.mocked(h.services.workforce.record).mockImplementation(id => id === next ? { ...record, residentId: next, state } : record)
    await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
  })

it('rejects an agent successor still being assembled or checked during reconciliation', async () => {
  const h = await fixture()
  const next = ResidentId('next')
  vi.mocked(h.services.org.coordinatorOf).mockReturnValue({ kind: 'agent', resident: next })
  vi.mocked(h.services.workforce.record).mockImplementation(id => id === resident ? record : undefined)
  expect(await h.host.successor(record)).toEqual({ kind: 'agent', resident: next })
  vi.mocked(h.services.workforce.assembling).mockReturnValue(true)
  await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
  vi.mocked(h.services.workforce.assembling).mockReturnValue(false)
  h.admission.beginReconciliation()
  await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
  h.admission.endReconciliation()
  expect(await h.host.successor(record)).toEqual({ kind: 'agent', resident: next })
})

it('moves on with an owner alert when a paused successor cannot receive the handoff notice', async () => {
  const h = await fixture()
  const task = (await h.host.work(resident))[0]!
  const to = { kind: 'agent' as const, resident: ResidentId('next') }
  const undelivered = Object.assign(new Error('Resident admission is paused.'), { code: 'delivery-failed' })
  vi.mocked(h.services.bus.handoff).mockRejectedValue(undelivered)
  await expect(h.host.notifyHandoff('key', task, resident, to)).rejects.toBe(undelivered)
  vi.mocked(h.services.duties.isPaused).mockReturnValue(true)
  vi.mocked(h.services.inbox.postSystemAlert).mockResolvedValue({ created: true } as Awaited<ReturnType<
    OffboardingHostServices['inbox']['postSystemAlert']>>)
  await h.host.notifyHandoff('key', task, resident, to)
  expect(h.services.inbox.postSystemAlert).toHaveBeenCalledWith(expect.objectContaining({
    source: 'workforce-handoff-undelivered', incidentId: 'key', to: ['owner'],
  }))
  const refused = Object.assign(new Error('Pair limit reached.'), { code: 'rate-limited' })
  vi.mocked(h.services.bus.handoff).mockRejectedValue(refused)
  await expect(h.host.notifyHandoff('key', task, resident, to)).rejects.toBe(refused)
})

it('accepts a named active successor and rejects removed human successors', async () => {
  const h = await fixture()
  const destination = h.services.destination(record.circleId, record.residentId)
  const next = await h.space.inviteMember(h.root.id, 'owner', 'Successor', 'member', 'password')
  vi.mocked(h.services.destination).mockReturnValue({ ...destination, successor: { kind: 'human', principal: next.principalId } })
  expect(await h.host.successor(record)).toEqual({ kind: 'human', principal: next.principalId })
  await h.space.removeMember(h.root.id, 'owner', next.principalId)
  await expect(h.host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
})

it('resolves operational services from the injected composition', async () => {
  const h = await fixture()
  const bindings = [
    ['workforce', h.services.workforce], ['residents', h.services.residents], ['residentControls', h.services.controls],
    ['org', h.services.org], ['spaceRegistry', h.services.space], ['agentBus', h.services.bus],
    ['humanInbox', h.services.inbox], ['memory', h.services.memory], ['sessionPersistence', h.services.logs],
    ['duties', h.services.duties],
  ] as const
  for (const [name, service] of bindings) {
    if (h.ctx.get(name) === undefined) h.ctx.provide(name, service as never)
  }
  await h.domain.close()
  await h.grants.close()
  await h.ctx.plugin(Loader)
  h.ctx.loader.builtins.include = Include
  h.ctx.loader.builtins['test-offboarding-host'] = createOffboardingHostPlugin(h.services)
  const tree = new Include(h.ctx, { path: new URL('./fixtures/offboarding-host.cordis.yml', import.meta.url).href })
  await h.ctx.effect(() => tree[Service.init]())
  await tree.await()
  await tree.resolve('offboarding-host').fiber!.await()
  expect(h.ctx.workforceOffboardingHost).toBeInstanceOf(ServiceOffboardingHost)
  await h.ctx.fiber.dispose()
})

it('includes assigned tasks without an agreement and transfers their original page revision', async () => {
  const h = await fixture()
  const legacy = await h.space.createPage({ spaceId: h.root.id, title: 'Legacy task', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: resident, actorId: 'owner' })
  const work = (await h.host.work(resident)).find(item => item.id === legacy.page.id)!
  expect(work).toBeDefined()
  await h.host.transfer('legacy', work, resident, { kind: 'human', principal: 'owner' })
  expect(h.space.snapshot(h.root.id).taskMeta.find(item => item.pageId === legacy.page.id)?.ownerPrincipalId).toBe('owner')
  await h.host.transfer('legacy', work, resident, { kind: 'human', principal: 'owner' })
})

it('rejects captured task principals or spaces that change before transfer and delegates seat ownership', async () => {
  const h = await fixture()
  const task = (await h.host.work(resident))[0]!
  const decoded: object = JSON.parse(task.revision)
  const brand = (value: object) => JSON.stringify(value) as typeof task.revision
  await expect(h.host.transfer('space', { ...task, revision: brand({ ...decoded, spaceId: 'other' }) }, resident,
    { kind: 'human', principal: 'owner' })).rejects.toMatchObject({ stage: 'task-space-changed' })
  const mapped = new ServiceOffboardingHost({ ...h.services, spacePrincipal: () => 'changed' })
  await expect(mapped.transfer('owner', task, resident, { kind: 'human', principal: 'owner' }))
    .rejects.toMatchObject({ stage: 'task-owner-association-changed' })
  const successor = ResidentId('successor')
  await h.host.transfer('agent', task, resident, { kind: 'agent', resident: successor })
  expect(h.space.snapshot(h.root.id).taskMeta.find(item => item.pageId === task.id)?.ownerPrincipalId).toBe(successor)
  const seat = { kind: 'seat' as const, id: 'lead' as typeof task.id, revision: '0' as typeof task.revision }
  await expect(h.host.transfer('seat', seat, resident, { kind: 'human', principal: 'owner' })).rejects.toThrow('unused seat')
  // An invalid persisted discriminator reaches the exhaustive failure without selecting an owning service.
  await expect(h.host.transfer('invalid', Object.assign({}, task, { kind: 'invalid' }), resident,
    { kind: 'human', principal: 'owner' })).rejects.toThrow()
})

it('preserves an existing commitment owner and rejects malformed ownership inventory', async () => {
  const h = await fixture()
  const second = ResidentId('second')
  const original = h.commitment
  await h.commitments.handoff('prior', original, { kind: 'agent', resident: second })
  const work = (await h.host.work(second)).find(item => item.kind === 'commitment')!
  await h.host.transfer('next', work, second, { kind: 'human', principal: 'owner' })
  const record = JSON.parse(work.revision) as typeof original
  const revision = (value: object) => JSON.stringify(value) as typeof work.revision
  await expect(h.host.transfer('wrong-resident', work, resident, { kind: 'human', principal: 'owner' }))
    .rejects.toMatchObject({ stage: 'commitment-inventory' })
  await expect(h.host.transfer('wrong-human', { ...work, revision: revision({ ...record, owner: { kind: 'human', principal: 'owner' } }) },
    second, { kind: 'human', principal: 'owner' })).rejects.toMatchObject({ stage: 'commitment-inventory' })
})

it('revokes stored credential grants and issues only names on the new approval', async () => {
  const h = await fixture()
  const oldId = await h.credentials.issue(resident, 'vault/api', approved)
  expect(h.credentials.allows(resident, oldId)).toBe(true)
  vi.mocked(h.services.bus.revokeResident).mockRejectedValueOnce(new Error('bus down'))
  await expect(h.host.revoke('key', resident)).rejects.toThrow('bus down')
  expect(h.credentials.allows(resident, oldId)).toBe(false)
  await h.host.revoke('key', resident)
  expect(h.credentials.allows(resident, oldId)).toBe(false)
  vi.mocked(h.services.freshGrants).mockResolvedValue({ scopes: [], memberships: [], bus: false, pages: [],
    credentials: ['vault/api'] })
  await h.host.approveFreshGrants('new', resident, approved)
  const active = h.credentials.grantsFor(resident).filter(grant => grant.state === 'active')
  expect(active.map(grant => grant.credential)).toEqual(['vault/api'])
  expect(active[0]?.id).not.toBe(oldId)
  expect(h.credentials.allows(resident, oldId)).toBe(false)
  expect(h.credentials.allows(resident, active[0]!.id)).toBe(true)
  vi.spyOn(h.credentials, 'install').mockRejectedValueOnce(new Error('grant store failed'))
  vi.mocked(h.services.residents.amendCharter).mockClear()
  await expect(h.host.approveFreshGrants('bad', resident, approved)).rejects.toThrow('grant store failed')
  expect(h.services.residents.amendCharter).not.toHaveBeenCalled()
})

it('freezes residents left in offboarding before the host is published', async () => {
  const real = await setup({ withOffboarder: false })
  contexts.push(real.ctx)
  const stuckResident = await activeResident(real)
  const proposal = await real.workforce.proposeOffboarding(stuckResident.residentId, { kind: 'other', detail: 'stop' }, workforceOwner)
  await expect(real.workforce.offboard(proposal.id, await ownerApproves(real, proposal.inboxItemId)))
    .rejects.toMatchObject({ code: 'offboarding-incomplete', cause: { code: 'offboarding-provider-unavailable' } })
  const stuck = real.workforce.record(stuckResident.residentId)!
  expect(stuck.state).toBe('offboarding')
  const h = await fixture()
  const frozen = new Set<string>()
  const admitted: string[] = []
  const admit = (id: string): 'allowed' | 'blocked' => {
    if (frozen.has(id)) return 'blocked'
    admitted.push(id)
    return 'allowed'
  }
  const other = ResidentId('still-active')
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  vi.mocked(h.services.controls.fenceOffboarding).mockImplementation(async (id) => {
    entered.resolve(undefined)
    await release.promise
    frozen.add(String(id))
  })
  vi.mocked(h.services.workforce.records).mockReturnValue([
    { ...stuck, history: [
      ...stuck.history,
      { kind: 'transition', seq: 90, from: 'offboarding', to: 'active', at: 2,
        by: { kind: 'agent', resident: stuck.residentId } },
      { kind: 'review', seq: 91, period: '2026-W46', outcome: 'meets', at: 3 },
    ] },
    { ...stuck, residentId: other, state: 'active' },
  ])
  expect(admit(stuck.residentId)).toBe('allowed')
  await h.domain.close()
  await h.grants.close()
  const pending = registerOffboardingHost(h.ctx, h.services)
  await entered.promise
  expect(h.ctx.get('workforceOffboardingHost')).toBeUndefined()
  expect(frozen.has(stuck.residentId)).toBe(false)
  release.resolve(undefined)
  const host = await pending
  expect(h.ctx.workforceOffboardingHost).toBe(host)
  expect(admit(stuck.residentId)).toBe('blocked')
  expect(frozen.has(String(other))).toBe(false)
  expect(admitted).toEqual([stuck.residentId])
  expect(h.services.duties.pause).toHaveBeenCalledWith(stuck.residentId, 'approved workforce offboarding', {
    kind: 'human', principal: 'owner',
  })
  expect(h.services.duties.pause).toHaveBeenCalledTimes(1)
})

it('refuses an agent successor that budget does not admit', async () => {
  const h = await fixture()
  const successor: MemberRef = { kind: 'agent', resident: ResidentId('successor') }
  vi.mocked(h.services.org.coordinatorOf).mockReturnValue(successor)
  let refusal: string | undefined = 'Resident has no budget account.'
  const host = new ServiceOffboardingHost({ ...h.services, budget: { admissionRefusal: () => refusal },
    destination: vi.fn(() => ({ actor: 'owner', librarian: 'owner', spaceId: h.root.id, handoffThread: ThreadId('handoff') })) })
  await expect(host.successor(record)).rejects.toMatchObject({ stage: 'successor-inactive' })
  refusal = undefined
  await expect(host.successor(record)).resolves.toEqual(successor)
})

it('refuses resident credential reads while startup reconciliation is pending and allows them after', async () => {
  const h = await fixture()
  await h.domain.close()
  await h.grants.close()
  const admission = new WorkforceAdmission({ record: () => undefined, assembling: () => false })
  h.ctx.provide('workforceAdmission', admission)
  const credentials = new MemoryCredentials(h.ctx, { VAULT_API: 'secret' })
  h.ctx.provide('agents', { currentInitiator: () => ({ id: 'session', session: { header: { id: 'session' } } }) } as never)
  h.ctx.provide('residentBindings', { boundResidentId: () => resident } as never)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  vi.mocked(h.services.controls.fenceOffboarding).mockImplementation(async () => {
    entered.resolve(undefined)
    await release.promise
  })
  vi.mocked(h.services.workforce.records).mockReturnValue([record])
  const pending = registerOffboardingHost(h.ctx, h.services)
  await entered.promise
  expect(await credentials.resolve(credentialRef('VAULT_API'))).toBeUndefined()
  release.resolve(undefined)
  const host = await pending
  expect(host).toBeDefined()
  expect(admission.reconciling()).toBe(false)
  expect(await credentials.resolve(credentialRef('VAULT_API'))).toMatchObject({ value: 'secret' })
  await h.ctx.workforceCredentialGrants.install(ResidentId('someone-else'), approved, ['VAULT_API'])
  expect(await credentials.resolve(credentialRef('VAULT_API'))).toBeUndefined()
  await h.ctx.workforceCredentialGrants.install(resident, approved, ['VAULT_API'])
  expect(await credentials.resolve(credentialRef('VAULT_API'))).toMatchObject({ value: 'secret' })
})

it.each([
  { history: [] },
  { history: [{ kind: 'transition' as const, seq: 1, from: 'active' as const, to: 'offboarding' as const, at: 1,
    by: { kind: 'agent' as const, resident } }] },
  { history: [{ kind: 'transition' as const, seq: 1, from: 'active' as const, to: 'offboarding' as const, at: 1,
    by: { kind: 'human' as const, principal: 'owner' } }] },
])('does not publish the host when an offboarding record has no human approval', async ({ history }) => {
  const h = await fixture()
  await h.domain.close()
  await h.grants.close()
  vi.mocked(h.services.workforce.records).mockReturnValue([{ ...record, history }])
  await expect(registerOffboardingHost(h.ctx, h.services)).rejects.toMatchObject({ stage: 'approval' })
  expect(h.ctx.get('workforceOffboardingHost')).toBeUndefined()
  expect(h.services.duties.pause).not.toHaveBeenCalled()
  expect(h.services.controls.fenceOffboarding).not.toHaveBeenCalled()
})

it('does not publish the host when pausing duties fails', async () => {
  const h = await fixture()
  await h.domain.close()
  await h.grants.close()
  vi.mocked(h.services.duties.pause).mockRejectedValueOnce(new Error('pause failed'))
  await expect(registerOffboardingHost(h.ctx, h.services)).rejects.toThrow('pause failed')
  expect(h.ctx.get('workforceOffboardingHost')).toBeUndefined()
  expect(h.services.controls.fenceOffboarding).not.toHaveBeenCalled()
  const reopened = await h.ctx.storageDomain.open(commitmentDomainSpec)
  await reopened.close()
  const grants = await h.ctx.storageDomain.open(credentialGrantDomainSpec)
  await grants.close()
})

it('closes the commitment domain when the credential-grant domain is already open', async () => {
  const h = await fixture()
  await h.domain.close()
  await expect(registerOffboardingHost(h.ctx, h.services)).rejects.toMatchObject({ code: 'already-open' })
  expect(h.ctx.get('workforceOffboardingHost')).toBeUndefined()
  const reopened = await h.ctx.storageDomain.open(commitmentDomainSpec)
  await reopened.close()
})

it.each([undefined, 'unsupported'])('rejects persistence backends without usable read-only log paths (%s)', async (value) => {
  const h = await fixture()
  h.ctx.provide('sessionPersistence', Object.assign(Object.create(null), {
    flush: async () => undefined, list: async () => [], resolveCurrentLog: value,
  }))
  await expect(createOffboardingHostPlugin(h.services).apply(h.ctx, { factPageSize: 2 }))
    .rejects.toMatchObject({ stage: 'session-log-paths-unavailable' })
})

it('does not revise an already restored charter when a later grant step needs retry', async () => {
  const h = await fixture()
  const scopes = [{ scope: { kind: 'space-page' as const, id: h.task.page.id }, access: 'write' as const }]
  vi.mocked(h.services.freshGrants).mockResolvedValue({
    scopes, memberships: [], bus: true, pages: [], credentials: [],
  })
  vi.mocked(h.services.residents.amendCharter).mockImplementation(async () => {
    const restored = { ...h.view, charterRevision: 2, charter: { ...h.view.charter, revision: 2, scopes } }
    vi.mocked(h.services.residents.get).mockReturnValue(restored)
    return restored
  })
  vi.mocked(h.services.bus.restoreResident).mockRejectedValueOnce(new Error('bus unavailable'))
  await expect(h.host.approveFreshGrants('rehire-retry', resident, approved)).rejects.toThrow('bus unavailable')
  await h.host.approveFreshGrants('rehire-retry', resident, approved)
  expect(h.services.residents.amendCharter).toHaveBeenCalledExactlyOnceWith(resident, { scopes }, 1, approved)
})
