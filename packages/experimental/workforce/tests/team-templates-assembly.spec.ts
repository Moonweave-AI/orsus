/** Portable hire drafts retain the reviewed identity and omit default routines during assembly retries. */
import { afterEach, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { assemblySetup } from './assembly-harness.ts'
import { assistant, owner, standingDraft } from './harness.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

it('deduplicates a portable entry, keeps its identity across revisions and provisions it with no automatic duties', async () => {
  const h = await assemblySetup()
  contexts.push(h.ctx)
  expect(h.registry.forRole('Analyst')?.defaultDuties.length).toBeGreaterThan(0)
  const portableImport = { entryKey: `${'a'.repeat(64)}:0`, residentName: 'Ledger' }
  const draft = standingDraft({ portableImport, tools: [] })
  await expect(h.workforce.draftRequisition(assistant, draft)).rejects.toMatchObject({ code: 'not-authorized' })
  const [first, second] = await Promise.all([h.workforce.draftRequisition(owner, draft), h.workforce.draftRequisition(owner, draft)])
  expect(second.id).toBe(first.id)
  expect(h.workforce.requisitions()).toHaveLength(1)
  const revision = await h.workforce.reviseRequisition(first.id, owner, standingDraft({
    portableImport: { ...portableImport, residentName: 'Replacement name' }, tools: [],
  }), first.revision)
  expect(revision.portableImport).toEqual(portableImport)
  expect(h.inbox.get(InboxItemId(revision.request.inboxItemId))?.body).toContain('Default duties: paused')
  const approved = await h.workforce.decide(first.id, 'approved', owner, undefined, revision.revision)
  expect(approved.portableImport).toEqual(portableImport)
  h.failOnce.add('account')
  await expect(h.workforce.assemble(first.id)).rejects.toMatchObject({ code: 'assembly-step-failed' })
  await expect(h.workforce.assemble(first.id)).resolves.toMatchObject({ requisitionId: first.id })
  expect(h.provisions).toHaveLength(1)
  expect(h.provisions[0]?.request).toMatchObject({ name: 'Ledger', state: 'probation', charter: { duties: [] } })
  await expect(h.workforce.draftRequisition(owner, draft)).resolves.toMatchObject({ id: first.id, revision: revision.revision })
})

it('leaves a normal requisition unmarked even if a revision tries to add portable-import metadata', async () => {
  const h = await assemblySetup()
  contexts.push(h.ctx)
  const first = await h.workforce.draftRequisition(owner, standingDraft())
  const revised = await h.workforce.reviseRequisition(first.id, owner, standingDraft({
    portableImport: { entryKey: `${'b'.repeat(64)}:0`, residentName: 'Not a roster member' },
  }), first.revision)
  expect(revised.portableImport).toBeUndefined()
})
