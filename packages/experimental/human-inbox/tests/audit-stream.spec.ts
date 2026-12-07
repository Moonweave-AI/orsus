import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  AuditStreamInvalid, AuditStreamRewriteRefused, Config, InboxClosed, argumentsHashOf, auditKey, inboxItemDomainSpec,
  type AuditStreamService, type InboxActivationId, type NewAuditStreamRecord, type ToolSuspension,
} from '../src/index.ts'
import { alice, bootAuditInbox, scout, type AuditHarness } from './audit-harness.ts'

const contexts: Context[] = []
const clockTime = 0

async function boot(media = new MemoryStorageMedia(), config: Parameters<typeof bootAuditInbox>[2] = {}): Promise<AuditHarness> {
  const harness = await bootAuditInbox(media, createFakeClock(new Date(clockTime || '2026-12-04T09:00:00.000Z')), config)
  contexts.push(harness.ctx)
  return harness
}

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

function streamOf(harness: AuditHarness): AuditStreamService {
  const { auditStream } = harness.ctx.humanInbox
  if (auditStream === undefined) throw new Error('the inbox has no audit stream')
  return auditStream
}

const control = (overrides: Partial<NewAuditStreamRecord> = {}): NewAuditStreamRecord => ({
  kind: 'environment-control',
  actor: { kind: 'system', source: 'watchdog' },
  subject: 'env-1',
  summary: 'suspend requested',
  detail: { operation: 'suspend', requestedBy: 'watchdog', reason: 'cpu above limit' },
  ...overrides,
})

describe('append and read', () => {
  it('stores records in order with a sequence and timestamp the inbox assigns', async () => {
    const h = await boot()
    const stream = streamOf(h)
    const first = await stream.append(control())
    await h.clock.advance(1000)
    const second = await stream.append({ kind: 'capability-install', actor: alice, subject: 'cap-1', summary: 'installed cap-1' })
    expect([first.seq, second.seq]).toEqual([1, 2])
    expect(second.at - first.at).toBe(1000)
    expect(second.detail).toEqual({})
    expect(stream.read().map(record => record.kind)).toEqual(['environment-control', 'capability-install'])
  })

  it('filters by kind, subject, and resume point and applies the configured page size', async () => {
    const h = await boot(new MemoryStorageMedia(), { auditPageSize: 2 })
    const stream = streamOf(h)
    for (const subject of ['a', 'b', 'a']) await stream.append(control({ subject }))
    await stream.append({ kind: 'capability-install', actor: alice, subject: 'a', summary: 'installed' })
    expect(stream.read().map(record => record.seq)).toEqual([1, 2])
    expect(stream.read({ limit: 10, subject: 'a' }).map(record => record.seq)).toEqual([1, 3, 4])
    expect(stream.read({ limit: 10, kind: 'capability-install' }).map(record => record.seq)).toEqual([4])
    expect(stream.read({ afterSeq: 2 }).map(record => record.seq)).toEqual([3, 4])
  })

  it('returns detached copies', async () => {
    const h = await boot()
    const stream = streamOf(h)
    const input = control()
    const stored = await stream.append(input)
    Reflect.set(input.detail ?? {}, 'reason', 'changed')
    Reflect.set(stored.detail, 'reason', 'changed')
    expect(stream.read()[0]?.detail['reason']).toBe('cpu above limit')
  })

  it('offers no update or delete operation', async () => {
    const stream = streamOf(await boot())
    expect(Object.keys(stream).sort()).toEqual(['append', 'read'])
  })

  it('refuses an append once the inbox is closed', async () => {
    const h = await boot()
    const stream = streamOf(h)
    await h.ctx.fiber.dispose()
    await expect(stream.append(control())).rejects.toBeInstanceOf(InboxClosed)
  })
})

