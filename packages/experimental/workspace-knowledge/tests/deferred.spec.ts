/** Goal comments, attachments, comment re-anchoring, and doc references to files. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { resolveAnchors } from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  const doc = ok<{ id: string }>(await host.domain.act('createDoc', { title: 'Plan' }, host.human(host.owner))).value.id
  return { ...host, doc }
}

describe('goal comments', () => {
  it('creates, edits, resolves, reopens, and deletes a comment on a goal', async () => {
    const { domain, owner, human } = await fixture()
    const made = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'goal', id: 'goal-1' }, text: 'Ship it' }, human(owner)))
    const id = EntityId(made.value.id)
    expect(domain.get('comment', id, human(owner))).toMatchObject({ on: { kind: 'goal', id: 'goal-1' }, by: owner, text: 'Ship it' })
    ok(await domain.act('editComment', { id, text: 'Ship soon' }, human(owner)))
    ok(await domain.act('resolveComment', { id }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toMatchObject({ text: 'Ship soon', edited: true, resolved: true, resolvedBy: owner })
    ok(await domain.act('resolveComment', { id, resolved: false }, human(owner)))
    expect(domain.get('comment', id, human(owner))).not.toHaveProperty('resolved')
    const reply = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'goal', id: 'goal-1' }, text: 'Reply', parent: id }, human(owner)))
    expect(domain.query('comment', {}, human(owner)).items.map(item => item.id)).toContain(reply.value.id)
    ok(await domain.act('deleteComment', { id }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toBeUndefined()
    expect(await domain.act('editComment', { id, text: ' ' }, human(owner))).toMatchObject({ status: 'invalid' })
  })

  it('hides a goal comment from another Space', async () => {
    const { domain, owner, bareOwner, human, bare } = await fixture()
    const made = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'goal', id: 'goal-1' }, text: 'Ship it' }, human(owner)))
    expect(domain.get('comment', EntityId(made.value.id), human(bareOwner, bare.id))).toBeUndefined()
  })
})

describe('attachments', () => {
  it('adds and deletes an attachment with undo, and refuses an empty name', async () => {
    const { domain, owner, human, doc } = await fixture()
    const made = ok<{ id: string }>(await domain.act('addAttachment', { on: { kind: 'doc', id: doc }, name: 'spec.pdf', size: 12 }, human(owner)))
    const id = EntityId(made.value.id)
    expect(domain.get('attachment', id, human(owner))).toMatchObject({ on: { kind: 'doc', id: doc }, name: 'spec.pdf', size: 12, by: owner })
    expect(domain.query('attachment', {}, human(owner)).items).toHaveLength(1)
    const removed = ok(await domain.act('deleteAttachment', { id }, human(owner)))
    expect(domain.get('attachment', id, human(owner))).toBeUndefined()
    ok(await domain.undo(removed.undo!.id, human(owner)))
    expect(domain.get('attachment', id, human(owner))).toMatchObject({ name: 'spec.pdf' })
    const second = ok<{ id: string }>(await domain.act('addAttachment', { on: { kind: 'goal', id: 'g' }, name: 'b' }, human(owner)))
    ok(await domain.undo(second.undo!.id, human(owner)))
    expect(domain.get('attachment', EntityId(second.value.id), human(owner))).toBeUndefined()
    expect(await domain.act('addAttachment', { id, on: { kind: 'goal', id: 'g' }, name: 'dup' }, human(owner))).toMatchObject({ reason: { key: 'attachment.exists' } })
    expect(await domain.act('addAttachment', { on: { kind: 'goal', id: 'g' }, name: ' ' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'attachment.empty' } })
    expect(await domain.act('deleteAttachment', { id: 'nope' }, human(owner))).toMatchObject({ status: 'invalid' })
  })

  it('attaches to a goal and lists the page with a cursor', async () => {
    const { domain, owner, human } = await fixture()
    ok(await domain.act('addAttachment', { on: { kind: 'goal', id: 'g' }, name: 'a' }, human(owner)))
    ok(await domain.act('addAttachment', { on: { kind: 'goal', id: 'g' }, name: 'b' }, human(owner)))
    const first = domain.query('attachment', { limit: 1 }, human(owner))
    expect(first.nextCursor).not.toBeNull()
    expect(domain.query('attachment', { cursor: first.nextCursor! }, human(owner)).items).toHaveLength(1)
  })
})

describe('reanchorComments', () => {
  it('moves, detaches, and re-attaches an anchor without an activity row', async () => {
    const { domain, owner, human, doc, registry } = await fixture()
    await registry.editBlocks(doc, registry.getPage(doc)!.headRevisionId, [{ id: 'b1', type: 'quote', text: 'Some text here' }], owner)
    const id = EntityId(ok<{ id: string }>(await domain.act('createComment', {
      on: { kind: 'doc', id: doc }, text: 'Check', anchor: { block: 'b1', from: 5, to: 9, quote: 'text' },
    }, human(owner))).value.id)
    expect(await domain.act('reanchorComments', { doc, blocks: [{ id: 'b1', text: 'Some text here' }] }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'comment.no-change' } })
    ok(await domain.act('reanchorComments', { doc, blocks: [{ id: 'b1', text: 'New Some text here' }] }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toMatchObject({ anchor: { block: 'b1', from: 9, to: 13, quote: 'text' } })
    ok(await domain.act('reanchorComments', { doc, blocks: [{ id: 'b1', text: 'gone' }] }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toMatchObject({ detached: true })
    ok(await domain.act('reanchorComments', { doc, blocks: [{ id: 'b1', text: 'text again' }] }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toMatchObject({ anchor: { from: 0, to: 4 } })
    expect(domain.get('comment', id, human(owner))).not.toHaveProperty('detached')
    expect(domain.activity({ op: 'reanchorComments' }, human(owner)).items).toEqual([])
    ok(await domain.act('reanchorComments', { doc, blocks: [] }, human(owner)))
    expect(domain.get('comment', id, human(owner))).toMatchObject({ detached: true })
  })

  it('finds a quote again in the blocks around its own after a block was added above', () => {
    const anchor = { block: 'b1', from: 4, to: 7, quote: '90%' }
    const row = { id: 'c', anchor, detached: false }
    expect(resolveAnchors([row], [{ id: 'b0', text: 'Goal' }, { id: 'b1', text: 'New' }, { id: 'b2', text: 'The 90%' }]))
      .toEqual([{ id: 'c', anchor: { ...anchor, block: 'b2' }, detached: false }])
    expect(resolveAnchors([{ ...row, anchor: { ...anchor, block: 'gone' } }], [{ id: 'b0', text: '90%' }]))
      .toEqual([{ id: 'c', anchor: { block: 'b0', from: 0, to: 3, quote: '90%' }, detached: false }])
  })

  it('keeps the nearest occurrence, leaves an empty selection in place and detaches a range without its quote', () => {
    const anchor = { block: 'b', from: 10, to: 11, quote: 'a' }
    expect(resolveAnchors([{ id: 'c', anchor, detached: false }], [{ id: 'b', text: 'a....a.......a' }]))
      .toEqual([{ id: 'c', anchor: { ...anchor, from: 13, to: 14 }, detached: false }])
    expect(resolveAnchors([{ id: 'c', anchor: { ...anchor, quote: '' }, detached: false }], [{ id: 'b', text: 'abc' }])).toEqual([])
    const unquoted = { block: 'b', from: 0, to: 2, quote: '' }
    expect(resolveAnchors([{ id: 'c', anchor: unquoted, detached: false }], [{ id: 'b', text: 'abc' }]))
      .toEqual([{ id: 'c', anchor: unquoted, detached: true }])
  })
})

describe('doc references to files', () => {
  it('lists referenced live files as mentions and blocks a delete until forced', async () => {
    const host = await fixture()
    const { domain, owner, human, doc, registry, directory } = host
    await writeFile(join(directory, 'a.txt'), 'x')
    ok(await domain.act('syncFiles', {}, human(owner)))
    const file = domain.query('file', {}, human(owner)).items.find(item => item.name === 'a.txt')!
    await registry.appendRevision(doc, registry.getPage(doc)!.headRevisionId, { text: `See [a](dsh-file:${String(file.id)}) and dsh-file:${String(file.id)} and dsh-file:missing` }, { authorPrincipalId: owner })
    expect(domain.get('doc', EntityId(doc), human(owner))).toMatchObject({ mentions: { files: [file.id] } })
    expect(domain.query('doc', {}, human(owner)).items[0]).toMatchObject({ mentions: { files: [file.id] } })
    const blocked = await domain.act('deleteFile', { id: file.id }, host.agent('ask'))
    expect(blocked).toMatchObject({ status: 'in-use', bindings: [{ kind: 'doc', id: doc, why: 'reference' }] })
    ok(await domain.act('deleteFile', { id: file.id }, human(owner), { force: true }))
    expect(domain.get('doc', EntityId(doc), human(owner))).toMatchObject({ mentions: { files: [] } })
  })
})
