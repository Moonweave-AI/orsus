/**
 * Unit, transactional-atomicity, lease/fencing, reconciliation, and cross-process
 * SQLite replay tests for the K02 authority and execution contract.
 */

import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import Storage from '@moonweaveai/orsus-storage'
import { SqliteStorageBackend } from '@moonweaveai/orsus-storage-sqlite'
import {
  AuthorityError,
  CausationId,
  CommandAction,
  CommandScope,
  DomainFacility,
  EnvironmentId,
  ExternalOutcomeUnknownError,
  FencingToken,
  IdempotencyKey,
  LeaseId,
  OrgId,
  OutboxEventId,
  PolicyRevision,
  PrincipalId,
  RequestId,
  ResourceVersion,
  RevocationId,
  SessionId,
  SpaceId,
  TargetDigest,
  TaskId,
  TaskSeq,
  acquireOrRenewLease,
  canTransitionTaskState,
  canonicalJson,
  computeRequestDigest,
  defineDomain,
  deliverPendingOutbox,
  domainTable,
  executeIdempotentCommand,
  executionTables,
  findMatchingRevocation,
  intersectAuthority,
  markExternalOutcomeUnknown,
  parseAuthorityGrant,
  parseExecutionContext,
  propagateTaskCancellation,
  reconcileTaskOutcome,
  reconcileUnknownCommand,
  recordRevocation,
  requestTaskCancel,
  transitionTask,
  verifyPreExecute,
  type AuthorityGrant,
  type DomainTransaction,
  type ExecutionContext,
  type RevocationRecord,
} from '../src/index.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'

const execFileAsync = promisify(execFile)

const demoExecSpec = defineDomain({
  name: 'k02_exec_demo',
  version: 1,
  tables: {
    items: domainTable(z.object({ value: z.string(), version: z.number().int().nonnegative() })),
    ...executionTables(),
  },
})

const cleanups: (() => Promise<void>)[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeBudget(overrides: Partial<ExecutionContext['budget']> = {}): ExecutionContext['budget'] {
  return {
    maxTokens: 1000,
    maxWallMs: 30_000,
    maxActions: 10,
    maxCostUnits: 5,
    ...overrides,
  }
}

function makeCtx(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    actorPrincipalId: PrincipalId('actor-1'),
    delegatorPrincipalId: PrincipalId('delegator-1'),
    onBehalfOfPrincipalId: PrincipalId('owner-1'),
    orgId: OrgId('org-1'),
    spaceId: SpaceId('space-a'),
    sessionId: SessionId('session-1'),
    resourceVersion: ResourceVersion(1),
    action: CommandAction('item.write'),
    scope: [CommandScope('space:write')],
    sourceTrust: 'verified',
    environmentId: EnvironmentId('env-local'),
    requestId: RequestId('req-1'),
    idempotencyKey: IdempotencyKey('idem-1'),
    causationId: CausationId('cause-1'),
    policyRevision: PolicyRevision('pol-1'),
    budget: makeBudget(),
    deadline: 10_000,
    ...overrides,
  }
}

function makeGrant(overrides: Partial<AuthorityGrant> = {}): AuthorityGrant {
  return {
    principalId: PrincipalId('actor-1'),
    orgId: OrgId('org-1'),
    spaceId: SpaceId('space-a'),
    actions: [CommandAction('item.write'), CommandAction('item.read')],
    scopes: [CommandScope('space:write'), CommandScope('space:read')],
    budget: makeBudget({ maxTokens: 2000, maxWallMs: 60_000, maxActions: 20, maxCostUnits: 10 }),
    expiresAt: 20_000,
    policyRevision: PolicyRevision('pol-1'),
    sourceTrust: 'verified',
    humanApproved: true,
    ...overrides,
  }
}

async function openMemoryDomain(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(pool)
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  const domain = await facility.open(demoExecSpec)
  cleanups.push(async () => {
    await domain.close()
    await backend.close()
    await ctx.fiber.dispose()
  })
  return { pool, domain }
}

