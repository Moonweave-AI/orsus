/** Engine behavior: every result path, authority path, approval replay, undo, activity, and the change stream. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AUTONOMY_VECTORS } from '@moonweaveai/orsus-experimental-resident'
import {
  EntityId, WorkspaceActionInvalid, WorkspaceActivityLost, WorkspaceKindUnknown,
  type ActionDefinition, type ActResult, type WorkspaceDomainService,
} from '../src/index.ts'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import type { workspaceDomainSpec } from '../src/schema.ts'
import { registerNotes, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  const notes = registerNotes(host)
  return { host, notes, ...host }
}

const ok = (result: ActResult) => {
  if (!result.ok) throw new Error(`expected ok, got ${result.status}: ${result.reason.key}`)
  return result
}

describe('applied actions', () => {
  it('creates, renames, and deletes a label with activity rows, undo handles, and stream batches', async () => {
    const { domain, owner, human, changes } = await fixture()
    const created = ok(await domain.act('label.create', { name: 'Urgent', color: 'red' }, human(owner)))
    expect(created.value).toMatchObject({ rev: 1, name: 'Urgent', color: 'red' })
    expect(created.undo).toEqual({ id: created.id, label: { key: 'label.created', params: { name: 'Urgent' } } })
    expect(created.patches).toEqual([{ kind: 'label', id: (created.value as { id: string }).id, rev: 1, op: 'put' }])
    const id = (created.value as { id: string }).id
    ok(await domain.act('label.rename', { id, name: 'Soon' }, human(owner)))
    const tinted = ok(await domain.act('label.recolor', { id, color: 'red' }, human(owner)))
    expect(domain.get('label', EntityId(id), human(owner))).toMatchObject({ color: 'red' })
    expect(tinted.undo).toBeDefined()
    ok(await domain.act('label.recolor', { id, color: null }, human(owner)))
    expect(domain.get('label', EntityId(id), human(owner))).not.toHaveProperty('color')
    const deleted = ok(await domain.act('label.delete', { id }, human(owner)))
    expect(deleted.patches).toEqual([{ kind: 'label', id, rev: 5, op: 'drop' }])
    expect(domain.get('label', EntityId(id), human(owner))).toBeUndefined()
    expect(changes.map(change => change.seq)).toEqual([1, 2, 3, 4, 5])
    expect(new Set(changes.map(change => change.epoch)).size).toBe(1)
    expect(changes[0]).toMatchObject({ activityId: created.id })
    const page = domain.activity({}, human(owner))
    expect(page.items.map(item => item.op)).toEqual(['label.delete', 'label.recolor', 'label.recolor'])
    expect(page.items[0]).toMatchObject({
      kind: 'routine', result: 'applied', actor: { kind: 'human', id: owner }, undoable: true,
      target: { kind: 'label', id, label: 'Soon' }, text: { key: 'label.deleted', params: { name: 'Soon' } },
    })
  })

  it('serves labels per Space with filter and paging, and hides other Spaces', async () => {
    const { domain, owner, stranger, human, other } = await fixture()
    for (const name of ['b', 'a', 'c']) ok(await domain.act('label.create', { name }, human(owner)))
    const first = domain.query('label', { limit: 2 }, human(owner))
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()
    const second = domain.query('label', { limit: 2, cursor: first.nextCursor! }, human(owner))
    expect(second.items).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
    expect(domain.query('label', { where: { name: 'a' } }, human(owner)).items).toMatchObject([{ name: 'a' }])
    expect(domain.query('label', {}, human(stranger, other.id)).items).toEqual([])
    const labelId = first.items[0]!.id
    expect(domain.get('label', labelId, human(stranger, other.id))).toBeUndefined()
    expect(() => domain.query('nope', {}, human(owner))).toThrow(WorkspaceKindUnknown)
  })

  it('refuses duplicate registrations and disposes them', async () => {
    const { domain, notes } = await fixture()
    expect(() => domain.registerKind('note', { list: () => ({ items: [], nextCursor: null }), get: () => undefined })).toThrow(/already registered/)
    expect(() => domain.registerAction('note.write', { authority: 'routine', input: { safeParse: () => ({ success: false, error: { message: 'x' } }) }, plan: () => { throw new Error('x') } })).toThrow(/already registered/)
    notes.dispose()
    notes.dispose()
    expect(() => domain.query('note', {}, { kind: 'human', id: 'x', spaceId: 'y' })).toThrow(WorkspaceKindUnknown)
  })
})

describe('request problems', () => {
  it('reports unknown actions, bad input, plan and apply refusals as invalid results', async () => {
    const { domain, owner, human } = await fixture()
    expect(await domain.act('nope', {}, human(owner))).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'act.unknown-action' } })
    expect(await domain.act('label.rename', { id: 1 }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'act.invalid-input' } })
    expect(await domain.act('label.rename', { id: 'missing', name: 'x' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'label.not-found' } })
    expect(await domain.act('note.bad', { mode: 'plan-invalid' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'note.bad-plan' } })
    expect(await domain.act('note.bad', { mode: 'apply-invalid' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'note.bad-apply' } })
    expect(await domain.act('note.bad', { mode: 'plan-forbidden' }, human(owner))).toMatchObject({ status: 'forbidden', reason: { key: 'note.barred' } })
    expect(domain.activity({ op: 'note.bad' }, human(owner)).items).toMatchObject([
      { result: 'refused', kind: 'never', target: { kind: 'note', id: 'bad', label: 'Bad' }, text: { key: 'note.tried-bad' } },
    ])
    await expect(domain.act('note.bad', { mode: 'plan-throws' }, human(owner))).rejects.toThrow('plan exploded')
    await expect(domain.act('note.bad', { mode: 'apply-throws' }, human(owner))).rejects.toThrow('apply exploded')
    const created = ok(await domain.act('label.create', { name: 'dup', id: 'fixed' }, human(owner)))
    expect(created.value).toMatchObject({ id: 'fixed' })
    expect(await domain.act('label.create', { name: 'dup', id: 'fixed' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'label.exists' } })
  })

  it('does not lose a delete when the label was renamed after planning', async () => {
    const { domain, owner, human } = await fixture()
    ok(await domain.act('label.create', { name: 'x', id: 'race2' }, human(owner)))
    const results = await Promise.all([
      domain.act('label.rename', { id: 'race2', name: 'y' }, human(owner)),
      domain.act('label.delete', { id: 'race2' }, human(owner)),
    ])
    expect(results[1]).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'label.changed' } })
  })

  it('does not lose an update when two renames plan against the same revision', async () => {
    const { domain, owner, human } = await fixture()
    ok(await domain.act('label.create', { name: 'x', id: 'race' }, human(owner)))
    const results = await Promise.all([
      domain.act('label.rename', { id: 'race', name: 'y' }, human(owner)),
      domain.act('label.rename', { id: 'race', name: 'z' }, human(owner)),
    ])
    expect(results.map(result => result.ok)).toEqual([true, false])
    expect(results[1]).toMatchObject({ status: 'invalid', reason: { key: 'label.changed' } })
    expect(domain.get('label', EntityId('race'), human(owner))).toMatchObject({ name: 'y', rev: 2 })
  })

  it('reports who cannot act at all', async () => {
    const { domain, guest, stranger, human, agent, owner } = await fixture()
    const input = { name: 'x' }
    expect(await domain.act('label.create', input, human(guest))).toMatchObject({ status: 'forbidden', reason: { key: 'act.viewer' } })
    expect(await domain.act('label.create', input, human(stranger))).toMatchObject({ status: 'invalid', reason: { key: 'act.unknown-actor' } })
    expect(await domain.act('label.create', input, agent('gone'))).toMatchObject({ status: 'forbidden', reason: { key: 'act.frozen' } })
    expect(await domain.act('label.create', input, agent('nobody'))).toMatchObject({ status: 'invalid', reason: { key: 'act.unknown-actor' } })
    expect(await domain.act('label.create', input, agent('abroad'))).toMatchObject({ status: 'invalid', reason: { key: 'act.unknown-actor' } })
    const rows = domain.activity({ result: 'refused' }, human(owner)).items
    expect(rows.map(row => row.text.key)).toEqual(['act.frozen', 'act.viewer'])
    expect(rows[0]).toMatchObject({ kind: 'never', actor: { kind: 'agent', id: 'gone' } })
  })

  it('refuses a never action for everyone and logs it', async () => {
    const { domain, owner, human, agent } = await fixture()
    expect(await domain.act('note.nuke', {}, human(owner))).toMatchObject({ status: 'forbidden', reason: { key: 'act.never', params: { action: 'note.nuke' } } })
    expect(await domain.act('note.nuke', {}, agent('full'))).toMatchObject({ status: 'forbidden' })
    expect(domain.activity({ op: 'note.nuke' }, human(owner)).items).toHaveLength(2)
  })
})

describe('raised authority', () => {
  it('lets one plan ask for a stricter class than the action registered and ignores a lower one', async () => {
    const { domain, owner, human, agent, inbox } = await fixture()
    expect(ok(await domain.act('note.raise', { id: 'n1', to: 'routine' }, agent('ask'))).value).toBeNull()
    expect(await domain.act('note.raise', { id: 'n1', to: 'sensitive' }, agent('ask'))).toMatchObject({ ok: false, status: 'pending' })
    expect(inbox.items).toHaveLength(1)
    expect(ok(await domain.act('note.raise', { id: 'n1', to: 'sensitive' }, agent('full'))).value).toBeNull()
    expect(ok(await domain.act('note.raise', { id: 'n1', to: 'sensitive' }, human(owner))).value).toBeNull()
    expect(await domain.act('note.raise', { id: 'n1', to: 'never' }, human(owner))).toMatchObject({ status: 'forbidden', reason: { key: 'act.never' } })
  })
})

describe('bindings', () => {
  it('stops on bindings until the caller forces, and an agent forcing a routine action asks first', async () => {
    const { domain, owner, human, agent, notes, inbox } = await fixture()
    notes.used.add('n1')
    const blocked = await domain.act('note.touch', { id: 'n1' }, human(owner))
    expect(blocked).toMatchObject({ ok: false, status: 'in-use', reason: { key: 'act.in-use', params: { count: 1 } }, bindings: [{ kind: 'run', why: 'run' }] })
    expect(ok(await domain.act('note.touch', { id: 'n1' }, human(owner), { force: true })).patches).toEqual([])
    const agentForced = await domain.act('note.touch', { id: 'n1' }, agent('ask'), { force: true })
    expect(agentForced).toMatchObject({ ok: false, status: 'pending' })
    expect(inbox.items).toHaveLength(1)
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(domain.activity({ result: 'applied', op: 'note.touch' }, human(owner)).items[0]).toMatchObject({ target: { label: 'n1' }, allowedBy: owner })
  })
})

describe('agent authority', () => {
  it('runs routine actions at once and records the agent as source', async () => {
    const { domain, owner, human, agent } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, agent('ask')))
    expect(domain.activity({}, human(owner)).items[0]).toMatchObject({ actor: { kind: 'agent', id: 'ask' }, kind: 'routine' })
  })

  it('asks for a sensitive action under Ask autonomy, then replays it as the agent when a member allows', async () => {
    const { domain, owner, human, agent, inbox, notes, changes } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    const pending = await domain.act('note.drop', { id: 'a' }, agent('ask'))
    expect(pending).toMatchObject({ ok: false, status: 'pending', itemId: 'item-1', reason: { key: 'act.pending', params: { action: 'note.drop' } } })
    expect(notes.notes.has('a')).toBe(true)
    expect(inbox.items[0]).toMatchObject({
      kind: 'approval', section: 'workspace-action', from: { kind: 'agent', resident: 'ask' }, to: [owner],
    })
    expect(inbox.items[0]!.basis.trigger).toMatch(/^workspace-action:/)
    expect(inbox.items[0]!.title).toBe('Approval requested: note.drop-ask')
    expect(inbox.items[0]!.body).toContain('note.drop-ask')
    expect(inbox.items[0]!.body).toContain('id: a')
    expect(inbox.items[0]!.body).toContain('note.drop-consequence')
    expect(inbox.items[0]!.request).toEqual({
      action: 'note.drop', text: { key: 'note.drop-ask', params: { id: 'a' } }, consequence: { key: 'note.drop-consequence' },
    })
    expect(domain.activity({ result: 'pending' }, human(owner)).items).toMatchObject([{ actor: { kind: 'agent', id: 'ask' }, kind: 'sensitive', item: 'item-1', text: { key: 'note.drop-ask' } }])
    const before = changes.length
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(notes.notes.has('a')).toBe(false)
    expect(changes).toHaveLength(before + 1)
    const applied = domain.activity({ op: 'note.drop', result: 'applied' }, human(owner)).items
    expect(applied).toMatchObject([{ actor: { kind: 'agent', id: 'ask' }, allowedBy: owner, item: 'item-1', kind: 'sensitive' }])
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(domain.activity({ op: 'note.drop' }, human(owner)).items).toHaveLength(2)
  })

  it('lets an agent that lives in the Space, without being a member, read the team activity', async () => {
    const { domain, owner, human, agent } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    expect(domain.activity({ op: 'note.write' }, agent('ask')).items).toMatchObject([{ op: 'note.write', actor: { id: owner } }])
  })

  it('applies an allowed stored request from a person without waking any Session', async () => {
    const host = await fixture()
    const { ctx, owner, member, human, agent, inbox, restart } = host
    ok(await host.domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    await host.domain.act('note.drop', { id: 'a' }, agent('ask'))
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    const stores: Awaited<ReturnType<typeof ctx.storageDomain.open<typeof workspaceDomainSpec>>>[] = []
    vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec: Parameters<typeof open>[0]) => {
      const opened = await open(spec)
      if (spec.name === 'workspace_domain') stores.push(opened)
      return opened
    })
    const restarted = await restart()
    const notes = registerNotes({ ...host, domain: restarted })
    notes.notes.set('a', { text: 'hi', rev: 1 })
    const [key, stored] = [...stores[0]!.table('pending').entries()][0]!
    await stores[0]!.transaction((tx) => { tx.table('pending').put(key, { ...stored, actor: human(member) }) })
    const read = vi.spyOn(inbox, 'get')
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await restarted.flush()
    expect(notes.notes.has('a')).toBe(false)
    expect(restarted.activity({ op: 'note.drop', result: 'applied' }, human(owner)).items)
      .toMatchObject([{ actor: { kind: 'human', id: member }, allowedBy: owner }])
    expect(read).not.toHaveBeenCalled()
  })

  it('records a denial or expiry and applies nothing', async () => {
    const { domain, owner, human, agent, inbox, notes } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    inbox.settle(0, 'rejected', { kind: 'human', principal: owner })
    inbox.settle(1, 'expired', undefined, 'expired')
    inbox.settle(2, 'done', { kind: 'human', principal: owner })
    await domain.flush()
    expect(notes.notes.has('a')).toBe(true)
    expect(domain.activity({ result: 'denied' }, human(owner)).items.map(row => row.text)).toEqual([
      { key: 'act.denied', params: { action: 'note.drop' } }, { key: 'act.denied', params: { action: 'note.drop' } }, { key: 'act.denied', params: { action: 'note.drop' } },
    ])
  })

  it('never lets an agent approve, and ignores unrelated and non-final inbox changes', async () => {
    const { domain, owner, human, agent, inbox, notes } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    inbox.settle(0, 'approved', { kind: 'agent', resident: 'full' })
    await domain.flush()
    expect(notes.notes.has('a')).toBe(true)
    expect(domain.activity({ result: 'refused' }, human(owner)).items[0]).toMatchObject({ kind: 'never', text: { key: 'act.approve-own' } })
    const listener = [...inbox.listeners][0]!
    const item = inbox.items[0]!
    listener({ type: 'posted', item })
    listener({ type: 'decided', item: { ...item, section: 'approval' } })
    listener({ type: 'decided', item: { ...item, basis: {} } })
    listener({ type: 'decided', item: { ...item, basis: { trigger: 'workspace-action:unknown' }, state: 'approved' } })
    await domain.flush()
    expect(domain.activity({}, human(owner)).items.filter(row => row.op === 'note.drop')).toHaveLength(2)
  })

  it('runs a sensitive action without asking under Full autonomy and records the agent as approver', async () => {
    const { domain, owner, human, agent, inbox } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    const done = ok(await domain.act('note.drop', { id: 'a' }, agent('full')))
    expect(done.undo).toBeUndefined()
    expect(inbox.items).toHaveLength(0)
    expect(domain.activity({ op: 'note.drop' }, human(owner)).items[0]).toMatchObject({ allowedBy: 'full', undoable: false })
  })

  it('treats a capped Full agent as Ask, and an agent without a class level as Ask', async () => {
    const { domain, owner, human, agent, residents } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    expect(await domain.act('note.drop', { id: 'a' }, agent('capped'))).toMatchObject({ status: 'pending' })
    residents.get('ask')!.charter.autonomy = {}
    expect(await domain.act('note.drop', { id: 'a' }, agent('ask'))).toMatchObject({ status: 'pending' })
  })

  it('refuses a sensitive request when no member can approve, and cleans up when posting fails', async () => {
    const { domain, owner, human, agent, inbox, registry } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    inbox.failPost = new Error('inbox closed')
    await expect(domain.act('note.drop', { id: 'a' }, agent('ask'))).rejects.toThrow('inbox closed')
    inbox.failPost = undefined
    vi.spyOn(registry, 'listMembers').mockReturnValue([])
    expect(await domain.act('note.drop', { id: 'a' }, agent('ask'))).toMatchObject({ ok: false, status: 'refused', reason: { key: 'act.no-approver' } })
    expect(inbox.items).toHaveLength(0)
  })

  it('refuses a request whose input is not JSON', async () => {
    const { domain, agent, host } = await fixture()
    expect(await domain.act('note.drop', { id: 'a', extra: () => 1 }, agent('ask'))).toMatchObject({ status: 'invalid', reason: { key: 'act.invalid-input' } })
    expect(host.inbox.items).toHaveLength(0)
  })

  it('records a failed replay as a refused row', async () => {
    const { domain, owner, human, agent, inbox, notes, host } = await fixture()
    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    host.resident('ask', 'archived')
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(notes.notes.has('a')).toBe(true)
    expect(domain.activity({ result: 'refused' }, human(owner)).items[0]).toMatchObject({ text: { key: 'act.replay-failed', params: { action: 'note.drop', detail: 'act.frozen' } } })
  })
})

describe('secret values of a waiting request', () => {
  const secret = z.object({ name: z.string(), secret: z.string().optional() })
  const store = (domain: WorkspaceDomainService, stored: string[]) => domain.registerAction('secret.store', {
    managerDecides: true, authority: 'routine', input: secret, summary: 'Store a secret.',
    withoutSecrets: input => input.secret === undefined ? input : { ...input, secret: 'hidden' },
    plan: input => ({
      target: { kind: 'note', id: EntityId(input.name), label: input.name }, text: { key: 'secret.stored', params: { name: input.name } },
      apply: () => { stored.push(input.secret ?? 'none'); return Promise.resolve({ value: null, patches: [] }) },
    }),
  } satisfies ActionDefinition<z.infer<typeof secret>>)

  it('stores and shows the request without them and applies the approved action with them', async () => {
    const { domain, owner, human, agent, inbox } = await fixture()
    const stored: string[] = []
    store(domain, stored)
    expect(await domain.act('secret.store', { name: 'Mail', secret: 'sk-1' }, agent('full'))).toMatchObject({ status: 'pending' })
    await domain.act('secret.store', { name: 'Plain' }, agent('full'))
    expect(inbox.items[0]!.title).toBe('Approval requested: Store a secret (Mail)')
    expect(inbox.items[0]!.toolCall?.arguments).toBe('{"name":"Mail","secret":"hidden"}')
    expect(inbox.items[1]!.toolCall?.arguments).toBe('{"name":"Plain"}')
    expect(JSON.stringify([inbox.items, domain.activity({}, human(owner))])).not.toContain('sk-1')
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    inbox.settle(1, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(stored.toSorted()).toEqual(['none', 'sk-1'])
  })

  it('leaves a manager-only request to the Inbox, and lets anyone named on another item decide it', async () => {
    const { domain, guest, agent, inbox } = await fixture()
    store(domain, [])
    expect(await domain.inspectApproval!('secret.store', { name: 'Mail' }, agent('full'))).toBeUndefined()
    expect(inbox.policies[0]!({ section: 'collab-wave', basis: {} } as never, guest)).toBe(true)
  })

  it('refuses the approval after a restart, because the values are gone', async () => {
    const { domain, owner, human, agent, inbox, restart } = await fixture()
    const stored: string[] = []
    store(domain, stored)
    await domain.act('secret.store', { name: 'Mail', secret: 'sk-1' }, agent('full'))
    const restarted = await restart()
    store(restarted, stored)
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await restarted.flush()
    expect(stored).toEqual([])
    expect(restarted.activity({ result: 'refused' }, human(owner)).items[0]).toMatchObject({ text: { key: 'act.secrets-lost', params: { action: 'secret.store' } } })
  })
})

describe('plan extensions', () => {
  it('logs a refused row and returns forbidden when the plan forbids the actor', async () => {
    const { domain, owner, human, agent } = await fixture()
    ok(await domain.act('note.forbid', {}, human(owner)))
    expect(await domain.act('note.forbid', {}, agent('full'))).toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'note.agents-cannot' } })
    expect(domain.activity({ result: 'refused' }, human(owner)).items[0]).toMatchObject({ op: 'note.forbid', kind: 'never', text: { key: 'note.agents-cannot' } })
  })

  it('treats a routine action as sensitive for an agent when the plan says so', async () => {
    const { domain, owner, human, agent, inbox } = await fixture()
    ok(await domain.act('note.invite', { person: 'agent' }, agent('ask')))
    ok(await domain.act('note.invite', { person: 'human' }, human(owner)))
    expect(await domain.act('note.invite', { person: 'human' }, agent('ask'))).toMatchObject({ ok: false, status: 'pending' })
    expect(inbox.items).toHaveLength(1)
    ok(await domain.act('note.invite', { person: 'human' }, agent('full')))
  })

  it('applies a silent action without an activity row or an undo handle', async () => {
    const { domain, owner, human } = await fixture()
    const result = ok(await domain.act('note.view', { id: 'a' }, human(owner)))
    expect(result).toMatchObject({ value: 'a', id: '' })
    expect(result.undo).toBeUndefined()
    expect(domain.activity({ op: 'note.view' }, human(owner)).items).toEqual([])
  })

  it('lets a stored allowance cover a sensitive agent action before autonomy is consulted', async () => {
    const { domain, owner, human, agent, inbox, notes } = await fixture()
    notes.allowance.by = owner
    expect(ok(await domain.act('note.cap', { id: 'a' }, agent('ask'))).value).toBe('a')
    expect(domain.activity({ op: 'note.cap' }, human(owner)).items[0]).toMatchObject({ allowedBy: owner, result: 'applied' })
    expect(inbox.items).toHaveLength(0)
    delete notes.allowance.by
    expect(await domain.act('note.cap', { id: 'a' }, agent('ask'))).toMatchObject({ status: 'pending' })
  })

  it('tells settlement observers what was decided, and survives an observer that fails', async () => {
    const { domain, owner, human, agent, inbox } = await fixture()
    const seen: unknown[] = []
    const stop = domain.onSettled((settled) => { seen.push(settled); return Promise.resolve() })
    const stopBroken = domain.onSettled(() => Promise.reject(new Error('observer failed')))
    await domain.act('note.cap', { id: 'a' }, agent('ask'))
    await domain.act('note.cap', { id: 'b' }, agent('ask'))
    await domain.act('note.drop', { id: 'c' }, agent('ask'))
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    inbox.items[0] = { ...inbox.items[0]!, decision: { verdict: 'approved', scope: 'hour', by: { kind: 'human', principal: owner }, at: 2 } }
    for (const listener of inbox.listeners) listener({ type: 'decided', item: inbox.items[0] })
    inbox.settle(1, 'rejected', { kind: 'human', principal: owner })
    inbox.settle(2, 'rejected', { kind: 'human', principal: owner })
    await domain.flush()
    expect(seen).toMatchObject([
      { action: 'note.cap', capability: 'note-cap', approved: true, decidedBy: owner, itemId: 'item-1' },
      { approved: false, itemId: 'item-2' },
      { action: 'note.drop', approved: false, itemId: 'item-3' },
    ])
    expect(seen[2]).not.toHaveProperty('capability')
    expect(domain.activity({ op: 'note.cap', result: 'applied' }, human(owner)).items).toHaveLength(1)
    stop()
    stopBroken()
  })

  it('announces entity changes made outside an action on the Space stream', async () => {
    const { domain, space, changes } = await fixture()
    domain.announce(space.id, [{ kind: 'note', id: EntityId('a'), rev: 4, op: 'put', value: { id: EntityId('a'), rev: 4 } }])
    domain.announce(space.id, [])
    expect(changes).toEqual([expect.objectContaining({ spaceId: space.id, seq: 1, patches: [{ kind: 'note', id: 'a', rev: 4, op: 'put' }] })])
    expect(changes[0]!.activityId).toBeUndefined()
  })
})

describe('undo', () => {
  it('undoes a create, a rename, and a delete through stored inverses', async () => {
    const { domain, owner, human } = await fixture()
    const created = ok(await domain.act('label.create', { name: 'a', id: 'l1' }, human(owner)))
    const renamed = ok(await domain.act('label.rename', { id: 'l1', name: 'b' }, human(owner)))
    const undoRename = await domain.undo(renamed.id, human(owner))
    expect(undoRename).toMatchObject({ ok: true, value: null })
    expect(domain.get('label', EntityId('l1'), human(owner))).toMatchObject({ name: 'a' })
    const deleted = ok(await domain.act('label.delete', { id: 'l1' }, human(owner)))
    expect(await domain.undo(deleted.id, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('label', EntityId('l1'), human(owner))).toMatchObject({ name: 'a', rev: 5 })
    expect(await domain.undo(created.id, human(owner))).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    const rows = domain.activity({}, human(owner)).items
    expect(rows.some(row => row.op === 'undo:label.rename' && row.text.key === 'activity.undone')).toBe(true)
  })

  it('undoes a create when nothing changed afterwards', async () => {
    const { domain, owner, human } = await fixture()
    const created = ok(await domain.act('label.create', { name: 'a', id: 'l2' }, human(owner)))
    expect(await domain.undo(created.id, human(owner), 'req-1')).toMatchObject({ ok: true })
    expect(domain.get('label', EntityId('l2'), human(owner))).toBeUndefined()
    expect(await domain.undo(created.id, human(owner), 'req-1')).toMatchObject({ ok: true })
    expect(await domain.undo(created.id, human(owner), 'req-2')).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'undo.not-undoable' } })
  })

  it('refuses to undo after a later change, and writes nothing', async () => {
    const { domain, owner, human, changes } = await fixture()
    const first = ok(await domain.act('label.create', { name: 'a', id: 'l3' }, human(owner)))
    ok(await domain.act('label.rename', { id: 'l3', name: 'b' }, human(owner)))
    const seen = changes.length
    expect(await domain.undo(first.id, human(owner))).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(changes).toHaveLength(seen)
    expect(domain.get('label', EntityId('l3'), human(owner))).toMatchObject({ name: 'b' })
  })

  it('classifies unknown rows, guests, and an inverse that cannot run', async () => {
    const { domain, owner, guest, human, notes, registry } = await fixture()
    expect(await domain.undo('missing', human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'undo.not-found' } })
    const made = ok(await domain.act('note.write', { id: 'n', text: 'a' }, human(owner)))
    expect(await domain.undo(made.id, human(guest))).toMatchObject({ status: 'forbidden', reason: { key: 'undo.forbidden' } })
    const changed = ok(await domain.act('note.write', { id: 'm', text: 'a' }, human(owner)))
    notes.notes.delete('m')
    expect(await domain.undo(changed.id, human(owner))).toMatchObject({ status: 'refused', reason: { key: 'undo.changed-since' } })
    const plain = await registry.recordActivity({ spaceId: human(owner).spaceId, actorId: owner, action: 'plain', pageId: null, detail: 'x', inverse: { operation: 'workspace.inverse', input: { nonsense: true } } })
    expect(await domain.undo(plain, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'undo.not-undoable' } })
  })

  it('refuses when no owner serves a touched kind', async () => {
    const { domain, owner, human, notes } = await fixture()
    const made = ok(await domain.act('note.write', { id: 'n', text: 'a' }, human(owner)))
    notes.dispose()
    expect(await domain.undo(made.id, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'undo.not-undoable' } })
  })

  it('executes undo with force so bindings do not block reversing an unedited action, and returns the reason of a refused inverse', async () => {
    const { domain, owner, human, notes, registry } = await fixture()
    const made = ok(await domain.act('note.write', { id: 'n', text: 'a' }, human(owner)))
    notes.used.add('n')
    const forced = await domain.undo(made.id, human(owner))
    expect(forced).toMatchObject({ ok: true })
    expect(notes.notes.has('n')).toBe(false)

    const idInput = domain.schemaKit.object({ id: domain.schemaKit.string() })
    domain.registerAction('note.fail-inverse', {
      authority: 'routine',
      input: idInput,
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) },
        text: { key: 'note.fail' },
        apply: () => { throw new WorkspaceActionInvalid({ key: 'note.locked' }) },
      }),
    })
    domain.registerAction('note.with-bad-inverse', {
      authority: 'routine',
      input: idInput,
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) },
        text: { key: 'note.bad-inverse' },
        apply: () => Promise.resolve({ value: input.id, patches: [] }),
        inverse: () => ({ action: 'note.fail-inverse', input: { id: input.id } }),
      }),
    })
    const bad = ok(await domain.act('note.with-bad-inverse', { id: 'b' }, human(owner)))
    const blocked = await domain.undo(bad.id, human(owner))
    const batch = await domain.actBatch([{ id: 'one', action: 'note.with-bad-inverse', input: { id: 'c' } }], human(owner))
    if (!batch.ok) throw new Error('expected a committed batch')
    expect(await domain.undo(String(batch.undoId), human(owner))).toEqual({ ok: false, status: 'invalid', reason: { key: 'note.locked' } })
    expect(blocked).toEqual({ ok: false, status: 'invalid', reason: { key: 'note.locked' } })
    vi.spyOn(registry, 'undoActivity').mockRejectedValueOnce(new SpaceStateError('page/forbidden', 'closed'))
    expect(await domain.undo(bad.id, human(owner))).toMatchObject({ status: 'refused', reason: { key: 'undo.blocked', params: { detail: 'closed' } } })
  })

  it('applies the reversed steps of a batch again when a later one is refused, and says when that is impossible', async () => {
    const { domain, owner, human, notes } = await fixture()
    const idInput = domain.schemaKit.object({ id: domain.schemaKit.string() })
    domain.registerAction('note.locked', {
      authority: 'routine', input: idInput,
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.locked' },
        apply: () => { throw new WorkspaceActionInvalid({ key: 'note.locked' }) },
      }),
    })
    domain.registerAction('note.lock', {
      authority: 'routine', input: idInput,
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.lock' },
        apply: () => Promise.resolve({ value: input.id, patches: [] }),
        inverse: () => ({ action: 'note.locked', input: { id: input.id } }),
      }),
    })
    ok(await domain.act('note.write', { id: 'kept', text: 'one' }, human(owner)))
    const batchUndo = async (id: string, text: string): Promise<string> => {
      const batch = await domain.actBatch([
        { id: 'lock', action: 'note.lock', input: { id: 'l' } }, { id: 'write', action: 'note.write', input: { id, text } },
      ], human(owner))
      if (!batch.ok) throw new Error('expected a committed batch')
      return String(batch.undoId)
    }
    const first = await batchUndo('kept', 'two')
    expect(await domain.undo(first, human(owner))).toEqual({ ok: false, status: 'invalid', reason: { key: 'note.locked' } })
    expect(notes.notes.get('kept')?.text).toBe('two')
    // Reversing the creation of a note drops it, and a drop has no way back.
    const second = await batchUndo('fresh', 'new')
    expect(await domain.undo(second, human(owner))).toMatchObject({
      status: 'refused', reason: { key: 'undo.blocked', params: { detail: '1 of 1 reversed steps stayed reversed' } },
    })
  })

  it('can undo a refused batch later, and still refuses when someone changed an entity in between', async () => {
    const { domain, owner, human, notes } = await fixture()
    let blocked = true
    const write = (id: string, text: string) => {
      const rev = (notes.notes.get(id)?.rev ?? 0) + 1
      notes.notes.set(id, { text, rev })
      return { kind: 'note', id: EntityId(id), rev, op: 'put' as const }
    }
    domain.registerAction('note.guard', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'note', id: EntityId('g') }, text: { key: 'note.guard' },
        apply: () => Promise.resolve({ value: null, patches: [write('g', 'guarded')] }),
        inverse: () => ({ action: 'note.unguard', input: {} }),
      }),
    })
    domain.registerAction('note.unguard', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'note', id: EntityId('g') }, text: { key: 'note.unguard' },
        apply: () => {
          if (blocked) throw new WorkspaceActionInvalid({ key: 'note.locked' })
          return Promise.resolve({ value: null, patches: [write('g', 'free')] })
        },
      }),
    })
    domain.registerAction('note.pair', {
      authority: 'routine', input: z.object({ p: z.string(), q: z.string() }),
      plan: (input) => {
        const before = { p: notes.notes.get('p')!.text, q: notes.notes.get('q')!.text }
        return {
          target: { kind: 'note', id: EntityId('p') }, text: { key: 'note.pair' },
          apply: () => Promise.resolve({ value: null, patches: [write('p', input.p), write('q', input.q)] }),
          inverse: () => ({ action: 'note.pair', input: before }),
        }
      },
    })
    ok(await domain.act('note.write', { id: 'p', text: 'p1' }, human(owner)))
    ok(await domain.act('note.write', { id: 'q', text: 'q1' }, human(owner)))
    ok(await domain.act('label.create', { name: 'before', id: 'mixed' }, human(owner)))
    const batchUndo = async (name: string, text: string): Promise<string> => {
      const batch = await domain.actBatch([
        { id: 'guard', action: 'note.guard', input: {} },
        { id: 'label', action: 'label.rename', input: { id: 'mixed', name } },
        { id: 'pair', action: 'note.pair', input: { p: text, q: text } },
      ], human(owner))
      if (!batch.ok) throw new Error('expected a committed batch')
      return String(batch.undoId)
    }
    const refused = { ok: false, status: 'invalid', reason: { key: 'note.locked' } }
    const first = await batchUndo('after', 'two')
    expect(await domain.undo(first, human(owner))).toEqual(refused)
    expect(await domain.undo(first, human(owner))).toEqual(refused)
    blocked = false
    expect(await domain.undo(first, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('label', EntityId('mixed'), human(owner))).toMatchObject({ name: 'before' })
    expect([notes.notes.get('p')?.text, notes.notes.get('q')?.text]).toEqual(['p1', 'q1'])

    blocked = true
    const second = await batchUndo('later', 'three')
    expect(await domain.undo(second, human(owner))).toEqual(refused)
    ok(await domain.act('note.write', { id: 'q', text: 'theirs' }, human(owner)))
    blocked = false
    expect(await domain.undo(second, human(owner))).toMatchObject({ status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(notes.notes.get('q')?.text).toBe('theirs')
    expect(domain.get('label', EntityId('mixed'), human(owner))).toMatchObject({ name: 'later' })
  })

  it('undoes a batch that changed one entity twice, unless someone changed it afterwards', async () => {
    const { domain, owner, human, notes } = await fixture()
    ok(await domain.act('note.write', { id: 'n', text: 'before' }, human(owner)))
    const twice = async (): Promise<string> => {
      const batch = await domain.actBatch([
        { id: 'a', action: 'note.write', input: { id: 'n', text: 'first' } },
        { id: 'b', action: 'note.write', input: { id: 'n', text: 'second' } },
      ], human(owner))
      if (!batch.ok) throw new Error('expected a committed batch')
      return String(batch.undoId)
    }
    expect(await domain.undo(await twice(), human(owner))).toMatchObject({ ok: true })
    expect(notes.notes.get('n')?.text).toBe('before')
    const overtaken = await twice()
    ok(await domain.act('note.write', { id: 'n', text: 'theirs' }, human(owner)))
    expect(await domain.undo(overtaken, human(owner))).toMatchObject({ status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(notes.notes.get('n')?.text).toBe('theirs')
  })

  it('counts a reversed step whose second run fails as lost', async () => {
    const { domain, owner, human } = await fixture()
    const idInput = domain.schemaKit.object({ id: domain.schemaKit.string() })
    let runs = 0
    for (const [name, back] of [['note.there', 'note.back'], ['note.back', 'note.there'], ['note.stuck', 'note.never']] as const) {
      domain.registerAction(name, {
        authority: 'routine', input: idInput,
        plan: input => ({
          target: { kind: 'note', id: EntityId(input.id) }, text: { key: name },
          apply: () => {
            if (name === 'note.there' && (runs += 1) > 1) throw new Error('disk is full')
            return Promise.resolve({ value: input.id, patches: [] })
          },
          inverse: () => ({ action: back, input: { id: input.id } }),
        }),
      })
    }
    domain.registerAction('note.never', {
      authority: 'routine', input: idInput,
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.never' },
        apply: () => { throw new WorkspaceActionInvalid({ key: 'note.locked' }) },
      }),
    })
    const batch = await domain.actBatch([
      { id: 'one', action: 'note.stuck', input: { id: 's' } }, { id: 'two', action: 'note.there', input: { id: 't' } },
    ], human(owner))
    if (!batch.ok) throw new Error('expected a committed batch')
    expect(await domain.undo(String(batch.undoId), human(owner))).toMatchObject({
      status: 'refused', reason: { key: 'undo.blocked', params: { detail: '1 of 1 reversed steps stayed reversed' } },
    })
  })

  it('rethrows an unexpected ledger failure', async () => {
    const { domain, owner, human, registry } = await fixture()
    vi.spyOn(registry, 'undoActivity').mockRejectedValue(new Error('disk gone'))
    await expect(domain.undo('x', human(owner))).rejects.toThrow('disk gone')
  })

  it('lets an agent request an undo through the ledger as an agent source', async () => {
    const { domain, agent, registry } = await fixture()
    const made = ok(await domain.act('label.create', { name: 'x', id: 'by-agent' }, agent('ask')))
    const spy = vi.spyOn(registry, 'undoActivity')
    await domain.undo(made.id, agent('ask'))
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ source: 'agent' }))
  })
})

describe('undo of an entity that stays readable', () => {
  it('accepts a removal that left the entity at the removal revision', async () => {
    const { domain, owner, human } = await fixture()
    const archived = ok(await domain.act('soft.archive', {}, human(owner)))
    expect(await domain.undo(archived.id, human(owner))).toMatchObject({ ok: true })
  })
})

describe('activity log', () => {
  it('shows rows with partial metadata and system rows', async () => {
    const { domain, owner, human, registry, space } = await fixture()
    await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'bare', pageId: null, detail: 'bare.detail', entity: { kind: 'label', id: 'l' } })
    await registry.recordActivity({ spaceId: space.id, actorId: 'system', action: 'tick', pageId: null, detail: 'tick', source: 'system', entity: { kind: 'label', id: 'l', label: 'L' }, text: { key: 'tick' } })
    const [system, bare] = domain.activity({}, human(owner)).items
    expect(system).toMatchObject({ actor: { kind: 'system' }, target: { label: 'L' }, text: { key: 'tick' } })
    expect(bare).toMatchObject({ actor: { kind: 'human' }, kind: 'routine', text: { key: 'bare.detail' }, target: { kind: 'label', id: 'l' } })
    expect(bare?.target.label).toBeUndefined()
  })

  it('pages, filters, and skips rows other packages wrote', async () => {
    const { domain, owner, human, registry, space } = await fixture()
    await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'page-op', pageId: null, detail: 'x' })
    for (const name of ['a', 'b', 'c', 'd']) ok(await domain.act('label.create', { name, id: name }, human(owner)))
    const first = domain.activity({ limit: 2 }, human(owner))
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()
    const second = domain.activity({ cursor: first.nextCursor!, limit: 5 }, human(owner))
    expect(second.items).toHaveLength(2)
    expect(second.nextCursor).toBeNull()
    expect(domain.activity({ entityKind: 'label', entityId: EntityId('b') }, human(owner)).items).toHaveLength(1)
    expect(domain.activity({ actorId: 'nobody' }, human(owner)).items).toEqual([])
    expect(domain.activity({ limit: 0 }, human(owner)).items).toHaveLength(1)
    expect(domain.activity({ entityKind: 'other' }, human(owner))).toEqual({ items: [], nextCursor: null })
  })

  it('stops scanning at the configured scan limit and hands back a cursor', async () => {
    const { domain, owner, human, registry, space } = await fixture()
    for (let i = 0; i < 12; i += 1) await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'page-op', pageId: null, detail: String(i) })
    ok(await domain.act('label.create', { name: 'old', id: 'old' }, human(owner)))
    for (let i = 0; i < 12; i += 1) await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'page-op', pageId: null, detail: String(i) })
    const page = domain.activity({}, human(owner))
    expect(page.items).toEqual([])
    expect(page.nextCursor).not.toBeNull()
  })

  it('allows an active Stage-2 Resident agent to read Space workspace activity without a Stage-1 member row', async () => {
    const { domain, owner, human, agent } = await fixture()
    ok(await domain.act('label.create', { name: 'ops', id: 'l-ops' }, human(owner)))
    const page = domain.activity({}, agent('full'))
    expect(page.items.some(row => row.op === 'label.create' && row.target.id === 'l-ops')).toBe(true)
  })
})

describe('activity that cannot be recorded', () => {
  it('reports an applied action as unrecorded, and still publishes it', async () => {
    const { domain, owner, human, registry, changes } = await fixture()
    vi.spyOn(registry, 'recordActivity').mockRejectedValue(new Error('ledger down'))
    await expect(domain.act('label.create', { name: 'x', id: 'lost' }, human(owner))).rejects.toBeInstanceOf(WorkspaceActivityLost)
    expect(domain.get('label', EntityId('lost'), human(owner))).toBeDefined()
    expect(changes.at(-1)).toMatchObject({ patches: [{ id: 'lost' }] })
    expect(changes.at(-1)?.activityId).toBeUndefined()
  })

  it('reports an approval request as unrecorded', async () => {
    const { domain, agent, registry } = await fixture()
    vi.spyOn(registry, 'recordActivity').mockRejectedValue(new Error('ledger down'))
    await expect(domain.act('note.drop', { id: 'a' }, agent('ask'))).rejects.toBeInstanceOf(WorkspaceActivityLost)
  })

  it('logs an approval replay that cannot be recorded', async () => {
    const { domain, owner, agent, human, inbox, registry, ctx } = await fixture()
    const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => undefined)
    await domain.act('note.write', { id: 'a', text: 'x' }, human(owner))
    await domain.act('note.drop', { id: 'a' }, agent('ask'))
    vi.spyOn(registry, 'recordActivity').mockRejectedValue(new Error('ledger down'))
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("settling approval 'item-1' failed"), expect.any(Error))
  })

  it('applies an approved workspace action first and then wakes the idle originating session via followup', async () => {
    const { domain, owner, human, agent, inbox, notes, ctx } = await fixture()
    const order: string[] = []
    const followup = vi.fn(() => {
      // Verify the domain mutation was already applied before the wake prompt fires.
      expect(notes.notes.has('a')).toBe(false)
      order.push('wake')
    })
    ctx.provide('agents', {
      get: (id: string) => id === 'sess-origin'
        ? { id, status: 'idle', session: { seq: 0, eventAt: () => undefined }, followup }
        : undefined,
    } as never)

    ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))
    const pending = await domain.act('note.drop', { id: 'a' }, agent('ask'), { sessionId: 'sess-origin' })
    expect(pending).toMatchObject({ ok: false, status: 'pending' })
    inbox.settle(0, 'approved', { kind: 'human', principal: owner })
    await domain.flush()
    expect(notes.notes.has('a')).toBe(false)
    expect(followup).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['wake'])
  })

  it('distinguishes ask, auto, and full charter vectors for reversible writes, destructive deletes, and workforce actions', async () => {
    const { domain, owner, human, agent, residents, space, inbox } = await fixture()
    residents.set('vec-ask', { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { ...AUTONOMY_VECTORS.ask } } })
    residents.set('vec-auto', { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { ...AUTONOMY_VECTORS.auto } } })
    residents.set('vec-full', { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { ...AUTONOMY_VECTORS.full } } })

    const disposeCustom = [
      domain.registerAction('note.reorganize', {
        authority: 'sensitive',
        actionClass: 'write-domain',
        input: z.object({ id: z.string() }),
        plan: input => ({
          target: { kind: 'note', id: EntityId(input.id) },
          text: { key: 'note.reorganized' },
          apply: () => Promise.resolve({ value: input.id, patches: [] }),
          inverse: () => ({ action: 'note.touch', input: { id: input.id } }),
        }),
      }),
      domain.registerAction('team.hire', {
        authority: 'sensitive',
        actionClass: 'workforce',
        input: z.object({ name: z.string() }),
        plan: input => ({
          target: { kind: 'note', id: EntityId(input.name) },
          text: { key: 'team.hired' },
          apply: () => Promise.resolve({ value: input.name, patches: [] }),
        }),
      }),
    ]
    try {
      ok(await domain.act('note.write', { id: 'a', text: 'hi' }, human(owner)))

      // 1. Reversible non-destructive sensitive write: ask pends, auto and full apply directly.
      expect(await domain.act('note.reorganize', { id: 'a' }, agent('vec-ask'))).toMatchObject({ ok: false, status: 'pending' })
      expect((await domain.act('note.reorganize', { id: 'a' }, agent('vec-auto'))).ok).toBe(true)
      expect((await domain.act('note.reorganize', { id: 'a' }, agent('vec-full'))).ok).toBe(true)

      // 2. Destructive delete (`note.drop`): BOTH ask and auto escalate; full applies directly.
      expect(await domain.act('note.drop', { id: 'a' }, agent('vec-ask'))).toMatchObject({ ok: false, status: 'pending' })
      expect(await domain.act('note.drop', { id: 'a' }, agent('vec-auto'))).toMatchObject({ ok: false, status: 'pending' })
      expect(await domain.inspectApproval?.('note.drop', { id: 'a' }, agent('vec-auto'))).toBeDefined()
      expect(await domain.inspectApproval?.('note.drop', { id: 'a' }, agent('vec-full'))).toBeUndefined()

      // 3. Workforce mutation (`team.hire`): BOTH ask and auto escalate; full applies directly.
      expect(await domain.act('team.hire', { name: 'bob' }, agent('vec-ask'))).toMatchObject({ ok: false, status: 'pending' })
      expect(await domain.act('team.hire', { name: 'bob' }, agent('vec-auto'))).toMatchObject({ ok: false, status: 'pending' })
      expect((await domain.act('team.hire', { name: 'bob' }, agent('vec-full'))).ok).toBe(true)

      // 4. Full applies destructive delete cleanly without posting another inbox item.
      const beforeInbox = inbox.items.length
      expect((await domain.act('note.drop', { id: 'a' }, agent('vec-full'))).ok).toBe(true)
      expect(inbox.items.length).toBe(beforeInbox)
    } finally {
      for (const d of disposeCustom) d()
    }
  })
})

describe('a manager-only action in a Full Session', () => {
  it('runs at once on the prompt of its manager, records why, and still waits for anyone else', async () => {
    const { ctx, domain, owner, human, agent, inbox } = await fixture()
    const stored: string[] = []
    domain.registerAction('setting.change', {
      managerDecides: true, authority: 'routine', input: z.object({}), summary: 'Change a setting.',
      plan: () => ({
        target: { kind: 'note', id: EntityId('s') }, text: { key: 'setting.changed' },
        apply: () => { stored.push('changed'); return Promise.resolve({ value: null, patches: [] }) },
      }),
    })
    ctx.provide('sessions' as never, { get: (id: string) => ({ id }) } as never)
    ctx.provide('sandboxPolicy' as never, {
      resolve: ({ session }: { session: { id: string } }) => ({ mode: session.id === 'ask' ? 'workspace-write' : 'danger-full-access' }),
    } as never)
    ctx.provide('autonomy' as never, { promptedByOwner: (session: { id: string }) => session.id !== 'members' } as never)

    for (const sessionId of ['ask', 'members']) {
      expect(await domain.act('setting.change', {}, agent('full'), { sessionId })).toMatchObject({ status: 'pending' })
    }
    expect(await domain.act('setting.change', {}, agent('full'))).toMatchObject({ status: 'pending' })
    expect(await domain.act('setting.change', {}, agent('capped'), { sessionId: 'own' })).toMatchObject({ status: 'pending' })
    expect(stored).toEqual([])
    const waiting = inbox.items.length

    ok(await domain.act('setting.change', {}, agent('ask'), { sessionId: 'own' }))
    expect(stored).toEqual(['changed'])
    expect(inbox.items).toHaveLength(waiting)
    expect(domain.activity({ result: 'applied' }, human(owner)).items[0]).toMatchObject({
      allowedBy: owner, text: { key: 'setting.changed', params: { allowedReason: 'manager-full-session' } },
    })

    // A signed-in account is the person who prompted the turn; signed out, nobody is; two owners leave it open.
    const scope = vi.spyOn(ctx.spaceRegistry, 'getAccountScope')
    scope.mockReturnValue({ mode: 'account', principalId: owner } as never)
    ok(await domain.act('setting.change', {}, agent('ask'), { sessionId: 'own' }))
    scope.mockReturnValue({ mode: 'signed-out' } as never)
    expect(await domain.act('setting.change', {}, agent('ask'), { sessionId: 'own' })).toMatchObject({ status: 'pending' })
    scope.mockReturnValue({ mode: 'unrestricted' } as never)
    const members = ctx.spaceRegistry.listMembers(human(owner).spaceId)
    vi.spyOn(ctx.spaceRegistry, 'listMembers').mockReturnValue(
      [...members, { ...members.find(member => member.principalId === owner)!, principalId: 'second-owner' }])
    expect(await domain.act('setting.change', {}, agent('ask'), { sessionId: 'own' })).toMatchObject({ status: 'pending' })
    expect(stored).toEqual(['changed', 'changed'])
  })
})

describe('approval questions about calls that may not run', () => {
  it('asks nothing for an agent that is not a Resident of the Space', async () => {
    const { domain, agent } = await fixture()
    domain.registerAction('note.wipe', {
      authority: 'sensitive', input: z.object({}), summary: 'Wipe a note.',
      plan: () => ({
        target: { kind: 'note', id: EntityId('a') }, text: { key: 'note.wiped' },
        apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    })
    expect(await domain.inspectApproval?.('note.wipe', {}, agent('stranger'))).toBeUndefined()
  })
})
