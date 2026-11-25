/**
 * Host tests for ResidentProfileController.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/dsh-api-gateway'
import RemoteAccess from '@moonweaveai/dsh-api-remote-access'
import * as Connection from '@moonweaveai/dsh-client-connection'
import type { Branded } from '@moonweaveai/dsh-brand'
import * as humanInbox from '@moonweaveai/dsh-experimental-human-inbox'
import { FactId, MemoryError } from '@moonweaveai/dsh-experimental-memory'
import SqliteMemory from '@moonweaveai/dsh-experimental-memory-sqlite'
import * as residentPlugin from '@moonweaveai/dsh-experimental-resident'
import { DutyId, ResidentId, TopicKey, type ApprovalRef, type CharterDraft } from '@moonweaveai/dsh-experimental-resident'
import * as SpacePeerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { spacePeerBindRoute, spacePeerProofHeader } from '@moonweaveai/dsh-experimental-space-peer-auth/src/protocol.ts'
import Space, { spaceDomainSpec } from '@moonweaveai/dsh-space'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import TypertRegistry from '@moonweaveai/dsh-typert-registry'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { residentDomainSpec } from '@moonweaveai/dsh-experimental-resident/src/schema.ts'
import ResidentProfileController from '../src/index.ts'

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

const testApproval: ApprovalRef = {
  kind: 'human',
  principal: 'principal-owner',
  at: new Date('2026-11-08T08:00:00.000Z'),
  requestId: 'req-1',
}

function validCharter(spaceId: string, pageId: string): CharterDraft {
  return {
    role: { title: 'Analyst' },
    purpose: 'Analyze data',
    domains: [{ kind: 'space-page', id: pageId }],
    accountabilities: ['Run summaries'],
    duties: [{
      id: DutyId('duty-daily'),
      kind: 'routine',
      triggers: [{ kind: 'schedule', config: { cron: '0 9 * * *' } }],
      procedure: 'Daily analysis',
      output: 'report-page',
      autonomy: 1,
      topicKey: { template: 'daily' },
      cooldownMs: 0,
      maxActivationsPerDay: 1,
    }],
    autonomy: {
      'read': 3, 'write-domain': 2, 'task': 2, 'message-agent': 2, 'message-human': 1,
      'external-send': 1, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
    },
    budget: { dailyTokenLimit: 100_000 },
    scopes: [{ scope: { kind: 'space-page', id: pageId }, access: 'write' }],
    escalation: [{ kind: 'human', principal: 'principal-owner' }],
    quietHours: [{ cron: '0 22 * * *', durationMinutes: 480, timeZone: 'UTC' }],
    presetId: 'default',
    personaPage: { spaceId, pageId },
    kpis: [{ metric: 'reports', target: 5 }],
  }
}

async function bootHarness() {
  const ctx = new Context()
  roots.push(ctx)

  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const storageDomain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', storageDomain)
  ctx.provide('storageDomain', storageDomain)

  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
  await ctx.plugin(SpacePeerAuth)

  await ctx.plugin(SqliteMemory, { path: ':memory:' })
  await ctx.plugin(residentPlugin, residentPlugin.Config({}))
  ctx.residents.registerCharterResolver({
    hasPreset: () => true,
    hasSkill: () => true,
    hasScope: () => true,
    hasHuman: () => true,
    verifyApproval: () => 'accepted',
  })

  await ctx.plugin(humanInbox, humanInbox.Config({}))
  await ctx.plugin(ResidentProfileController)

  // Create Space A
  const { id: spaceA } = await ctx.spaceRegistry.createSpace('Space A')
  const { page: pageA } = await ctx.spaceRegistry.createPage({
    spaceId: spaceA,
    title: 'Persona Page Ada',
    kind: 'content',
    bodyKind: 'prose',
    mediaType: 'text/plain',
  })
  const alice = await ctx.spaceRegistry.inviteMember(spaceA, null, 'Alice', 'member', 'pw-alice')
  const loginAlice = await ctx.spaceRegistry.login(spaceA, alice.name, 'pw-alice')

  // Grant Alice write & read on pageA
  const spaceDomain = ctx.storageDomain.get(spaceDomainSpec.name)!
  await spaceDomain.table('grants').put(`${pageA.id}\0${alice.principalId}`, {
    pageId: pageA.id,
    spaceId: spaceA,
    agentId: alice.principalId,
    granteePrincipalId: alice.principalId,
    level: 'edit',
    actions: ['read', 'write'],
    pinRevisionId: null,
    expiresAt: null,
    revokedAt: null,
  })

  // Provision resident Ada linked to pageA in Space A
  const ada = await ctx.residents.provision({
    name: 'Ada',
    charter: validCharter(spaceA, pageA.id),
  }, testApproval)

  const shared = ctx.connection.createSharedFetchHandler('/api')
  const rpcFetch = async (path: string, init: RequestInit) => {
    const url = new URL(path, 'http://worker.test')
    return shared.fetch(new Request(url, init), ctx.connection.browserPeer)
  }

  // Token exchange for Alice
  const bindAlice = async () => {
    const res = await rpcFetch(spacePeerBindRoute, {
      method: 'POST',
      headers: { authorization: `Bearer ${loginAlice.token}` },
    })
    const data = await res.json() as { proof: string }
    return data.proof
  }

  const invokeRpc = async (proof: string | undefined, method: string, args?: Record<string, unknown>) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (proof !== undefined) headers[spacePeerProofHeader] = proof
    const res = await rpcFetch(`/api/residentProfile/${method}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'client-request',
        rpcId: 'rpc-1',
        method: `residentProfile/${method}`,
        payload: { args: args === undefined ? {} : { request: args } },
      }),
    })
    const text = await res.text()
    let parsed: unknown = undefined
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    const body = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
      readonly type?: string
      readonly rpcId?: string
      readonly result:
        | { readonly ok: true; readonly value: unknown }
        | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly details?: unknown } }
    }
    return { status: res.status, body, text }
  }

  return {
    ctx,
    spaceA,
    pageA,
    alice,
    loginAlice,
    ada,
    bindAlice,
    invokeRpc,
  }
}

describe('ResidentProfileController', () => {
  it('unions the resident preset’s model-invocable skill catalog with the Host catalog', async () => {
    const { ctx, bindAlice, invokeRpc } = await bootHarness()
    const key = Symbol('resident skill scope')
    const release = vi.fn()
    const skill = (name: string, modelInvocable: boolean) => ({ name, invocation: { modelInvocable } })
    const list = vi.fn(({ scope }: { readonly scope?: symbol }) => Promise.resolve(scope === key
      ? [skill('resident-skill', true), skill('shared', true), skill('user-only', false)]
      : [skill('host-skill', true), skill('shared', true)]))
    ctx.provide('skills', { list } as never)
    const presets = vi.fn(() => Promise.resolve([{ id: 'resident' }]))
    const acquireScope = vi.fn(async () => ({ key, [Symbol.asyncDispose]: release }))
    ctx.provide('agentPresets', { list: presets, acquireScope } as never)
    const proof = await bindAlice()
    const { body } = await invokeRpc(proof, 'capabilityInventory')
    expect(body.result).toEqual({ ok: true, value: {
      skills: [{ id: 'host-skill', label: 'host-skill' }, { id: 'shared', label: 'shared' },
        { id: 'resident-skill', label: 'resident-skill' }],
      mcpServers: [],
    } })
    expect(acquireScope).toHaveBeenCalledExactlyOnceWith('resident')
    expect(release).toHaveBeenCalledOnce()
    presets.mockResolvedValueOnce([])
    expect((await invokeRpc(proof, 'capabilityInventory')).body.result).toMatchObject({ ok: true, value: {
      skills: [{ id: 'host-skill' }, { id: 'shared' }],
    } })
    expect(acquireScope).toHaveBeenCalledOnce()
  })

  describe('authentication & peer binding', () => {
    it('rejects an unauthenticated call without proof', async () => {
      const { invokeRpc, ada } = await bootHarness()
      const { status } = await invokeRpc(undefined, 'getProfile', { residentId: ada.id })
      expect(status).toBe(401)
    })

    it('rejects a call with an invalid proof', async () => {
      const { invokeRpc, ada } = await bootHarness()
      const { status } = await invokeRpc('f'.repeat(64), 'getProfile', { residentId: ada.id })
      expect(status).toBe(401)
    })

    it('rejects when member has been removed from the space', async () => {
      const { ctx, spaceA, alice, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      // Remove alice
      await ctx.spaceRegistry.removeMember(spaceA, 'owner', alice.principalId)
      const { status } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(status).toBe(401)
    })

    it('rejects direct invocation without invocation context', async () => {
      const { ctx, ada } = await bootHarness()
      const controller = ctx.get('residentProfile') as ResidentProfileController
      await expect(controller.getProfile({ residentId: ada.id }))
        .rejects.toMatchObject({ code: 'resident-profile/unauthenticated' })
    })

    it('rejects direct invocation when peer is not Space member bound', async () => {
      const { ctx, ada } = await bootHarness()
      const callCtx = ctx.extend({
        invocation: {
          peer: ctx.connection.browserPeer,
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'getProfile', args: {} },
        } as never,
      })
      const service = callCtx.get('residentProfile') as ResidentProfileController
      await expect(service.getProfile({ residentId: ada.id }))
        .rejects.toMatchObject({ code: 'resident-profile/unauthenticated' })
    })
  })

  it('rejects a duty pause by an active member who is not the Space owner', async () => {
    const { bindAlice, invokeRpc, ada } = await bootHarness()
    const proof = await bindAlice()
    const { body } = await invokeRpc(proof, 'setPaused', { residentId: ada.id, paused: true })

    expect(body.result).toMatchObject({ ok: false, error: { code: 'resident-profile/forbidden' } })
  })

  describe('forged actor input rejection', () => {
    it('rejects forged actor string in getProfile', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ada.id, actor: 'forged-actor' })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })

    it('rejects forged principal object in correctFact', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'correctFact', {
        residentId: ada.id,
        factId: 'fact-1',
        reason: 'correction',
        proposer: { principal: 'forged-proposer' },
      })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })

    it('rejects an actor identifier even when it equals the caller', async () => {
      const { bindAlice, invokeRpc, ada, alice } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'getProfile', {
        residentId: ada.id,
        actor: alice.principalId,
      })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) expect(body.result.error.code).toBe('gateway/bad-request')
    })

    it('rejects unexpected keys before the resident lookup', async () => {
      const { bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: 'ghost-resident', principalId: 'x' })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) expect(body.result.error.code).toBe('gateway/bad-request')
    })

    it('rejects a request that is not an object', async () => {
      const { bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      for (const args of [null, ['x'], 'x']) {
        const { body } = await invokeRpc(proof, 'getProfile', args as never)
        expect(body.result.ok).toBe(false)
        if (!body.result.ok) expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })
  })

  describe('foreign persona space & missing grants', () => {
    it('rejects a resident belonging to a foreign space', async () => {
      const { ctx, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()

      // Create Space B and Bob
      const { id: spaceB } = await ctx.spaceRegistry.createSpace('Space B')
      const { page: pageB } = await ctx.spaceRegistry.createPage({
        spaceId: spaceB,
        title: 'Persona Page Bob',
        kind: 'content',
        bodyKind: 'prose',
        mediaType: 'text/plain',
      })
      const foreignResident = await ctx.residents.provision({
        name: 'Foreign',
        charter: validCharter(spaceB, pageB.id),
      }, testApproval)

      const foreign = (await invokeRpc(proof, 'getProfile', { residentId: foreignResident.id })).body
      const ghost = (await invokeRpc(proof, 'getProfile', { residentId: 'ghost-resident' })).body
      expect(foreign.result.ok).toBe(false)
      expect(ghost.result.ok).toBe(false)
      if (!foreign.result.ok && !ghost.result.ok) {
        expect(foreign.result.error.code).toBe('resident-profile/not-found')
        expect(ghost.result.error.code).toBe(foreign.result.error.code)
        expect(Object.keys(ghost.result.error.details as object)).toEqual(Object.keys(foreign.result.error.details as object))
      }
    })

    it('rejects when persona page grant is missing or revoked', async () => {
      const { ctx, pageA, alice, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()

      // Revoke grant and set page aclMode to restrict
      const domain = ctx.storageDomain.get(spaceDomainSpec.name)!
      await domain.table('pages').update(pageA.id, (p: unknown) => ({ ...(p as object), aclMode: 'restrict' }))
      await domain.table('grants').delete(`${pageA.id}\0${alice.principalId}`)

      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/forbidden')
      }
    })

    it('rejects write operations when caller only has read grant', async () => {
      const { ctx, spaceA, pageA, alice, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()

      // Set grant to read-only
      const domain = ctx.storageDomain.get(spaceDomainSpec.name)!
      await domain.table('grants').put(`${pageA.id}\0${alice.principalId}`, {
        pageId: pageA.id,
        spaceId: spaceA,
        agentId: alice.principalId,
        granteePrincipalId: alice.principalId,
        level: 'view',
        actions: ['read'],
        pinRevisionId: null,
        expiresAt: null,
        revokedAt: null,
      })

      const { body } = await invokeRpc(proof, 'draftCharter', {
        residentId: ada.id,
        baseRevision: 1,
        patch: { purpose: 'New purpose' },
        reason: 'Update',
      })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/forbidden')
      }
    })

    it('rejects when member is no longer active in the space', async () => {
      const { ctx, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      ctx.spaceRegistry.listMembers = () => []
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/forbidden')
      }
    })

    it('rejects when caller principal record is deleted or non-human', async () => {
      const { ctx, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      ctx.spaceRegistry.getPrincipal = () => undefined
      const { body: body1 } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(body1.result.ok).toBe(false)
      if (!body1.result.ok) {
        expect(body1.result.error.code).toBe('resident-profile/forbidden')
      }

      const { ctx: ctx2, ada: ada2, bindAlice: bind2, invokeRpc: rpc2 } = await bootHarness()
      const proof2 = await bind2()
      ctx2.spaceRegistry.getPrincipal = () => ({ id: 'p1', spaceId: 's1', name: 'bot', kind: 'agent' } as never)
      const { body: body2 } = await rpc2(proof2, 'getProfile', { residentId: ada2.id })
      expect(body2.result.ok).toBe(false)
      if (!body2.result.ok) {
        expect(body2.result.error.code).toBe('resident-profile/forbidden')
      }
    })

    it('handles non-Error thrown by assertPageAction', async () => {
      const { ctx, ada, bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      ctx.spaceRegistry.assertPageAction = () => {
        throw 'non-error string'
      }
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/forbidden')
        expect(body.result.error.message).toContain('persona page access denied')
      }
    })
  })

  describe('resident not found and bad request', () => {
    it('rejects an unknown resident id', async () => {
      const { bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      const ghost = ResidentId('ghost-resident')
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ghost })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/not-found')
      }
    })

    it('rejects missing residentId with gateway/bad-request', async () => {
      const { bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'getProfile', {})
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })

    it('rejects missing factId or reason in correctFact', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'correctFact', { residentId: ada.id })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })

    it('rejects invalid draftCharter parameters', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'draftCharter', {
        residentId: ada.id,
        baseRevision: 'one',
      })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('gateway/bad-request')
      }
    })
  })

  describe('request validation', () => {
    const bad = async (method: string, args: Record<string, unknown>) => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, method, { residentId: ada.id, ...args })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) expect(body.result.error.code).toBe('gateway/bad-request')
    }

    it.each([0, -1, 1.5, 101, 'ten', null])('rejects listFacts limit %j', async (limit) => {
      await bad('listFacts', { limit })
    })

    it('rejects a non-string after cursor and an unknown after cursor', async () => {
      await bad('listFacts', { after: 7 })
      await bad('listFacts', { after: 'no-such-fact' })
    })

    it('accepts the maximum listFacts limit', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'listFacts', { residentId: ada.id, limit: 100 })
      expect(body.result.ok).toBe(true)
    })

    it.each(['', '   ', 'x'.repeat(501), 7])('rejects correctFact reason %j', async (reason) => {
      await bad('correctFact', { factId: 'f', reason })
    })

    it('rejects a non-string factId', async () => {
      await bad('correctFact', { factId: 1, reason: 'r' })
    })

    it.each([-1, 1.5, '1', null])('rejects draftCharter baseRevision %j', async (baseRevision) => {
      await bad('draftCharter', { baseRevision, patch: {}, reason: 'r' })
    })

    it.each([null, [], 'patch', 3])('rejects draftCharter patch %j', async (patch) => {
      await bad('draftCharter', { baseRevision: 1, patch, reason: 'r' })
    })

    it('rejects a draftCharter reason that is empty or too long', async () => {
      await bad('draftCharter', { baseRevision: 1, patch: {}, reason: '' })
      await bad('draftCharter', { baseRevision: 1, patch: {}, reason: 'x'.repeat(501) })
    })

    it('rejects a non-string residentId', async () => {
      const { bindAlice, invokeRpc } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'getProfile', { residentId: 5 })
      expect(body.result.ok).toBe(false)
      if (!body.result.ok) expect(body.result.error.code).toBe('gateway/bad-request')
    })
  })

  describe('successful getProfile and listFacts', () => {
    it('returns charter, duties, autonomy, and open threads', async () => {
      const { ctx, bindAlice, invokeRpc, ada, alice, spaceA } = await bootHarness()
      const proof = await bindAlice()

      // Add a thread row in resident_thread table
      const residentDomain = ctx.storageDomain.get('resident')!
      await residentDomain.table('resident_thread').put(`${ada.id}\0feature/research`, {
        residentId: ada.id,
        topicKey: TopicKey('feature/research'),
        sessionId: 'session-1' as never,
        kind: 'work',
        state: 'open',
        lastActivityAt: Date.now(),
      })
      const now = new Date()
      now.setHours(0, 0, 0, 0)
      const yesterday = new Date(now)
      yesterday.setDate(yesterday.getDate() - 1)
      ctx.provide('budget', {
        accountFor: ({ ref }: { readonly ref: string }) => ref === ada.id ? { id: 'resident-budget' } : undefined,
        entries: () => [
          { at: yesterday.getTime(), costMicros: 200_000, reason: 'model-usage' },
          { at: now.getTime(), costMicros: 300_000, reason: 'model-usage' },
          { at: now.getTime(), costMicros: 9_000_000, reason: 'human-reset' },
        ],
      } as never)
      const task = await ctx.spaceRegistry.createPage({
        spaceId: spaceA, actorId: alice.principalId, title: 'Review findings', kind: 'task',
        bodyKind: 'prose', mediaType: 'text/markdown', status: 'queued',
      })
      const started = await ctx.spaceRegistry.startRun({
        taskPageId: task.page.id, ownerPrincipalId: alice.principalId, actorId: alice.principalId,
        toolPreset: 'read', readablePageIds: [], hold: true,
      })
      await ctx.spaceRegistry.attachRunSession(started.run.id, 'session-1')
      await ctx.spaceRegistry.activateRun(started.run.id)

      const { body } = await invokeRpc(proof, 'getProfile', { residentId: ada.id })
      expect(body.result.ok).toBe(true)
      if (body.result.ok) {
        const val = body.result.value as {
          residentId: string
          name: string
          state: string
          revision: number
          charter: object
          duties: unknown[]
          autonomy: object
          threads: { topicKey: string }[]
        }
        expect(val.residentId).toBe(ada.id)
        expect(val.name).toBe('Ada')
        expect(val.state).toBe('active')
        expect(val.revision).toBe(1)
        expect(val.duties).toHaveLength(1)
        expect(val.threads).toHaveLength(1)
        expect(val.threads[0]?.topicKey).toBe('feature/research')
        expect(val).toMatchObject({
          spend: { dailyUsd: 0.3, last30DaysUsd: 0.5, historyTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
          activity: { recentRuns: [{ id: started.run.id, taskId: task.page.id, title: 'Review findings', phase: 'running' }] },
        })
        const history = (val as { spend?: { dailyHistory?: readonly { costUsd: number }[] } }).spend?.dailyHistory
        expect(history).toHaveLength(30)
        expect(history?.map(entry => entry.costUsd).slice(-3)).toEqual([0, 0.2, 0.3])
      }
    })

    it('lists current facts for the resident', async () => {
      const { ctx, bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()

      // Insert fact
      const factId = await ctx.memory.remember({
        resident: ada.id,
        statement: 'Ada completed quantum computing literature review',
        entities: ['quantum'],
        validFrom: new Date('2026-11-01'),
        source: { session: 's1' as never, seq: 1 },
        trust: 'internal',
      })

      const { body } = await invokeRpc(proof, 'listFacts', { residentId: ada.id, limit: 10 })
      expect(body.result.ok).toBe(true)
      if (body.result.ok) {
        const page = body.result.value as { items: { id: string; statement: string }[] }
        expect(page.items).toHaveLength(1)
        expect(page.items[0]?.id).toBe(factId)
      }
    })

    it('pages current facts by cursor and reports scheduled invalidation instants', async () => {
      const { ctx, bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const write = async (statement: string, validFrom: string) => await ctx.memory.remember({
        resident: ada.id,
        statement,
        entities: [],
        validFrom: new Date(validFrom),
        source: { session: 's1' as never, seq: 1 },
        trust: 'internal',
      })
      const older = await write('Older fact', '2026-11-01')
      const newer = await write('Newer fact', '2026-11-02')
      const future = new Date('2099-01-01T00:00:00.000Z')
      await ctx.memory.invalidate(older, future, 'scheduled', { kind: 'human', principal: 'p' })

      type Page = { items: { id: string; invalidAt?: number; validFrom: number }[]; next?: string }
      const first = (await invokeRpc(proof, 'listFacts', { residentId: ada.id, limit: 1 })).body
      expect(first.result.ok).toBe(true)
      const firstPage = (first.result as { value: Page }).value
      expect(firstPage.items.map(item => item.id)).toEqual([newer])
      expect(firstPage.next).toBe(newer)

      const second = (await invokeRpc(proof, 'listFacts', { residentId: ada.id, limit: 1, after: firstPage.next })).body
      const secondPage = (second.result as { value: Page }).value
      expect(secondPage.items).toMatchObject([{ id: older, validFrom: Date.parse('2026-11-01'), invalidAt: future.getTime() }])
      expect(secondPage.next).toBeUndefined()
    })

    it('lists current facts with default limit', async () => {
      const { bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()
      const { body } = await invokeRpc(proof, 'listFacts', { residentId: ada.id })
      expect(body.result.ok).toBe(true)
    })

    it('throws when cancellation signal is aborted', async () => {
      const { ctx, ada, alice, spaceA } = await bootHarness()
      const callCtx = ctx.extend({
        invocation: {
          peer: {
            kind: 'space-member',
            spaceId: spaceA,
            principalId: alice.principalId,
          },
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'getProfile', args: {} },
        } as never,
      })
      const controller = callCtx.get('residentProfile') as ResidentProfileController
      const ac = new AbortController()
      ac.abort()
      await expect(controller.getProfile({ residentId: ada.id }, ac.signal)).rejects.toThrow()
      await expect(controller.listFacts({ residentId: ada.id }, ac.signal)).rejects.toThrow()
      await expect(controller.correctFact({ residentId: ada.id, factId: FactId('f1'), reason: 'r' }, ac.signal)).rejects.toThrow()
      await expect(controller.draftCharter({ residentId: ada.id, baseRevision: 1, patch: {}, reason: 'r' }, ac.signal)).rejects.toThrow()
    })
  })

  describe('fact correction', () => {
    it('successfully corrects a resident fact', async () => {
      const { ctx, bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()

      const factId = await ctx.memory.remember({
        resident: ada.id,
        statement: 'Ada lives in London',
        entities: ['Ada', 'London'],
        validFrom: new Date('2026-11-01'),
        source: { session: 's1' as never, seq: 1 },
        trust: 'internal',
      })

      expect(await ctx.memory.hasCurrentFact(ada.id, factId)).toBe(true)

      const { body } = await invokeRpc(proof, 'correctFact', {
        residentId: ada.id,
        factId,
        reason: 'Ada moved to Paris',
      })
      expect(body.result.ok).toBe(true)
      expect(await ctx.memory.hasCurrentFact(ada.id, factId)).toBe(false)
      const recalled = await ctx.memory.recall({ resident: ada.id, text: 'Ada lives in London', limit: 10, asOf: new Date() })
      expect(recalled.map(item => item.id)).not.toContain(factId)
      expect((await ctx.memory.listCurrent(ada.id, { limit: 10 })).items.map(item => item.id)).not.toContain(factId)
    })

    it('uniformly rejects absent, foreign, and inactive facts with resident-profile/fact-not-found', async () => {
      const { ctx, spaceA, pageA, bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()

      // 1. Absent fact
      const absentFact = FactId('absent-fact')
      const absentRes = await invokeRpc(proof, 'correctFact', {
        residentId: ada.id,
        factId: absentFact,
        reason: 'absent test',
      })
      expect(absentRes.body.result.ok).toBe(false)
      if (!absentRes.body.result.ok) {
        expect(absentRes.body.result.error.code).toBe('resident-profile/fact-not-found')
      }

      // 2. Foreign fact (belongs to Bob)
      const bob = await ctx.residents.provision({
        name: 'Bob',
        charter: validCharter(spaceA, pageA.id),
      }, testApproval)
      const foreignFact = await ctx.memory.remember({
        resident: bob.id,
        statement: 'Bob knows Rust',
        entities: ['Bob', 'Rust'],
        validFrom: new Date('2026-11-01'),
        source: { session: 's2' as never, seq: 1 },
        trust: 'internal',
      })

      const foreignRes = await invokeRpc(proof, 'correctFact', {
        residentId: ada.id,
        factId: foreignFact,
        reason: 'trying to correct foreign fact',
      })
      expect(foreignRes.body.result.ok).toBe(false)
      if (!foreignRes.body.result.ok) {
        expect(foreignRes.body.result.error.code).toBe('resident-profile/fact-not-found')
      }

      // 3. Inactive fact (already invalidated)
      const inactiveFact = await ctx.memory.remember({
        resident: ada.id,
        statement: 'Temporary fact',
        entities: ['Ada'],
        validFrom: new Date('2026-11-01'),
        source: { session: 's1' as never, seq: 2 },
        trust: 'internal',
      })
      await ctx.memory.invalidate(inactiveFact, new Date('2026-11-05'), 'initial', { kind: 'human', principal: 'owner' })

      const inactiveRes = await invokeRpc(proof, 'correctFact', {
        residentId: ada.id,
        factId: inactiveFact,
        reason: 'already inactive fact',
      })
      expect(inactiveRes.body.result.ok).toBe(false)
      if (!inactiveRes.body.result.ok) {
        expect(inactiveRes.body.result.error.code).toBe('resident-profile/fact-not-found')
      }
    })
  })

  describe('charter drafting', () => {
    it('creates draft charter revision without changing active revision or applied charter', async () => {
      const { ctx, bindAlice, invokeRpc, ada, alice } = await bootHarness()
      const proof = await bindAlice()

      const patch = { purpose: 'Expanded research purpose' }
      const { body } = await invokeRpc(proof, 'draftCharter', {
        residentId: ada.id,
        baseRevision: 1,
        patch,
        reason: 'Human proposal for expanded scope',
      })

      expect(body.result.ok).toBe(true)
      if (body.result.ok) {
        const val = body.result.value as { proposalId: string; state: string }
        expect(val.state).toBe('draft')
        expect(val.proposalId).toBeDefined()
      }

      // Verify active resident charter and revision are UNCHANGED
      const current = ctx.residents.get(ada.id)
      expect(current?.charterRevision).toBe(1)
      expect(current?.charter.purpose).toBe('Analyze data')

      const domain = ctx.storageDomain.get(residentDomainSpec.name)!
      const stored = await domain.table('charter_revisions').get(`draft:${(body.result as { value: { proposalId: string } }).value.proposalId}`)
      expect(stored).toMatchObject({
        state: 'draft',
        residentId: ada.id,
        baseRevision: 1,
        proposer: { kind: 'human', principal: alice.principalId },
      })
    })

    it('rejects stale baseRevision with resident-profile/revision-conflict', async () => {
      const { ctx, bindAlice, invokeRpc, ada } = await bootHarness()
      const proof = await bindAlice()

      // Amend charter to revision 2
      await ctx.residents.amendCharter(ada.id, { purpose: 'Revision 2 purpose' }, 1, testApproval)

      // Submit draft with stale baseRevision 1
      const { body } = await invokeRpc(proof, 'draftCharter', {
        residentId: ada.id,
        baseRevision: 1,
        patch: { purpose: 'Attempted draft on stale base' },
        reason: 'Stale base test',
      })

      expect(body.result.ok).toBe(false)
      if (!body.result.ok) {
        expect(body.result.error.code).toBe('resident-profile/revision-conflict')
        expect(body.result.error.details).toMatchObject({
          residentId: ada.id,
          expectedRevision: 1,
          currentRevision: 2,
        })
      }
    })
  })

  describe('cancellation signal and error handling branches', () => {
    it('aborts when signal is aborted', async () => {
      const { ctx, ada } = await bootHarness()
      const controllerCtx = ctx.extend({
        invocation: {
          peer: ctx.connection.browserPeer,
          signal: AbortSignal.abort(new Error('cancelled')),
          request: { namespace: 'residentProfile', method: 'getProfile', args: {} },
        } as never,
      })
      const service = controllerCtx.get('residentProfile') as ResidentProfileController
      await expect(service.getProfile({ residentId: ada.id }, AbortSignal.abort()))
        .rejects.toThrow()
    })

    it('rejects non-human principal kind', async () => {
      const { ctx, ada } = await bootHarness()
      // Mock principal kind to 'agent'
      vi.spyOn(ctx.spaceRegistry, 'getPrincipal').mockReturnValue({
        id: 'agent-principal',
        kind: 'agent',
        accountId: null,
      } as never)
      vi.spyOn(ctx.spaceRegistry, 'listMembers').mockReturnValue([{
        spaceId: ada.charter.personaPage.spaceId as Branded<'SpaceId'>,
        principalId: 'agent-principal' as Branded<'SpacePrincipalId'>,
        status: 'active',
        role: 'member',
      }] as never)

      const fakePeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      const boundPeer = {
        kind: 'space-member' as const,
        spaceId: ada.charter.personaPage.spaceId as Branded<'SpaceId'>,
        principalId: 'agent-principal' as Branded<'SpacePrincipalId'>,
      }
      vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue(boundPeer)

      const callCtx = ctx.extend({
        invocation: {
          peer: fakePeer,
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'getProfile', args: {} },
        } as never,
      })
      const service = callCtx.get('residentProfile') as ResidentProfileController
      await expect(service.getProfile({ residentId: ada.id }))
        .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    })

    it('propagates unexpected memory error', async () => {
      const { ctx, ada, alice } = await bootHarness()
      vi.spyOn(ctx.memory, 'correctFact').mockRejectedValueOnce(new MemoryError('disk full', 'MEMORY_CORRUPT' as never))

      const fakePeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue({
        kind: 'space-member',
        spaceId: ada.charter.personaPage.spaceId as Branded<'SpaceId'>,
        principalId: alice.principalId as Branded<'SpacePrincipalId'>,
      })
      const callCtx = ctx.extend({
        invocation: {
          peer: fakePeer,
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'correctFact', args: {} },
        } as never,
      })
      const service = callCtx.get('residentProfile') as ResidentProfileController
      await expect(service.correctFact({ residentId: ada.id, factId: FactId('f1'), reason: 'fix' }))
        .rejects.toThrow('disk full')
    })

    it('propagates unexpected memory error while listing facts', async () => {
      const { ctx, ada, alice } = await bootHarness()
      vi.spyOn(ctx.memory, 'listCurrent').mockRejectedValueOnce(new MemoryError('disk full', 'MEMORY_CORRUPT' as never))
      vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue({
        kind: 'space-member',
        spaceId: ada.charter.personaPage.spaceId as Branded<'SpaceId'>,
        principalId: alice.principalId as Branded<'SpacePrincipalId'>,
      })
      const callCtx = ctx.extend({
        invocation: {
          peer: ctx.connection.createPeer({ principal: { kind: 'owner' } }),
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'listFacts', args: {} },
        } as never,
      })
      const service = callCtx.get('residentProfile') as ResidentProfileController
      await expect(service.listFacts({ residentId: ada.id })).rejects.toThrow('disk full')
    })

    it('propagates unexpected draft error', async () => {
      const { ctx, ada, alice } = await bootHarness()
      vi.spyOn(ctx.residentCharters, 'draftCharter').mockRejectedValueOnce(new Error('custom draft error'))

      const fakePeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue({
        kind: 'space-member',
        spaceId: ada.charter.personaPage.spaceId as Branded<'SpaceId'>,
        principalId: alice.principalId as Branded<'SpacePrincipalId'>,
      })
      const callCtx = ctx.extend({
        invocation: {
          peer: fakePeer,
          signal: new AbortController().signal,
          request: { namespace: 'residentProfile', method: 'draftCharter', args: {} },
        } as never,
      })
      const service = callCtx.get('residentProfile') as ResidentProfileController
      await expect(service.draftCharter({ residentId: ada.id, baseRevision: 1, patch: {}, reason: 'r' }))
        .rejects.toThrow('custom draft error')
    })

  })

  it('binds a charter proposal to its audited Inbox approval and rejects stale revisions', async () => {
    const { ctx, ada, alice, bindAlice, invokeRpc } = await bootHarness()
    const proof = await bindAlice()
    const draft = async (purpose: string) => {
      const { body } = await invokeRpc(proof, 'draftCharter', {
        residentId: ada.id, baseRevision: 1, patch: { purpose, budget: { dailyCostLimitUsd: 20 } }, reason: purpose,
      })
      expect(body.result.ok).toBe(true)
      if (!body.result.ok) throw new Error(body.result.error.message)
      return body.result.value as { proposalId: string; approvalId: string }
    }
    const first = await draft('Analyze weekly metrics')
    expect((await invokeRpc(proof, 'getProfile', { residentId: ada.id })).body.result).toMatchObject({
      ok: true, value: { pendingCharter: { ...first, charter: { purpose: 'Analyze weekly metrics' } } },
    })
    const second = await draft('Analyze daily metrics')
    const approve = (proposalId: string, approvalId: string) =>
      invokeRpc(proof, 'applyCharterProposal', { residentId: ada.id, proposalId, approvalId })
    const itemId = humanInbox.InboxItemId(first.approvalId)
    expect(ctx.humanInbox.get(itemId)?.state).toBe('open')
    expect((await approve(first.proposalId, 'forged')).body.result).toMatchObject({
      ok: false, error: { code: 'resident-profile/forbidden' },
    })
    expect((await approve(second.proposalId, first.approvalId)).body.result).toMatchObject({
      ok: false, error: { code: 'resident-profile/forbidden' },
    })
    expect(ctx.humanInbox.get(itemId)?.state).toBe('open')
    expect((await approve(first.proposalId, first.approvalId)).body.result).toMatchObject({
      ok: true, value: { residentId: ada.id, revision: 2 },
    })
    expect(ctx.humanInbox.audit(itemId)).toContainEqual(expect.objectContaining({
      action: 'approved', actor: { kind: 'human', principal: alice.principalId },
    }))
    expect(ctx.residents.get(ada.id)?.charter.purpose).toBe('Analyze weekly metrics')
    expect((await approve(second.proposalId, second.approvalId)).body.result).toMatchObject({
      ok: false, error: { code: 'resident-profile/revision-conflict' },
    })
    expect(ctx.humanInbox.get(humanInbox.InboxItemId(second.approvalId))?.state).toBe('open')
  })
})