describe('authority context, delegation intersection, and pre-execute verification', () => {
  it('validates all 17 required context fields and rejects forbidden non-authorizing claims', () => {
    const raw = makeCtx()
    const parsed = parseExecutionContext(raw)
    expect(parsed).toEqual(raw)
    expect(Object.keys(parsed)).toHaveLength(17)

    const missing = { ...raw } as Record<string, unknown>
    delete missing['causationId']
    expect(() => parseExecutionContext(missing)).toThrow(AuthorityError)

    for (const forbiddenKey of ['displayName', 'role', 'roleName', 'email', 'message', 'annotations']) {
      expect(() => parseExecutionContext({ ...raw, [forbiddenKey]: 'admin' })).toThrow(/non-authorizing/)
      expect(() => parseAuthorityGrant({ ...makeGrant(), [forbiddenKey]: 'owner@example.com' })).toThrow(/non-authorizing/)
    }

    expect(() => parseAuthorityGrant({ ...makeGrant(), sourceTrust: 'untrusted' })).toThrow(/untrusted/)
    expect(() => PrincipalId('')).toThrow(AuthorityError)
    expect(() => SpaceId('bad\0space')).toThrow(AuthorityError)
    expect(() => ResourceVersion(-1)).toThrow(AuthorityError)
    expect(() => FencingToken(0)).toThrow(AuthorityError)
    expect(() => TaskSeq(0)).toThrow(AuthorityError)
  })

  it('intersects delegated authority strictly without widening actions, scopes, budget, expiry, or human approval', () => {
    const parent = makeGrant({
      actions: [CommandAction('item.read'), CommandAction('item.write')],
      scopes: [CommandScope('space:read'), CommandScope('space:write')],
      budget: makeBudget({ maxTokens: 500, maxWallMs: null, maxActions: 5, maxCostUnits: 2 }),
      expiresAt: 5_000,
      sourceTrust: 'verified',
      humanApproved: false,
    })
    const child = makeGrant({
      principalId: PrincipalId('child-1'),
      actions: [CommandAction('item.write'), CommandAction('item.delete')],
      scopes: [CommandScope('space:write'), CommandScope('admin:all')],
      budget: makeBudget({ maxTokens: null, maxWallMs: 10_000, maxActions: 10, maxCostUnits: 1 }),
      expiresAt: 9_000,
      sourceTrust: 'internal',
      humanApproved: true,
    })
    const narrowed = intersectAuthority(parent, child, 1_000)
    expect(narrowed.principalId).toBe('child-1')
    expect(narrowed.actions).toEqual(['item.write'])
    expect(narrowed.scopes).toEqual(['space:write'])
    expect(narrowed.budget).toEqual({ maxTokens: 500, maxWallMs: 10_000, maxActions: 5, maxCostUnits: 1 })
    expect(narrowed.expiresAt).toBe(5_000)
    expect(narrowed.sourceTrust).toBe('internal')
    expect(narrowed.humanApproved).toBe(false)

    expect(() => intersectAuthority(parent, { ...child, spaceId: SpaceId('space-b') }, 1_000)).toThrow(/org or space/)
    expect(() => intersectAuthority(parent, { ...child, policyRevision: PolicyRevision('pol-2') }, 1_000)).toThrow(/policyRevision/)
    expect(() => intersectAuthority(parent, { ...child, actions: [CommandAction('item.delete')] }, 1_000)).toThrow(/zero permitted actions/)
    expect(() => intersectAuthority(parent, child, 5_000)).toThrow(/expired/)
  })

  it('fails closed on every pre-execute drift, budget, trust, revocation, and lease condition', () => {
    const ctx = makeCtx()
    const grant = makeGrant()
    const expected = {
      targetDigest: TargetDigest('sha256:abc'),
      policyRevision: PolicyRevision('pol-1'),
      resourceVersion: ResourceVersion(1),
      leaseId: LeaseId('lease-1'),
      fencingToken: FencingToken(2),
      activeGrant: grant,
    }
    const baseSnapshot = {
      targetDigest: TargetDigest('sha256:abc'),
      policyRevision: PolicyRevision('pol-1'),
      resourceVersion: ResourceVersion(1),
      lease: { leaseId: LeaseId('lease-1'), fencingToken: FencingToken(2), expiresAt: 5_000 },
      revocations: [] as readonly RevocationRecord[],
      nowMs: 2_000,
    }

    expect(verifyPreExecute(ctx, expected, baseSnapshot)).toEqual({ ok: true })
    expect(verifyPreExecute(ctx, {
      ...expected,
      requireHumanApproval: true,
      activeGrant: makeGrant({ humanApproved: false }),
    }, baseSnapshot)).toMatchObject({ ok: false, code: 'human-approval-required' })
    expect(verifyPreExecute(ctx, {
      ...expected,
      requireHumanApproval: true,
      activeGrant: makeGrant({ humanApproved: true }),
    }, baseSnapshot)).toEqual({ ok: true })
    expect(verifyPreExecute(ctx, {
      ...expected,
      requireHumanApproval: false,
      activeGrant: makeGrant({ humanApproved: false }),
    }, baseSnapshot)).toEqual({ ok: true })
    expect(verifyPreExecute(ctx, {
      ...expected,
      activeGrant: makeGrant({ humanApproved: false }),
    }, baseSnapshot)).toEqual({ ok: true })
    expect(verifyPreExecute(makeCtx({ sourceTrust: 'untrusted' }), expected, baseSnapshot)).toMatchObject({ ok: false, code: 'untrusted-source' })
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, nowMs: 10_001 })).toMatchObject({ ok: false, code: 'deadline-exceeded' })
    expect(verifyPreExecute(ctx, { ...expected, activeGrant: makeGrant({ expiresAt: 2_000 }) }, baseSnapshot)).toMatchObject({ ok: false, code: 'grant-expired' })
    expect(verifyPreExecute(ctx, { ...expected, activeGrant: makeGrant({ spaceId: SpaceId('space-b') }) }, baseSnapshot)).toMatchObject({ ok: false, code: 'scope-mismatch' })
    expect(verifyPreExecute(makeCtx({ action: CommandAction('item.purge') }), expected, baseSnapshot)).toMatchObject({ ok: false, code: 'action-denied' })
    expect(verifyPreExecute(makeCtx({ scope: [CommandScope('admin:root')] }), expected, baseSnapshot)).toMatchObject({ ok: false, code: 'scope-denied' })
    expect(verifyPreExecute(makeCtx({ budget: makeBudget({ maxTokens: null }) }), expected, baseSnapshot)).toMatchObject({ ok: false, code: 'budget-exceeded' })
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, targetDigest: TargetDigest('sha256:drift') })).toMatchObject({ ok: false, code: 'target-drift' })
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, policyRevision: PolicyRevision('pol-2') })).toMatchObject({ ok: false, code: 'policy-revision-drift' })
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, resourceVersion: ResourceVersion(2) })).toMatchObject({ ok: false, code: 'resource-version-conflict' })
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, lease: undefined })).toMatchObject({ ok: false, code: 'lease-invalid' })
    expect(verifyPreExecute(ctx, expected, {
      ...baseSnapshot,
      lease: { leaseId: LeaseId('lease-1'), fencingToken: FencingToken(1), expiresAt: 5_000 },
    })).toMatchObject({ ok: false, code: 'lease-invalid' })
    expect(verifyPreExecute(ctx, expected, {
      ...baseSnapshot,
      lease: { leaseId: LeaseId('lease-1'), fencingToken: FencingToken(2), expiresAt: 2_000 },
    })).toMatchObject({ ok: false, code: 'lease-invalid' })

    const rev: RevocationRecord = {
      revocationId: RevocationId('rev-1'),
      orgId: OrgId('org-1'),
      spaceId: SpaceId('space-a'),
      principalId: PrincipalId('delegator-1'),
      sessionId: null,
      leaseId: null,
      scope: null,
      revokedAt: 1_500,
      reason: 'delegator revoked',
      policyRevision: PolicyRevision('pol-1'),
    }
    expect(verifyPreExecute(ctx, expected, { ...baseSnapshot, revocations: [rev] })).toMatchObject({ ok: false, code: 'revoked' })

    // Q02-02: activeGrant.principalId must match executing actor (even when humanApproved is true),
    // and direct revocation checks match the grant holder principal too.
    const grantForA = makeGrant({ principalId: PrincipalId('principal-a'), humanApproved: true })
    const actorB = makeCtx({ actorPrincipalId: PrincipalId('principal-b') })
    expect(verifyPreExecute(actorB, { ...expected, requireHumanApproval: true, activeGrant: grantForA }, baseSnapshot))
      .toMatchObject({ ok: false, code: 'principal-mismatch' })
    const revokedA: RevocationRecord = { ...rev, revocationId: RevocationId('rev-a'), principalId: PrincipalId('principal-a') }
    expect(verifyPreExecute(actorB, { ...expected, requireHumanApproval: true, activeGrant: grantForA }, {
      ...baseSnapshot,
      revocations: [revokedA],
    })).toMatchObject({ ok: false, code: 'principal-mismatch' })
    expect(findMatchingRevocation(actorB, [revokedA], undefined, grantForA.principalId)).toEqual(revokedA)
    const actorA = makeCtx({ actorPrincipalId: PrincipalId('principal-a') })
    expect(verifyPreExecute(actorA, { ...expected, requireHumanApproval: true, activeGrant: grantForA }, baseSnapshot))
      .toEqual({ ok: true })
  })

  it('produces order-independent canonical JSON and request digests', () => {
    const a = canonicalJson({ b: 2, a: { y: true, x: [1, 2] } })
    const b = canonicalJson({ a: { x: [1, 2], y: true }, b: 2 })
    expect(a).toBe(b)
    expect(computeRequestDigest(CommandAction('item.write'), { b: 2, a: 1 }))
      .toBe(computeRequestDigest(CommandAction('item.write'), { a: 1, b: 2 }))
    expect(computeRequestDigest(CommandAction('item.write'), { a: 1 }))
      .not.toBe(computeRequestDigest(CommandAction('item.write'), { a: 2 }))
  })
})

