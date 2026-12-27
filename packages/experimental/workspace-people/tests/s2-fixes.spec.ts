/** Regression tests for S2 workspace-people fixes: inbox agentId sync, setAgentEnvironment, saveAgentProfile, and harnessId. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { peopleDomainMigration, peopleDomainSpec } from '../src/index.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('S2 workspace-people fixes', () => {
  it('bumps person and includes waiting items matched by agentId even when from.kind is not agent', async () => {
    const { domain, human, owner, inbox, space } = await fixture()
    const beforeRev = domain.get('person', EntityId('ask'), human(owner))?.rev ?? 0
    const item = await inbox.post({
      kind: 'approval',
      title: 'Review release notes',
      to: [owner],
      from: { kind: 'human', principal: owner },
      agentId: 'ask',
      spaceId: space.id,
    } as never)
    // Wait a microtask for async bump triggered by humanInbox.onChange
    await new Promise(resolve => setTimeout(resolve, 15))
    const after = domain.get('person', EntityId('ask'), human(owner))
    expect(after?.rev ?? 0).toBeGreaterThan(beforeRev)
    expect(after?.['waiting']).toEqual([expect.objectContaining({ id: item.id, title: 'Review release notes' })])
  })

  it('validates and persists setAgentEnvironment with strict schemaKit rules and projects onto person', async () => {
    const { domain, human, owner } = await fixture()

    // Structured EnvironmentSection matching client-ui-customize settings-controller
    const setRes = await domain.act('setAgentEnvironment', {
      agent: 'ask',
      environment: { mode: 'own', request: { provider: 'ssh' } },
    }, human(owner))
    expect(setRes.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))?.['environment']).toEqual({
      mode: 'own',
      request: { provider: 'ssh' },
    })

    // Shorthand string works
    const hostRes = await domain.act('setAgentEnvironment', { agent: 'ask', environment: 'host' }, human(owner))
    expect(hostRes.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))?.['environment']).toEqual({ mode: 'host' })

    // Invalid environment mode / unknown field rejected strictly
    const badRes = await domain.act('setAgentEnvironment', {
      agent: 'ask',
      environment: { mode: 'invalid-mode', extra: 123 },
    }, human(owner))
    expect(badRes.ok).toBe(false)
    if (!badRes.ok) expect(badRes.status).toBe('invalid')

    // Clearing via null removes environment from projection
    const clearRes = await domain.act('setAgentEnvironment', { agent: 'ask', environment: null }, human(owner))
    expect(clearRes.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))?.['environment']).toBeUndefined()
  })

  it('commits all agent profile fields atomically in one saveAgentProfile call', async () => {
    const { domain, human, owner } = await fixture()
    const res = await domain.act('saveAgentProfile', {
      id: 'ask',
      name: 'Ask Prime',
      avatar: 'crown:#6d28d9',
      about: 'Atomic profile bio',
      role: 'Staff Engineer',
      reportsTo: owner,
      prompt: 'Always verify tests before replying.',
      autonomy: 'auto',
      environment: { mode: 'own', profile: 'gui' },
    }, human(owner))
    expect(res.ok).toBe(true)
    // Duties belong to the duty schedule; the profile no longer takes a list that nothing runs.
    expect(await domain.act('saveAgentProfile', { id: 'ask', duties: [] }, human(owner)))
      .toMatchObject({ ok: false, remediation: { unknownFields: ['duties'] } })

    const person = domain.get('person', EntityId('ask'), human(owner))
    expect(person).toMatchObject({
      name: 'Ask Prime',
      avatar: 'crown:#6d28d9',
      about: 'Atomic profile bio',
      title: 'Staff Engineer',
      reportsTo: owner,
      prompt: 'Always verify tests before replying.',
      autonomy: 'auto',
      environment: { mode: 'own', profile: 'gui' },
    })
  })

  it('persists harnessId across createAgent, saveAgentProfile, setAgentHarness, and durable storage reopen', async () => {
    const media = new MemoryStorageMedia()
    const host = await setup({ media })
    const { ctx, domain, human, owner, space } = host

    // 1. createAgent persists explicit harnessId and projects it onto the person entity
    const created = await domain.act('createAgent', {
      name: 'Codex Bot',
      model: 'openai/gpt-5',
      harnessId: 'codex',
      prompt: 'Ship verified code.',
    }, human(owner))
    expect(created.ok).toBe(true)
    if (!created.ok) {
      await ctx.fiber.dispose()
      return
    }
    expect(typeof created.value).toBe('string')
    const createdId = typeof created.value === 'string' ? created.value : ''
    expect(domain.get('person', EntityId(createdId), human(owner))?.['harnessId']).toBe('codex')

    // 2. saveAgentProfile round-trips every supported execution harness identifier
    for (const harnessId of ['orsus', 'codex', 'claude-code', 'antigravity', 'gemini-cli', 'opencode'] as const) {
      const saved = await domain.act('saveAgentProfile', {
        id: createdId,
        harnessId,
      }, human(owner))
      expect(saved.ok).toBe(true)
      expect(domain.get('person', EntityId(createdId), human(owner))?.['harnessId']).toBe(harnessId)
    }

    // 3. setAgentHarness updates, validates, and persists durably in the profile table
    const switched = await domain.act('setAgentHarness', {
      agent: createdId,
      harnessId: 'Claude-Code',
    }, human(owner))
    expect(switched.ok).toBe(true)
    expect(domain.get('person', EntityId(createdId), human(owner))?.['harnessId']).toBe('claude-code')

    const badHarness = await domain.act('setAgentHarness', {
      agent: createdId,
      harnessId: 'invalid harness!!',
    }, human(owner))
    expect(badHarness.ok).toBe(false)
    if (!badHarness.ok) expect(badHarness.status).toBe('invalid')

    // 4. Verify durable persistence across full Host disposal and storageDomain reopen (restart simulation)
    await ctx.fiber.dispose()
    const restartedCtx = new Context()
    await mountMemoryStorageDomain(restartedCtx, { media })
    try {
      const reopened = await restartedCtx.storageDomain.open(peopleDomainSpec, peopleDomainMigration)
      try {
        const storedRow = scopedTable(reopened.table('profile'), space.id).get(createdId)
        expect(storedRow?.harnessId).toBe('claude-code')
      } finally {
        await reopened.close()
      }
    } finally {
      await restartedCtx.fiber.dispose()
    }

    // 5. Clearing via null removes the stored harnessId override cleanly
    const host2 = await fixture()
    const setRes = await host2.domain.act('setAgentHarness', { agent: 'ask', harnessId: 'opencode' }, host2.human(host2.owner))
    expect(setRes.ok).toBe(true)
    expect(host2.domain.get('person', EntityId('ask'), host2.human(host2.owner))?.['harnessId']).toBe('opencode')
    const cleared = await host2.domain.act('setAgentHarness', { agent: 'ask', harnessId: null }, host2.human(host2.owner))
    expect(cleared.ok).toBe(true)
    expect(host2.domain.get('person', EntityId('ask'), host2.human(host2.owner))?.['harnessId']).toBeUndefined()
  })
})