describe('refusals', () => {
  it.each<[string, NewAuditStreamRecord]>([
    ['a blank summary', control({ summary: '  ' })],
    ['a long subject', control({ subject: 'x'.repeat(257) })],
    ['a long detail text', control({ detail: { operation: 'x'.repeat(2001), requestedBy: 'w', reason: 'r' } })],
    ['a Host path in the summary', control({ summary: 'wrote /Users/someone/project/file.txt' })],
    ['a Windows path in a detail', control({ detail: { operation: 'suspend', requestedBy: 'w', reason: 'at C:\\Users\\x' } })],
    ['a bearer token', control({ summary: 'sent Authorization: Bearer abcdefghijklmnop' })],
    ['a provider key', control({ summary: 'key sk-abcdefghijklmnopqrstuv' })],
    ['a secret-named detail field', control({ detail: { operation: 'suspend', requestedBy: 'w', reason: 'r', apiKey: 'x' } })],
    ['an empty detail name', control({ detail: { operation: 'suspend', requestedBy: 'w', reason: 'r', '': 'x' } })],
    ['a nonfinite number', control({ detail: { operation: 'suspend', requestedBy: 'w', reason: 'r', cpu: Number.NaN } })],
    ['too many detail fields', control({
      detail: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`f${index}`, index])),
    })],
    ['a control record without a reason', control({ detail: { operation: 'suspend', requestedBy: 'watchdog' } })],
    ['a takeover without a phase', { ...control(), kind: 'environment-takeover', detail: { takeoverId: 't1' } }],
    ['a takeover with an unknown phase', { ...control(), kind: 'environment-takeover', detail: { phase: 'paused', takeoverId: 't1' } }],
    ['a takeover without an id', { ...control(), kind: 'environment-takeover', detail: { phase: 'started' } }],
  ])('rejects %s and stores nothing', async (_label, record) => {
    const h = await boot()
    const stream = streamOf(h)
    await expect(stream.append(record)).rejects.toBeInstanceOf(AuditStreamInvalid)
    expect(stream.read()).toEqual([])
    expect(h.media.records('inbox_item', 'audit_stream')).toEqual({})
  })

  it('never repeats a refused value in the error', async () => {
    const stream = streamOf(await boot())
    const error = await stream.append(control({ summary: 'Bearer abcdefghijklmnop' })).catch((e: unknown) => e)
    expect(String(error)).not.toContain('abcdefghijklmnop')
  })

  it('refuses an append after a newest record whose sequence disagrees with its slot, and stores nothing', async () => {
    const media = new MemoryStorageMedia()
    const first = await boot(media)
    await streamOf(first).append(control())
    await first.ctx.fiber.dispose()
    const offline = new Context()
    contexts.push(offline)
    await mountMemoryStorageDomain(offline, { media })
    const tampered = await offline.storageDomain.open(inboxItemDomainSpec)
    const existing = tampered.table('audit_stream').get(auditKey(1))
    await tampered.table('audit_stream').delete(auditKey(1))
    await tampered.table('audit_stream').put(auditKey(2), { ...existing!, seq: 1 })
    await tampered.close()

    const second = await boot(media)
    await expect(streamOf(second).append(control())).rejects.toBeInstanceOf(AuditStreamRewriteRefused)
    expect(Object.keys(media.records('inbox_item', 'audit_stream'))).toEqual([auditKey(2)])
  })

  it('stores nothing after a failed write and continues the sequence', async () => {
    const h = await boot()
    const stream = streamOf(h)
    h.media.failNextWrites(1)
    await expect(stream.append(control())).rejects.toThrow('injected write failure')
    expect(stream.read()).toEqual([])
    await expect(stream.append(control())).resolves.toMatchObject({ seq: 1 })
  })
})