describe('idempotent execution, transactional outbox, revocation, and reconciliation', () => {
  it('commits domain write, outbox event, and idempotency receipt atomically or leaves all absent', async () => {
    const { pool, domain } = await openMemoryDomain()
    const ctx = makeCtx()
    const expected = {
      targetDigest: TargetDigest('sha256:t1'),
      policyRevision: ctx.policyRevision,
      resourceVersion: ctx.resourceVersion,
      activeGrant: makeGrant(),
    }

    pool.failNextWrites = 1
    const baseSnapshot = {
      targetDigest: expected.targetDigest,
      policyRevision: ctx.policyRevision,
      resourceVersion: ctx.resourceVersion,
      nowMs: 1_000,
    }
    await expect(executeIdempotentCommand({
      domain,
      ctx,
      payload: { title: 'first', count: 1 },
      expected,
      snapshot: baseSnapshot,
      mutate: (tx) => {
        tx.table('items').put(`${ctx.spaceId}\0item-1`, { value: 'first', version: 2 })
        return {
          result: { saved: true },
          nextResourceVersion: ResourceVersion(2),
          outboxEvents: [{ eventId: OutboxEventId('evt-1'), topic: 'item.updated', payload: { id: 'item-1' } }],
        }
      },
    })).rejects.toThrow('injected write failure')

    expect(domain.table('items').size).toBe(0)
    expect(domain.table('outbox').size).toBe(0)
    expect(domain.table('idempotency').size).toBe(0)

    const mutateSpy = vi.fn((tx: DomainTransaction<typeof demoExecSpec>) => {
      tx.table('items').put(`${ctx.spaceId}\0item-1`, { value: 'first', version: 2 })
      return {
        result: { saved: true },
        nextResourceVersion: ResourceVersion(2),
        outboxEvents: [{ eventId: OutboxEventId('evt-1'), topic: 'item.updated', payload: { id: 'item-1' } }],
      }
    })
    const first = await executeIdempotentCommand({
      domain,
      ctx,
      payload: { title: 'first', count: 1 },
      expected,
      snapshot: baseSnapshot,
      mutate: mutateSpy,
    })
    expect(first).toMatchObject({ status: 'applied', applied: true, replayed: false, resourceVersion: 2 })

    // Replaying with semantically identical payload (reordered keys) returns stored receipt without mutating again.
    const replayed = await executeIdempotentCommand({
      domain,
      ctx,
      payload: { count: 1, title: 'first' },
      expected,
      snapshot: { ...baseSnapshot, nowMs: 1_100 },
      mutate: mutateSpy,
    })
    expect(replayed).toMatchObject({ status: 'applied', applied: true, replayed: true, resourceVersion: 2 })
    expect(mutateSpy).toHaveBeenCalledTimes(1)
    expect(domain.table('outbox').size).toBe(1)

    // Reusing the same idempotencyKey with a different payload conflicts loudly.
    await expect(executeIdempotentCommand({
      domain,
      ctx,
      payload: { title: 'tampered', count: 2 },
      expected,
      snapshot: { ...baseSnapshot, nowMs: 1_200 },
      mutate: mutateSpy,
    })).rejects.toMatchObject({ name: 'ExecutionError', code: 'idempotency-conflict' })

    // Identical idempotencyKey in a different space is strictly isolated.
    const spaceBCtx = makeCtx({ spaceId: SpaceId('space-b') })
    const spaceB = await executeIdempotentCommand({
      domain,
      ctx: spaceBCtx,
      payload: { title: 'in-b', count: 9 },
      expected: { ...expected, activeGrant: makeGrant({ spaceId: SpaceId('space-b') }) },
      snapshot: {
        targetDigest: expected.targetDigest,
        policyRevision: spaceBCtx.policyRevision,
        resourceVersion: spaceBCtx.resourceVersion,
        nowMs: 1_300,
      },
      mutate: (tx) => {
        tx.table('items').put(`${spaceBCtx.spaceId}\0item-1`, { value: 'in-b', version: 2 })
        return {
          result: { space: 'space-b' },
          nextResourceVersion: ResourceVersion(2),
          outboxEvents: [{ eventId: OutboxEventId('evt-1'), topic: 'item.updated', payload: { id: 'item-1' } }],
        }
      },
    })
    expect(spaceB).toMatchObject({ status: 'applied', applied: true, replayed: false })
    expect(domain.table('idempotency').size).toBe(2)
    expect(domain.table('outbox').size).toBe(2)
  })

  it('enforces immediate revocation per session and blocks replay of external_outcome_unknown until reconciled', async () => {
    const { domain } = await openMemoryDomain()
    await recordRevocation(domain, {
      revocationId: RevocationId('rev-session'),
      orgId: OrgId('org-1'),
      spaceId: SpaceId('space-a'),
      principalId: null,
      sessionId: SessionId('session-revoked'),
      leaseId: null,
      scope: null,
      revokedAt: 1_000,
      reason: 'session compromised',
      policyRevision: PolicyRevision('pol-1'),
    })

    const revokedCtx = makeCtx({ sessionId: SessionId('session-revoked'), idempotencyKey: IdempotencyKey('idem-rev') })
    await expect(executeIdempotentCommand({
      domain,
      ctx: revokedCtx,
      payload: { op: 'send' },
      expected: {
        targetDigest: TargetDigest('sha256:s1'),
        policyRevision: revokedCtx.policyRevision,
        resourceVersion: revokedCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s1'), policyRevision: revokedCtx.policyRevision, resourceVersion: revokedCtx.resourceVersion, nowMs: 1_050 },
      mutate: () => ({ result: null, nextResourceVersion: ResourceVersion(2), outboxEvents: [] }),
    })).rejects.toMatchObject({ name: 'AuthorityError', code: 'revoked' })

    const activeCtx = makeCtx({ sessionId: SessionId('session-ok'), idempotencyKey: IdempotencyKey('idem-ext') })
    await executeIdempotentCommand({
      domain,
      ctx: activeCtx,
      payload: { op: 'charge' },
      expected: {
        targetDigest: TargetDigest('sha256:s2'),
        policyRevision: activeCtx.policyRevision,
        resourceVersion: activeCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s2'), policyRevision: activeCtx.policyRevision, resourceVersion: activeCtx.resourceVersion, nowMs: 1_100 },
      mutate: () => ({
        result: { queued: true },
        nextResourceVersion: ResourceVersion(7),
        outboxEvents: [{ eventId: OutboxEventId('evt-ext'), topic: 'payment.charge', payload: { amount: 42 } }],
      }),
    })

    // Ambiguous external timeout marks outbox + idempotency entry external_outcome_unknown.
    const delivery = await deliverPendingOutbox(domain, {
      spaceId: activeCtx.spaceId,
      consumerId: 'stripe-adapter',
      deliveredBy: PrincipalId('worker-1'),
      nowMs: 1_200,
      handler: async () => {
        throw new ExternalOutcomeUnknownError('socket reset after HTTP request sent')
      },
    })
    expect(delivery.unknownOutcome).toEqual(['evt-ext'])

    // Blind replay must be refused until explicit reconciliation.
    await expect(executeIdempotentCommand({
      domain,
      ctx: activeCtx,
      payload: { op: 'charge' },
      expected: {
        targetDigest: TargetDigest('sha256:s2'),
        policyRevision: activeCtx.policyRevision,
        resourceVersion: activeCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s2'), policyRevision: activeCtx.policyRevision, resourceVersion: activeCtx.resourceVersion, nowMs: 1_250 },
      mutate: () => ({ result: { doubleCharge: true }, nextResourceVersion: ResourceVersion(8), outboxEvents: [] }),
    })).rejects.toMatchObject({
      name: 'ExecutionError',
      code: 'reconciliation-required',
      receipt: { status: 'external_outcome_unknown', applied: 'unknown', reconciliationRequired: true },
    })

    // Untrusted source cannot reconcile.
    await expect(reconcileUnknownCommand(domain, {
      spaceId: activeCtx.spaceId,
      idempotencyKey: activeCtx.idempotencyKey,
      resolution: 'confirmed-applied',
      reconciledBy: PrincipalId('external-webhook'),
      sourceTrust: 'untrusted',
      note: 'trust me',
      nowMs: 1_300,
    })).rejects.toMatchObject({ code: 'untrusted-source' })

    // Verified confirmed-applied preserves original resourceVersion (7) and enables safe replay.
    const reconciled = await reconcileUnknownCommand(domain, {
      spaceId: activeCtx.spaceId,
      idempotencyKey: activeCtx.idempotencyKey,
      resolution: 'confirmed-applied',
      reconciledBy: PrincipalId('ops-human'),
      sourceTrust: 'verified',
      note: 'ledger confirmed charge tx_99',
      nowMs: 1_350,
    })
    expect(reconciled).toMatchObject({ status: 'applied', applied: true, resourceVersion: 7 })

    const replayAfterReconcile = await executeIdempotentCommand({
      domain,
      ctx: activeCtx,
      payload: { op: 'charge' },
      expected: {
        targetDigest: TargetDigest('sha256:s2'),
        policyRevision: activeCtx.policyRevision,
        resourceVersion: activeCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s2'), policyRevision: activeCtx.policyRevision, resourceVersion: activeCtx.resourceVersion, nowMs: 1_400 },
      mutate: () => ({ result: { doubleCharge: true }, nextResourceVersion: ResourceVersion(8), outboxEvents: [] }),
    })
    expect(replayAfterReconcile).toMatchObject({ status: 'applied', replayed: true, resourceVersion: 7 })

    // Reconciled confirmed-applied marks outbox delivered; deliverPendingOutbox must NOT re-invoke handler.
    const confirmedHandler = vi.fn(async () => {})
    const afterConfirmed = await deliverPendingOutbox(domain, {
      spaceId: activeCtx.spaceId,
      consumerId: 'stripe-adapter-second',
      deliveredBy: PrincipalId('worker-2'),
      nowMs: 1_420,
      handler: confirmedHandler,
    })
    expect(afterConfirmed.skippedAcked).toContain('evt-ext')
    expect(confirmedHandler).not.toHaveBeenCalled()

    // confirmed-not-applied clears both the blocked idempotency entry and the stale outbox row
    // so an explicit retry emits only its fresh event without firing stale evt-retry.
    const retryCtx = makeCtx({ idempotencyKey: IdempotencyKey('idem-retry') })
    await executeIdempotentCommand({
      domain,
      ctx: retryCtx,
      payload: { op: 'notify' },
      expected: {
        targetDigest: TargetDigest('sha256:s3'),
        policyRevision: retryCtx.policyRevision,
        resourceVersion: retryCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s3'), policyRevision: retryCtx.policyRevision, resourceVersion: retryCtx.resourceVersion, nowMs: 1_500 },
      mutate: () => ({
        result: { sent: false },
        nextResourceVersion: ResourceVersion(2),
        outboxEvents: [{ eventId: OutboxEventId('evt-retry'), topic: 'mail.send', payload: {} }],
      }),
    })
    await markExternalOutcomeUnknown(domain, {
      spaceId: retryCtx.spaceId,
      idempotencyKey: retryCtx.idempotencyKey,
      reason: 'timeout',
      nowMs: 1_550,
    })
    await reconcileUnknownCommand(domain, {
      spaceId: retryCtx.spaceId,
      idempotencyKey: retryCtx.idempotencyKey,
      resolution: 'confirmed-not-applied',
      reconciledBy: PrincipalId('ops-human'),
      sourceTrust: 'internal',
      note: 'provider confirmed absent',
      nowMs: 1_600,
    })
    const staleEvents: string[] = []
    await deliverPendingOutbox(domain, {
      spaceId: retryCtx.spaceId,
      consumerId: 'mail-adapter',
      deliveredBy: PrincipalId('worker-1'),
      nowMs: 1_610,
      handler: async (event) => { staleEvents.push(event.eventId) },
    })
    expect(staleEvents).toEqual([])
    const retried = await executeIdempotentCommand({
      domain,
      ctx: retryCtx,
      payload: { op: 'notify' },
      expected: {
        targetDigest: TargetDigest('sha256:s3'),
        policyRevision: retryCtx.policyRevision,
        resourceVersion: retryCtx.resourceVersion,
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s3'), policyRevision: retryCtx.policyRevision, resourceVersion: retryCtx.resourceVersion, nowMs: 1_650 },
      mutate: () => ({
        result: { sent: true },
        nextResourceVersion: ResourceVersion(3),
        outboxEvents: [{ eventId: OutboxEventId('evt-retry-v2'), topic: 'mail.send', payload: {} }],
      }),
    })
    expect(retried).toMatchObject({ status: 'applied', applied: true, replayed: false, resourceVersion: 3 })
    const retriedEvents: string[] = []
    await deliverPendingOutbox(domain, {
      spaceId: retryCtx.spaceId,
      consumerId: 'mail-adapter',
      deliveredBy: PrincipalId('worker-1'),
      nowMs: 1_660,
      handler: async (event) => { retriedEvents.push(event.eventId) },
    })
    expect(retriedEvents).toEqual(['evt-retry-v2'])

    // Cross-org collision inside the same spaceId fails closed with scope-mismatch.
    await expect(executeIdempotentCommand({
      domain,
      ctx: makeCtx({ orgId: OrgId('org-other'), idempotencyKey: retryCtx.idempotencyKey }),
      payload: { op: 'notify' },
      expected: {
        targetDigest: TargetDigest('sha256:s3'),
        policyRevision: retryCtx.policyRevision,
        resourceVersion: retryCtx.resourceVersion,
        activeGrant: makeGrant({ orgId: OrgId('org-other') }),
      },
      snapshot: { targetDigest: TargetDigest('sha256:s3'), policyRevision: retryCtx.policyRevision, resourceVersion: retryCtx.resourceVersion, nowMs: 1_670 },
      mutate: () => ({ result: null, nextResourceVersion: ResourceVersion(4), outboxEvents: [] }),
    })).rejects.toMatchObject({ name: 'AuthorityError', code: 'scope-mismatch' })
  })
})

describe('long-task state machine, generational leases, and cancellation propagation', () => {
  it('enforces transition rules, fencing tokens, expiry takeover, seq monotonicity, and abort propagation', async () => {
    expect(canTransitionTaskState('queued', 'running')).toBe(true)
    expect(canTransitionTaskState('queued', 'external_outcome_unknown')).toBe(false)
    expect(canTransitionTaskState('terminal', 'running')).toBe(false)

    const { domain } = await openMemoryDomain()
    const spaceId = SpaceId('space-a')
    const orgId = OrgId('org-1')
    const taskId = TaskId('task-1')

    const lease1 = await acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-1'), leaseId: LeaseId('lease-1'), ttlMs: 1_000, nowMs: 100,
    })
    expect(lease1).toMatchObject({ state: 'queued', seq: 1, fencingToken: 1, leaseExpiresAt: 1_100 })

    // Second worker cannot steal an active lease.
    await expect(acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-2'), leaseId: LeaseId('lease-2'), ttlMs: 1_000, nowMs: 500,
    })).rejects.toMatchObject({ code: 'lease-held' })

    // Same-owner renewal keeps fencingToken 1 and bumps seq.
    const renewed = await acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-1'), leaseId: LeaseId('lease-1'), ttlMs: 1_000, nowMs: 600,
      renewFencingToken: FencingToken(1),
    })
    expect(renewed).toMatchObject({ seq: 2, fencingToken: 1, leaseExpiresAt: 1_600 })

    // Walk queued -> running -> waiting_input_or_approval -> running.
    const running = await transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-1'), fencingToken: FencingToken(1), expectedSeq: TaskSeq(2), to: 'running', nowMs: 700,
    })
    expect(running).toMatchObject({ state: 'running', seq: 3 })
    await expect(transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-1'), fencingToken: FencingToken(1), expectedSeq: TaskSeq(2), to: 'waiting_input_or_approval', nowMs: 750,
    })).rejects.toMatchObject({ code: 'seq-conflict' })

    const waiting = await transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-1'), fencingToken: FencingToken(1), expectedSeq: TaskSeq(3), to: 'waiting_input_or_approval', nowMs: 800,
    })
    expect(waiting).toMatchObject({ state: 'waiting_input_or_approval', seq: 4 })

    // After expiry, worker-2 takes over with fencingToken 2; stale worker-1 token 1 is rejected forever.
    const lease2 = await acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-2'), leaseId: LeaseId('lease-2'), ttlMs: 2_000, nowMs: 2_000,
    })
    expect(lease2).toMatchObject({ fencingToken: 2, seq: 5, leaseId: 'lease-2' })

    await expect(transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-1'), fencingToken: FencingToken(1), expectedSeq: TaskSeq(5), to: 'running', nowMs: 2_100,
    })).rejects.toMatchObject({ code: 'stale-fencing-token' })

    // Cancel propagation sets AbortSignal and prevents command execution under the cancelled task.
    const cancelled = await requestTaskCancel(domain, { spaceId, taskId, nowMs: 2_200 })
    expect(cancelled).toMatchObject({ state: 'cancel_requested', seq: 6 })
    const controller = new AbortController()
    expect(propagateTaskCancellation(cancelled, controller)).toBe(true)
    expect(controller.signal.aborted).toBe(true)

    const cancelCtx = makeCtx({ idempotencyKey: IdempotencyKey('idem-after-cancel') })
    await expect(executeIdempotentCommand({
      domain,
      ctx: cancelCtx,
      payload: { step: 2 },
      expected: {
        targetDigest: TargetDigest('sha256:c1'),
        policyRevision: cancelCtx.policyRevision,
        resourceVersion: cancelCtx.resourceVersion,
        leaseId: LeaseId('lease-2'),
        fencingToken: FencingToken(2),
        activeGrant: makeGrant(),
      },
      snapshot: { targetDigest: TargetDigest('sha256:c1'), policyRevision: cancelCtx.policyRevision, resourceVersion: cancelCtx.resourceVersion, nowMs: 2_250 },
      taskId,
      mutate: () => ({ result: null, nextResourceVersion: ResourceVersion(2), outboxEvents: [] }),
    })).rejects.toMatchObject({ name: 'ExecutionError', code: 'invalid-transition' })

    // Transition cancel_requested -> external_outcome_unknown -> direct transition, lease takeover, and command execution all blocked.
    const unknown = await transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-2'), fencingToken: FencingToken(2), expectedSeq: TaskSeq(6), to: 'external_outcome_unknown', nowMs: 2_300,
    })
    expect(unknown).toMatchObject({ state: 'external_outcome_unknown', seq: 7 })
    await expect(transitionTask(domain, {
      spaceId, taskId, leaseId: LeaseId('lease-2'), fencingToken: FencingToken(2), expectedSeq: TaskSeq(7), to: 'terminal', nowMs: 2_350,
    })).rejects.toMatchObject({ code: 'reconciliation-required' })
    await expect(acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-3'), leaseId: LeaseId('lease-3'), ttlMs: 1_000, nowMs: 9_000,
    })).rejects.toMatchObject({ code: 'reconciliation-required' })
    await expect(acquireOrRenewLease(domain, {
      orgId: OrgId('org-other'), spaceId, taskId, holderId: PrincipalId('worker-3'), leaseId: LeaseId('lease-3'), ttlMs: 1_000, nowMs: 9_000,
    })).rejects.toMatchObject({ name: 'AuthorityError', code: 'scope-mismatch' })
    await expect(executeIdempotentCommand({
      domain,
      ctx: makeCtx({ idempotencyKey: IdempotencyKey('idem-after-unknown') }),
      payload: { step: 3 },
      expected: {
        targetDigest: TargetDigest('sha256:c1'),
        policyRevision: PolicyRevision('pol-1'),
        resourceVersion: ResourceVersion(1),
        leaseId: LeaseId('lease-2'),
        fencingToken: FencingToken(2),
        activeGrant: makeGrant(),
      },
      snapshot: {
        targetDigest: TargetDigest('sha256:c1'),
        policyRevision: PolicyRevision('pol-1'),
        resourceVersion: ResourceVersion(1),
        nowMs: 2_360,
      },
      taskId,
      mutate: () => ({ result: null, nextResourceVersion: ResourceVersion(2), outboxEvents: [] }),
    })).rejects.toMatchObject({ name: 'ExecutionError', code: 'reconciliation-required' })

    const terminal = await reconcileTaskOutcome(domain, {
      spaceId, taskId, reconciledBy: PrincipalId('ops-1'), sourceTrust: 'verified', note: 'remote subprocess confirmed killed', nowMs: 2_400,
    })
    expect(terminal).toMatchObject({ state: 'terminal', seq: 8, leaseId: null, holderId: null })
    await expect(acquireOrRenewLease(domain, {
      orgId, spaceId, taskId, holderId: PrincipalId('worker-3'), leaseId: LeaseId('lease-3'), ttlMs: 1_000, nowMs: 2_500,
    })).rejects.toMatchObject({ code: 'task-terminal' })
  })
})

