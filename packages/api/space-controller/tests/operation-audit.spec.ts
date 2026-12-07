/** Audit rows of Agent operations: kind, outcome, permitting member, tool-call origin, and stored undo. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { OperationAuditEntry } from '@moonweaveai/cantilune-cantilune-tools'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { createOperationAudit } from '../src/operation-audit.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Audit')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const page = (await registry.createPage({ spaceId: space.id, title: 'Notes', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner })).page
  const audit = createOperationAudit(ctx, registry, () => ({ actorId: 'builder', authorizedBy: owner }))
  const entry = (patch: Partial<OperationAuditEntry>): OperationAuditEntry => ({ tool: 'canti_content_edit', operation: 'canti_content_edit.patch',
    kind: 'routine', actionClass: 'write-domain', outcome: 'applied', args: { nodeId: page.id },
    origin: { kind: 'session-tool-call', sessionId: 'session-1', toolCallId: 'call-1' }, ...patch })
  const rows = () => registry.teamActivity({ spaceId: space.id, actorId: owner, limit: 20, cursor: null }).items
  return { ctx, registry, space, owner, page, audit, entry, rows }
}

it('writes one row with kind, result, source, origin, and no allowedBy for a routine operation', async () => {
  const { audit, entry, rows, page } = await fixture()
  await audit.record(entry({}))
  const written = rows().filter(row => row.action === 'canti_content_edit.patch')
  expect(written).toHaveLength(1)
  expect(written[0]).toMatchObject({ actorId: 'builder', kind: 'routine', result: 'applied', source: 'agent', undoable: false,
    toolCall: { sessionId: 'session-1', toolCallId: 'call-1' } })
  expect(written[0]?.target?.pageId).toBe(page.id)
  expect(rows().find(row => row.action === 'canti_content_edit.patch')).not.toHaveProperty('allowedBy')
})

it('records the permitting member of a sensitive operation and the failure reason of a refused one', async () => {
  const { audit, entry, rows, owner } = await fixture()
  await audit.record(entry({ operation: 'canti_agent_dispatch', tool: 'canti_agent_dispatch', kind: 'sensitive' }))
  await audit.record(entry({ operation: 'canti_agent_dispatch', tool: 'canti_agent_dispatch', kind: 'sensitive', outcome: 'failed',
    error: new Error('no capacity') }))
  await audit.record(entry({ outcome: 'failed', error: new SpaceStateError('page/forbidden', 'no write access') }))
  await audit.record(entry({ operation: 'canti_task_apply.update', outcome: 'failed', error: 'plain failure' }))
  const dispatch = rows().filter(row => row.action === 'canti_agent_dispatch')
  expect(dispatch.map(row => [row.result, row.allowedBy, row.detail])).toEqual(expect.arrayContaining([
    ['applied', owner, 'canti_agent_dispatch'], ['refused', undefined, 'canti_agent_dispatch: no capacity']]))
  expect(rows().find(row => row.action === 'canti_content_edit.patch')).toMatchObject({ result: 'denied',
    detail: 'canti_content_edit: no write access' })
  expect(rows().find(row => row.action === 'canti_task_apply.update')).toMatchObject({ result: 'refused', detail: 'canti_content_edit: failed' })
})

it('stores page inverses for create, trash, and restore, and none for other operations', async () => {
  const { audit, entry, rows, registry, page } = await fixture()
  await audit.record(entry({ operation: 'canti_content_edit.create', args: { spaceId: page.spaceId },
    value: { nodeId: page.id, expectedRevision: 'ignored' } }))
  await audit.record(entry({ operation: 'canti_content_organize.trash', args: { targetId: page.id } }))
  await audit.record(entry({ operation: 'canti_content_organize.restore', args: { targetId: page.id } }))
  await audit.record(entry({ operation: 'canti_content_edit.patch' }))
  await audit.record(entry({ operation: 'canti_content_edit.create', outcome: 'failed', error: new Error('x') }))
  const undoable = rows().filter(row => row.undoable).map(row => row.action).sort()
  expect(undoable).toEqual(['canti_content_edit.create', 'canti_content_organize.restore', 'canti_content_organize.trash'])
  const trash = rows().find(row => row.action === 'canti_content_organize.trash')!
  await registry.undoActivity({ spaceId: page.spaceId, actorId: 'owner', activityId: trash.id, requestId: 'undo-trash', source: 'agent' })
  expect(registry.getPage(page.id)?.lifecycle).toBe('active')
})

it('resolves the Space from the arguments, the result, or the target page, and refuses when none names one', async () => {
  const { audit, entry, rows, space, page } = await fixture()
  await audit.record(entry({ operation: 'by-space', args: { spaceId: space.id } }))
  await audit.record(entry({ operation: 'by-result', args: {}, value: { spaceId: space.id, nodeId: 'missing-page' } }))
  await audit.record(entry({ operation: 'by-page-result', args: {}, value: { pageId: page.id } }))
  expect(rows().filter(row => ['by-space', 'by-result', 'by-page-result'].includes(row.action)).map(row => [row.action, row.target?.pageId ?? null]).sort())
    .toEqual([['by-page-result', page.id], ['by-result', null], ['by-space', null]])
  await expect(audit.record(entry({ operation: 'nowhere', args: {}, value: null }))).rejects.toMatchObject({ code: 'page/not-found' })
})

it('logs a failed audit write without throwing', async () => {
  const { ctx, audit, entry } = await fixture()
  const log = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  audit.failed(new Error('ledger down'), entry({}))
  expect(log).toHaveBeenCalledWith(expect.stringContaining('canti_content_edit.patch'), expect.any(Error))
})

it('records a refused never operation as a denied row with no permitting member', async () => {
  const { audit, entry, rows } = await fixture()
  await audit.record(entry({ operation: 'canti_team_apply.grant_permissions', tool: 'canti_team_apply', kind: 'never', outcome: 'refused',
    error: new Error('canti_team_apply.grant_permissions is never allowed to an agent.') }))
  const row = rows().find(item => item.action === 'canti_team_apply.grant_permissions')
  expect(row).toMatchObject({ kind: 'never', result: 'denied', source: 'agent' })
  expect(row).not.toHaveProperty('allowedBy')
})

it.each(['forbidden', 'space/not-member'] as const)('records a %s failure as a denied row', async (code) => {
  const { audit, entry, rows } = await fixture()
  await audit.record(entry({ operation: 'canti_content_edit.replace', outcome: 'failed', error: new SpaceStateError(code, 'not allowed') }))
  expect(rows().find(row => row.action === 'canti_content_edit.replace')).toMatchObject({ result: 'denied' })
})