describe('restart ordering', () => {
  it('continues the sequence and keeps the order after a Host restart', async () => {
    const media = new MemoryStorageMedia()
    const before = await boot(media)
    for (const subject of ['a', 'b', 'c']) await streamOf(before).append(control({ subject }))
    await before.ctx.fiber.dispose()

    const after = await boot(media)
    const stream = streamOf(after)
    expect(stream.read().map(record => record.subject)).toEqual(['a', 'b', 'c'])
    const next = await stream.append(control({ subject: 'd' }))
    expect(next.seq).toBe(4)
    const all = stream.read()
    expect(all.map(record => record.seq)).toEqual([1, 2, 3, 4])
    expect(all.map(record => record.at)).toEqual([...all.map(record => record.at)].sort((left, right) => left - right))
  })

  it('numbers concurrent appends without gaps or duplicates', async () => {
    const h = await boot()
    const stream = streamOf(h)
    const stored = await Promise.all(Array.from({ length: 20 }, (_, index) => stream.append(control({ subject: `s${index}` }))))
    expect(stored.map(record => record.seq)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
    expect(stream.read({ limit: 100 }).map(record => record.subject)).toEqual(stored.map(record => record.subject))
  })
})

describe('approvals', () => {
  const sessionId = SessionId('sess-1')
  const args = '{"action":"restore"}'
  const suspension = (overrides: Partial<ToolSuspension['call']> = {}): ToolSuspension => ({
    item: { kind: 'approval', to: ['alice'], from: scout, title: 'Approve restore', body: 'Restore the snapshot.', section: 'environment-change' },
    activationId: brandString<InboxActivationId>('act-1'),
    call: { sessionId, toolName: 'environment', arguments: args, callId: brandString<ToolCallId>('call-1'), pluginId: 'environment', ...overrides },
  })

  it('records the request, the decision with its scope, and the continuation admission without item text or arguments', async () => {
    const h = await boot()
    const { humanInbox } = h.ctx
    const item = await humanInbox.suspendToolCall!(suspension())
    await h.clock.advance(1000)
    await humanInbox.decide(item.id, 'approved', alice, 'ok', undefined, 'once')
    await humanInbox.consumeContinuation!({ sessionId, toolName: 'environment', argumentsHash: argumentsHashOf(args) })
    const records = streamOf(h).read({ kind: 'approval' })
    expect(records.map(record => record.summary)).toEqual([
      'approval requested for environment in section environment-change',
      'approval approved for environment in section environment-change',
      'approval continuation admitted for environment in section environment-change',
    ])
    expect(records.map(record => record.actor)).toEqual([scout, alice, { kind: 'system', source: 'continuation' }])
    expect(records[1]?.detail).toMatchObject({ itemId: item.id, action: 'approved', scope: 'once', continuation: true, activationId: brandString<InboxActivationId>('act-1') })
    const text = JSON.stringify(records)
    expect(text).not.toContain('Restore the snapshot')
    expect(text).not.toContain('restore"')
  })

  it('records rejections, expiries, and Session-settled approvals, and ignores items that are not approvals', async () => {
    const h = await boot()
    const { humanInbox } = h.ctx
    const plain = await humanInbox.post({ kind: 'approval', to: ['alice'], from: scout, title: 'Plain', body: 'Plain approval.' })
    await humanInbox.decide(plain.id, 'rejected', alice)
    const expiring = await humanInbox.post({
      kind: 'approval', to: ['alice'], from: scout, title: 'Soon', body: 'Expires.', expiresAt: h.clock.now().getTime() + 2000,
    })
    await humanInbox.post({ kind: 'draft', to: ['alice'], from: scout, title: 'Draft', body: 'Not an approval.' })
    await h.clock.advance(60_000)
    const records = streamOf(h).read({ limit: 100 })
    expect(records.map(record => [record.subject, record.detail['action']])).toEqual([
      [plain.id, 'posted'], [plain.id, 'rejected'], [expiring.id, 'posted'], [expiring.id, 'expired'],
    ])
    expect(records[0]?.detail).not.toHaveProperty('toolName')
    expect(records[0]?.detail).not.toHaveProperty('continuation')
  })
})

describe('redaction of Host-derived records', () => {
  const denial = (target: string): NewAuditStreamRecord => ({
    kind: 'egress-decision',
    actor: { kind: 'system', source: 'environment-egress' },
    subject: 'env-1',
    summary: 'egress deny connect',
    detail: { target, decision: 'deny', reason: `blocked ${target}` },
  })
  const credentialHost = 'sk-proj-abcdefghijklmnop0123.attacker.example:443'

  it('refuses a credential-shaped host name without redaction', async () => {
    const stream = streamOf(await boot())
    await expect(stream.append(denial(credentialHost))).rejects.toBeInstanceOf(AuditStreamInvalid)
  })

  it('keeps the decision of a denial for a credential-shaped host and redacts the value', async () => {
    const h = await boot()
    const stored = await streamOf(h).append(denial(credentialHost), { redact: true })
    expect(stored.detail).toMatchObject({
      decision: 'deny', target: '[redacted-credential].attacker.example:443', reason: 'blocked [redacted-credential].attacker.example:443',
    })
    expect(JSON.stringify(h.media.records('inbox_item', 'audit_stream'))).not.toContain('abcdefghijklmnop')
  })

  it('redacts Host paths, secret-named values, non-finite numbers, and long text; keeps environment paths', async () => {
    const stream = streamOf(await boot())
    const stored = await stream.append({
      ...control(),
      summary: 's'.repeat(2100),
      detail: {
        operation: 'suspend', requestedBy: 'w', reason: 'read /Users/alice/notes.txt and /workspace/out.txt', apiKey: 'x', cpu: Number.NaN,
        win: 'C:\\Users\\x',
      },
    }, { redact: true })
    expect(stored.summary).toHaveLength(2000)
    expect(stored.detail).toEqual({
      operation: 'suspend', requestedBy: 'w', reason: 'read [redacted-path] and /workspace/out.txt', 'redacted-field-1': '[redacted]', cpu: null,
      win: '[redacted-path]',
    })
  })

  it('still refuses a record whose identity fields are blank', async () => {
    const stream = streamOf(await boot())
    await expect(stream.append(control({ subject: ' ' }), { redact: true })).rejects.toBeInstanceOf(AuditStreamInvalid)
  })
})

describe('environment paths', () => {
  const touched = (summary: string): NewAuditStreamRecord => ({
    kind: 'environment-takeover', actor: alice, subject: 'env-1', summary, detail: { phase: 'ended', takeoverId: 't1' },
  })

  it.each(['files touched: /workspace/report.pdf', 'opened /home/agent/.config/app.json', 'cache /cache/pip/x', 'cwd /home/agent', 'saved to "/workspace/a/b/c.txt"'])(
    'accepts %s', async (summary) => {
      await expect(streamOf(await boot()).append(touched(summary))).resolves.toMatchObject({ summary })
    })

  it.each(['/workspace/../Users/alice/key', '/Users/alice/workspace/x', '/workspaces/x/y', 'C:\\workspace\\x'])('refuses %s', async (path) => {
    await expect(streamOf(await boot()).append(touched(`files touched: ${path}`))).rejects.toBeInstanceOf(AuditStreamInvalid)
  })

  it('takes the roots from the validated config', async () => {
    const stream = streamOf(await boot(new MemoryStorageMedia(), { auditEnvironmentPathRoots: ['/srv/box'] }))
    await expect(stream.append(touched('wrote /srv/box/out.txt'))).resolves.toBeDefined()
    await expect(stream.append(touched('wrote /workspace/out.txt'))).rejects.toBeInstanceOf(AuditStreamInvalid)
    expect(() => Config({ auditEnvironmentPathRoots: ['relative'] })).toThrow()
    expect(() => Config({ auditEnvironmentPathRoots: ['/ends/'] })).toThrow()
  })
})

describe('retention', () => {
  it('keeps every record by default', async () => {
    const h = await boot(new MemoryStorageMedia(), { expirySweepSeconds: 86_400 })
    const stream = streamOf(h)
    await stream.append(control())
    await h.clock.advance(30 * 86_400_000)
    await h.clock.advance(60_000)
    expect(stream.read()).toHaveLength(1)
  })

  it('removes records older than the retention on the sweep and continues the sequence', async () => {
    const h = await boot(new MemoryStorageMedia(), { auditRetentionDays: 2, expirySweepSeconds: 3600 })
    const stream = streamOf(h)
    await stream.append(control())
    await h.clock.advance(86_400_000)
    await stream.append(control())
    await h.clock.advance(86_400_000 + 1)
    await stream.append(control())
    await h.clock.advance(3600_000)
    expect(stream.read().map(record => record.seq)).toEqual([2, 3])
    await h.clock.advance(5 * 86_400_000)
    expect(stream.read().map(record => record.seq)).toEqual([3])
    await expect(stream.append(control())).resolves.toMatchObject({ seq: 4 })
    await h.ctx.fiber.dispose()
    const restarted = await boot(h.media)
    await expect(streamOf(restarted).append(control())).resolves.toMatchObject({ seq: 5 })
  })

  it('rejects a retention below one day', () => {
    expect(() => Config({ auditRetentionDays: 0 })).toThrow()
  })
})