describe('cross-process SQLite replay, dedup, stale lease rejection, and revocation', () => {
  it('replays receipts, rejects conflicts, skips acked outbox events, enforces revocation, and fences stale tokens across OS processes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-k02-sqlite-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'k02.sqlite')
    const packageEntry = new URL('../src/index.ts', import.meta.url).href
    const storageEntry = new URL('../../storage/src/index.ts', import.meta.url).href
    const sqliteEntry = new URL('../../storage-sqlite/src/index.ts', import.meta.url).href

    // Process A commits command + outbox event + ack for c1 + lease gen 1 + revocation for session-old.
    const processAScript = `
      import { Context } from '@moonweaveai/cordis'
      import { z } from 'zod'
      import Storage from ${JSON.stringify(storageEntry)}
      import { SqliteStorageBackend } from ${JSON.stringify(sqliteEntry)}
      import {
        CommandAction, CommandScope, CausationId, DomainFacility, EnvironmentId,
        FencingToken, IdempotencyKey, LeaseId, OrgId, OutboxEventId, PolicyRevision,
        PrincipalId, RequestId, ResourceVersion, RevocationId, SessionId, SpaceId,
        TargetDigest, TaskId, acquireOrRenewLease, defineDomain, deliverPendingOutbox,
        domainTable, executeIdempotentCommand, executionTables, recordRevocation,
      } from ${JSON.stringify(packageEntry)}

      const spec = defineDomain({
        name: 'k02_xproc',
        version: 1,
        tables: {
          items: domainTable(z.object({ value: z.string(), version: z.number().int().nonnegative() })),
          ...executionTables(),
        },
      })
      const ctx = new Context()
      await ctx.plugin(Storage)
      const backend = new SqliteStorageBackend({ path: ${JSON.stringify(dbPath)}, journalMode: 'wal' })
      ctx.storage.backend.register('sqlite', backend)
      const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
      const domain = await facility.open(spec)

      const lease = await acquireOrRenewLease(domain, {
        orgId: OrgId('org-1'), spaceId: SpaceId('space-1'), taskId: TaskId('task-x'),
        holderId: PrincipalId('proc-a'), leaseId: LeaseId('lease-a'), ttlMs: 500, nowMs: 1_000,
      })
      const execCtx = {
        actorPrincipalId: PrincipalId('actor-1'), delegatorPrincipalId: null, onBehalfOfPrincipalId: null,
        orgId: OrgId('org-1'), spaceId: SpaceId('space-1'), sessionId: SessionId('session-live'),
        resourceVersion: ResourceVersion(1), action: CommandAction('doc.save'),
        scope: [CommandScope('doc:write')], sourceTrust: 'verified',
        environmentId: EnvironmentId('env-1'), requestId: RequestId('req-a'),
        idempotencyKey: IdempotencyKey('idem-x'), causationId: CausationId('cause-a'),
        policyRevision: PolicyRevision('pol-1'),
        budget: { maxTokens: 1000, maxWallMs: 5000, maxActions: 5, maxCostUnits: 1 },
        deadline: 50_000,
      }
      const receipt = await executeIdempotentCommand({
        domain, ctx: execCtx, payload: { b: 2, a: 1 },
        expected: {
          targetDigest: TargetDigest('sha256:x1'), policyRevision: PolicyRevision('pol-1'),
          resourceVersion: ResourceVersion(1), leaseId: LeaseId('lease-a'), fencingToken: lease.fencingToken,
          activeGrant: {
            principalId: PrincipalId('actor-1'), orgId: OrgId('org-1'), spaceId: SpaceId('space-1'),
            actions: [CommandAction('doc.save')], scopes: [CommandScope('doc:write')],
            budget: { maxTokens: 1000, maxWallMs: 5000, maxActions: 5, maxCostUnits: 1 },
            expiresAt: 60_000, policyRevision: PolicyRevision('pol-1'), sourceTrust: 'verified', humanApproved: true,
          },
        },
        snapshot: { targetDigest: TargetDigest('sha256:x1'), policyRevision: PolicyRevision('pol-1'), resourceVersion: ResourceVersion(1), nowMs: 1_100 },
        taskId: TaskId('task-x'),
        mutate: (tx) => {
          tx.table('items').put('space-1\\0doc-1', { value: 'v2', version: 2 })
          return {
            result: { committedBy: 'proc-a' }, nextResourceVersion: ResourceVersion(2),
            outboxEvents: [{ eventId: OutboxEventId('evt-x'), topic: 'doc.saved', payload: { docId: 'doc-1' } }],
          }
        },
      })
      const delivered = []
      await deliverPendingOutbox(domain, {
        spaceId: SpaceId('space-1'), consumerId: 'c1', deliveredBy: PrincipalId('proc-a'), nowMs: 1_200,
        handler: async (event) => { delivered.push(event.eventId) },
      })
      await recordRevocation(domain, {
        revocationId: RevocationId('rev-x'), orgId: OrgId('org-1'), spaceId: SpaceId('space-1'),
        principalId: null, sessionId: SessionId('session-old'), leaseId: null, scope: null,
        revokedAt: 1_250, reason: 'rotated', policyRevision: PolicyRevision('pol-1'),
      })
      await domain.close()
      await backend.close()
      await ctx.fiber.dispose()
      console.log(JSON.stringify({ receipt, delivered, fencingToken: lease.fencingToken }))
    `
    const procA = await execFileAsync(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', processAScript])
    const outA = JSON.parse(procA.stdout.trim()) as {
      receipt: { applied: boolean; replayed: boolean; resourceVersion: number }
      delivered: string[]
      fencingToken: number
    }
    expect(outA.receipt).toMatchObject({ applied: true, replayed: false, resourceVersion: 2 })
    expect(outA.delivered).toEqual(['evt-x'])
    expect(outA.fencingToken).toBe(1)

    // Process B opens the same SQLite DB file and verifies all K02 invariants after restart.
    const ctx = new Context()
    await ctx.plugin(Storage)
    const backend = new SqliteStorageBackend({ path: dbPath, journalMode: 'wal' })
    ctx.storage.backend.register('sqlite', backend)
    const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
    const spec = defineDomain({
      name: 'k02_xproc',
      version: 1,
      tables: {
        items: domainTable(z.object({ value: z.string(), version: z.number().int().nonnegative() })),
        ...executionTables(),
      },
    })
    const domain = await facility.open(spec)
    cleanups.push(async () => {
      await domain.close()
      await backend.close()
      await ctx.fiber.dispose()
    })

    // 1. Replay identical command across processes -> replayed=true, mutate not called.
    const mutateSpy = vi.fn(() => ({ result: { double: true }, nextResourceVersion: ResourceVersion(3), outboxEvents: [] }))
    const replayCtx = makeCtx({
      orgId: OrgId('org-1'), spaceId: SpaceId('space-1'), sessionId: SessionId('session-live'),
      action: CommandAction('doc.save'), scope: [CommandScope('doc:write')],
      idempotencyKey: IdempotencyKey('idem-x'),
      budget: makeBudget({ maxTokens: 1000, maxWallMs: 5000, maxActions: 5, maxCostUnits: 1 }),
    })
    const replayed = await executeIdempotentCommand({
      domain,
      ctx: replayCtx,
      payload: { a: 1, b: 2 },
      expected: {
        targetDigest: TargetDigest('sha256:x1'),
        policyRevision: PolicyRevision('pol-1'),
        resourceVersion: ResourceVersion(1),
        activeGrant: makeGrant({
          spaceId: SpaceId('space-1'),
          actions: [CommandAction('doc.save')],
          scopes: [CommandScope('doc:write')],
        }),
      },
      snapshot: { targetDigest: TargetDigest('sha256:x1'), policyRevision: PolicyRevision('pol-1'), resourceVersion: ResourceVersion(1), nowMs: 2_000 },
      mutate: mutateSpy,
    })
    expect(replayed).toMatchObject({ status: 'applied', applied: true, replayed: true, result: { committedBy: 'proc-a' } })
    expect(mutateSpy).not.toHaveBeenCalled()

    // 2. Conflicting payload on same idempotencyKey fails closed.
    await expect(executeIdempotentCommand({
      domain,
      ctx: replayCtx,
      payload: { a: 999, b: 2 },
      expected: {
        targetDigest: TargetDigest('sha256:x1'),
        policyRevision: PolicyRevision('pol-1'),
        resourceVersion: ResourceVersion(1),
        activeGrant: makeGrant({
          spaceId: SpaceId('space-1'),
          actions: [CommandAction('doc.save')],
          scopes: [CommandScope('doc:write')],
        }),
      },
      snapshot: { targetDigest: TargetDigest('sha256:x1'), policyRevision: PolicyRevision('pol-1'), resourceVersion: ResourceVersion(1), nowMs: 2_050 },
      mutate: mutateSpy,
    })).rejects.toMatchObject({ code: 'idempotency-conflict' })

    // 3. Outbox delivery for consumer c1 skips already-acknowledged evt-x.
    const handler = vi.fn(async () => {})
    const deliveryB = await deliverPendingOutbox(domain, {
      spaceId: SpaceId('space-1'),
      consumerId: 'c1',
      deliveredBy: PrincipalId('proc-b'),
      nowMs: 2_100,
      handler,
    })
    expect(deliveryB.skippedAcked).toEqual(['evt-x'])
    expect(handler).not.toHaveBeenCalled()

    // 4. Revocation committed by Process A blocks Process B immediately.
    const revokedCtx = makeCtx({
      orgId: OrgId('org-1'), spaceId: SpaceId('space-1'), sessionId: SessionId('session-old'),
      resourceVersion: ResourceVersion(2),
      action: CommandAction('doc.save'), scope: [CommandScope('doc:write')],
      idempotencyKey: IdempotencyKey('idem-after-rev'),
      budget: makeBudget({ maxTokens: 1000, maxWallMs: 5000, maxActions: 5, maxCostUnits: 1 }),
    })
    await expect(executeIdempotentCommand({
      domain,
      ctx: revokedCtx,
      payload: { a: 1 },
      expected: {
        targetDigest: TargetDigest('sha256:x1'),
        policyRevision: PolicyRevision('pol-1'),
        resourceVersion: ResourceVersion(2),
        activeGrant: makeGrant({
          spaceId: SpaceId('space-1'),
          actions: [CommandAction('doc.save')],
          scopes: [CommandScope('doc:write')],
        }),
      },
      snapshot: { targetDigest: TargetDigest('sha256:x1'), policyRevision: PolicyRevision('pol-1'), resourceVersion: ResourceVersion(2), nowMs: 2_150 },
      mutate: mutateSpy,
    })).rejects.toMatchObject({ name: 'AuthorityError', code: 'revoked' })

    // 5. Expired lease takeover increments fencingToken to 2 and rejects stale token 1.
    const leaseB = await acquireOrRenewLease(domain, {
      orgId: OrgId('org-1'), spaceId: SpaceId('space-1'), taskId: TaskId('task-x'),
      holderId: PrincipalId('proc-b'), leaseId: LeaseId('lease-b'), ttlMs: 2_000, nowMs: 2_200,
    })
    expect(leaseB.fencingToken).toBe(2)
    await expect(transitionTask(domain, {
      spaceId: SpaceId('space-1'), taskId: TaskId('task-x'), leaseId: LeaseId('lease-a'),
      fencingToken: FencingToken(1), expectedSeq: TaskSeq(2), to: 'running', nowMs: 2_250,
    })).rejects.toMatchObject({ code: 'stale-fencing-token' })
  })
})
