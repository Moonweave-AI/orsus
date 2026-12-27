/** Comment kind: ledger comments as lab comments, anchors, thread edits, resolution, deletion, and undo. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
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

describe('comments', () => {
  it('keeps one goal comment when a row stored under its bare id is edited', async () => {
    const { domain, owner, human, space, knowledge } = await fixture()
    await knowledge().transaction((tx) => {
      tx.table('goal_comment').put('gc-old', { id: 'gc-old', spaceId: space.id, goalId: 'g-1', by: owner, text: 'old', at: 1, rev: 1 })
    })
    ok(await domain.act('editComment', { id: 'gc-old', text: 'new' }, human(owner)))
    expect(domain.query('comment', {}, human(owner)).items.map(item => [item.id, item['text']])).toEqual([['gc-old', 'new']])
    expect(knowledge().table('goal_comment').get('gc-old')).toBeUndefined()
  })

  it('creates a comment with an anchor, lists it per page kind, and undoes the create', async () => {
    const { domain, owner, human, doc, registry } = await fixture()
    await registry.editBlocks(doc, registry.getPage(doc)!.headRevisionId, [{ id: 'b1', type: 'quote', text: 'Some text here' }], owner)
    const made = ok<{ id: string }>(await domain.act('createComment', {
      on: { kind: 'doc', id: doc }, text: 'Check this', anchor: { block: 'b1', from: 5, to: 9, quote: 'text' },
    }, human(owner)))
    const entity = domain.get('comment', EntityId(made.value.id), human(owner))
    expect(entity).toMatchObject({ on: { kind: 'doc', id: doc }, by: owner, text: 'Check this', anchor: { block: 'b1', from: 5, to: 9, quote: 'text' }, replyState: 'none' })
    expect(entity).not.toHaveProperty('edited')
    expect(domain.query('comment', {}, human(owner)).items).toHaveLength(1)
    ok(await domain.undo(made.undo!.id, human(owner)))
    expect(domain.get('comment', EntityId(made.value.id), human(owner))).toBeUndefined()
  })

  it('anchors a comment in the typed text of a page, and takes a reply after the page changed', async () => {
    const { domain, owner, human, doc } = await fixture()
    ok(await domain.act('writeDoc', { id: doc, text: 'Some text here' }, human(owner)))
    const anchor = { block: 'b0', from: 5, to: 9, quote: 'text' }
    const root = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Check this', anchor }, human(owner))).value.id
    expect(domain.get('comment', EntityId(root), human(owner))).toMatchObject({ anchor })
    ok(await domain.act('writeDoc', { id: doc, text: 'Other words' }, human(owner)))
    const reply = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Reply', parent: root }, human(owner))).value.id
    expect(domain.get('comment', EntityId(reply), human(owner))).toMatchObject({ parent: root })
  })

  it('creates a plain comment, a reply, and a task comment', async () => {
    const { domain, owner, human, doc, registry, space } = await fixture()
    const root = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Root' }, human(owner))).value.id
    const reply = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Reply', parent: root }, human(owner))).value.id
    expect(domain.get('comment', EntityId(reply), human(owner))).toMatchObject({ parent: root })
    const task = await registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    const note = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'task', id: task.page.id }, text: 'On task' }, human(owner))).value.id
    expect(domain.get('comment', EntityId(note), human(owner))).toMatchObject({ on: { kind: 'task', id: task.page.id } })
    expect(domain.query('comment', { limit: 1 }, human(owner)).nextCursor).not.toBeNull()
    const second = domain.query('comment', { limit: 1 }, human(owner))
    expect(domain.query('comment', { cursor: second.nextCursor! }, human(owner)).items.length).toBeGreaterThan(0)
  })

  it('refuses an empty comment, a missing page, and a viewer without comment access', async () => {
    const { domain, owner, guest, human, doc } = await fixture()
    expect(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: '  ' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'comment.empty' } })
    expect(await domain.act('createComment', { on: { kind: 'doc', id: 'missing' }, text: 'x' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'knowledge.page/not-found' } })
    expect(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'x' }, human(guest))).toMatchObject({ status: 'invalid', reason: { key: 'knowledge.page/forbidden' } })
  })

  it('edits, resolves, reopens, and deletes a comment, with undo where the ledger can reverse it', async () => {
    const { domain, owner, human, doc } = await fixture()
    const id = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'One' }, human(owner))).value.id
    const edited = ok(await domain.act('editComment', { id, text: 'Two' }, human(owner)))
    expect(domain.get('comment', EntityId(id), human(owner))).toMatchObject({ text: 'Two', edited: true })
    ok(await domain.undo(edited.undo!.id, human(owner)))
    expect(domain.get('comment', EntityId(id), human(owner))).toMatchObject({ text: 'One' })
    expect(await domain.act('editComment', { id, text: ' ' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'comment.empty' } })
    const resolved = ok(await domain.act('resolveComment', { id }, human(owner)))
    expect(domain.get('comment', EntityId(id), human(owner))).toMatchObject({ resolved: true, resolvedBy: owner })
    ok(await domain.undo(resolved.undo!.id, human(owner)))
    expect(domain.get('comment', EntityId(id), human(owner))).not.toHaveProperty('resolved')
    ok(await domain.act('resolveComment', { id, resolved: true }, human(owner)))
    ok(await domain.act('resolveComment', { id, resolved: false }, human(owner)))
    const deleted = ok(await domain.act('deleteComment', { id }, human(owner)))
    expect(deleted.undo).toBeDefined()
    expect(deleted.patches[0]).toMatchObject({ op: 'drop' })
    expect(await domain.act('editComment', { id, text: 'x' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'comment.not-found' } })
    ok(await domain.undo(deleted.undo!.id, human(owner)))
    expect(domain.query('comment', {}, human(owner)).items.some(item => item['text'] === 'One')).toBe(true)
  })

  it('undoes deleteComment for anchored doc comments, replies, task comments, and goal comments', async () => {
    const { domain, owner, human, doc, registry, space } = await fixture()
    const actor = human(owner)
    await registry.editBlocks(doc, registry.getPage(doc)!.headRevisionId, [{ id: 'b1', type: 'quote', text: 'Some text here' }], owner)
    const anchored = ok<{ id: string }>(await domain.act('createComment', {
      on: { kind: 'doc', id: doc }, text: 'Anchored', anchor: { block: 'b1', from: 5, to: 9, quote: 'text' },
    }, actor)).value.id
    const reply = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Child', parent: anchored }, actor)).value.id
    const delReply = ok(await domain.act('deleteComment', { id: reply }, actor))
    ok(await domain.undo(delReply.undo!.id, actor))
    expect(domain.query('comment', {}, actor).items.some(item => item['text'] === 'Child' && item['parent'] === anchored)).toBe(true)

    const delAnchored = ok(await domain.act('deleteComment', { id: anchored }, actor))
    ok(await domain.undo(delAnchored.undo!.id, actor))
    expect(domain.query('comment', {}, actor).items.some(item => item['text'] === 'Anchored')).toBe(true)

    // Ledger task comment delete + undo
    const task = await registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    const taskComment = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'task', id: task.page.id }, text: 'On ledger task' }, actor)).value.id
    const delTask = ok(await domain.act('deleteComment', { id: taskComment }, actor))
    ok(await domain.undo(delTask.undo!.id, actor))
    expect(domain.query('comment', {}, actor).items.some(item => item['text'] === 'On ledger task')).toBe(true)

    // Goal comment + reply delete + undo (restores under original id) and rejects duplicate id
    const goalRoot = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'goal', id: 'g-1' }, text: 'Goal root' }, actor)).value.id
    const goalReply = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'goal', id: 'g-1' }, text: 'Goal reply', parent: goalRoot }, actor)).value.id
    expect(await domain.act('createComment', { id: goalRoot, on: { kind: 'goal', id: 'g-1' }, text: 'dup' }, actor)).toMatchObject({ status: 'invalid', reason: { key: 'comment.exists' } })
    // A goal comment is found first, so one under the id of a document or task comment would hide that comment.
    expect(await domain.act('createComment', { id: taskComment, on: { kind: 'goal', id: 'g-1' }, text: 'dup' }, actor))
      .toMatchObject({ status: 'invalid', reason: { key: 'comment.exists' } })
    const delGoalReply = ok(await domain.act('deleteComment', { id: goalReply }, actor))
    expect(domain.get('comment', EntityId(goalReply), actor)).toBeUndefined()
    ok(await domain.undo(delGoalReply.undo!.id, actor))
    expect(domain.get('comment', EntityId(goalReply), actor)).toMatchObject({ text: 'Goal reply', parent: goalRoot })
    const delGoalRoot = ok(await domain.act('deleteComment', { id: goalRoot }, actor))
    ok(await domain.undo(delGoalRoot.undo!.id, actor))
    expect(domain.get('comment', EntityId(goalRoot), actor)).toMatchObject({ text: 'Goal root' })
  })

  it('hides comments on pages the viewer may not read and refuses a stale edit as changed', async () => {
    const { domain, owner, member, human, doc, registry } = await fixture()
    const id = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'One' }, human(owner))).value.id
    await registry.updatePage(doc, { aclMode: 'restrict' })
    expect(domain.get('comment', EntityId(id), human(member))).toBeUndefined()
    expect(domain.query('comment', {}, human(member)).items).toEqual([])
    vi.spyOn(registry, 'editComment').mockRejectedValue(Object.assign(new (await import('@moonweaveai/orsus-space')).SpaceRevisionConflictError(doc, 'a', 'b')))
    expect(await domain.act('editComment', { id, text: 'x' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'knowledge.changed' } })
  })

  it('stores comments and attachments on workspace-work tasks that have no ledger page', async () => {
    const { domain, owner, human } = await fixture()
    const created = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'task', id: 'CAN-1' }, text: 'Looks good' }, human(owner)))
    expect(domain.get('comment', EntityId(created.value.id), human(owner))).toMatchObject({ on: { kind: 'task', id: 'CAN-1' }, text: 'Looks good' })
    ok(await domain.act('resolveComment', { id: created.value.id, resolved: true }, human(owner)))
    expect(domain.get('comment', EntityId(created.value.id), human(owner))).toMatchObject({ resolved: true })
    ok(await domain.act('deleteComment', { id: created.value.id }, human(owner)))
    expect(domain.get('comment', EntityId(created.value.id), human(owner))).toBeUndefined()

    const att = ok<{ id: string }>(await domain.act('addAttachment', {
      on: { kind: 'task', id: 'CAN-1' }, name: 'spec.md', content: '你好 world', mediaType: 'text/markdown',
    }, human(owner)))
    expect(domain.get('attachment', EntityId(att.value.id), human(owner))).toMatchObject({
      on: { kind: 'task', id: 'CAN-1' }, name: 'spec.md', size: Buffer.byteLength('你好 world', 'utf8'), content: '你好 world', mediaType: 'text/markdown',
    })
    const removedAtt = ok(await domain.act('deleteAttachment', { id: att.value.id }, human(owner)))
    expect(domain.get('attachment', EntityId(att.value.id), human(owner))).toBeUndefined()
    ok(await domain.undo(removedAtt.undo!.id, human(owner)))
    expect(domain.get('attachment', EntityId(att.value.id), human(owner))).toMatchObject({
      name: 'spec.md', content: '你好 world', mediaType: 'text/markdown',
    })
  })

  it('scopes caller-minted goal_comment and attachment ids per Space without collisions', async () => {
    const { domain, owner, human, bare, bareOwner } = await fixture()
    const actorA = human(owner)
    const actorB = human(bareOwner, bare.id)

    ok(await domain.act('createComment', { id: 'shared-c', on: { kind: 'goal', id: 'g-1' }, text: 'Space A' }, actorA))
    ok(await domain.act('createComment', { id: 'shared-c', on: { kind: 'goal', id: 'g-1' }, text: 'Space B' }, actorB))
    expect(domain.get('comment', EntityId('shared-c'), actorA)).toMatchObject({ text: 'Space A' })
    expect(domain.get('comment', EntityId('shared-c'), actorB)).toMatchObject({ text: 'Space B' })
    ok(await domain.act('deleteComment', { id: 'shared-c' }, actorA))
    expect(domain.get('comment', EntityId('shared-c'), actorA)).toBeUndefined()
    expect(domain.get('comment', EntityId('shared-c'), actorB)).toMatchObject({ text: 'Space B' })

    ok(await domain.act('addAttachment', { id: 'shared-a', on: { kind: 'goal', id: 'g-1' }, name: 'a.txt', content: 'A' }, actorA))
    ok(await domain.act('addAttachment', { id: 'shared-a', on: { kind: 'goal', id: 'g-1' }, name: 'b.txt', content: 'B' }, actorB))
    expect(domain.get('attachment', EntityId('shared-a'), actorA)).toMatchObject({ name: 'a.txt', content: 'A' })
    expect(domain.get('attachment', EntityId('shared-a'), actorB)).toMatchObject({ name: 'b.txt', content: 'B' })
    ok(await domain.act('deleteAttachment', { id: 'shared-a' }, actorA))
    expect(domain.get('attachment', EntityId('shared-a'), actorA)).toBeUndefined()
    expect(domain.get('attachment', EntityId('shared-a'), actorB)).toMatchObject({ name: 'b.txt', content: 'B' })
  })

  it('names an agent without a directory entry on its own comments and checks page access for the Space owner', async () => {
    const { domain, registry, owner, human, agent, doc } = await fixture()
    const actor = agent('full')
    const stored = (commentId: string) => registry.listComments(doc).find(row => row.id === commentId)
    const id = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'From the agent' }, actor)).value.id
    expect(stored(id)).toMatchObject({ authorId: 'full', accessPrincipalId: 'owner' })
    expect(domain.get('comment', EntityId(id), human(owner))).toMatchObject({ by: 'full' })
    ok(await domain.act('editComment', { id, text: 'Changed by the agent' }, actor))
    ok(await domain.act('resolveComment', { id }, actor))
    expect(stored(id)).toMatchObject({ authorId: 'full', body: 'Changed by the agent', resolvedBy: 'full' })
    ok(await domain.act('deleteComment', { id }, actor))
    expect(stored(id)?.deletedAt).not.toBeNull()
  })

  it('refuses an agent without a directory entry that edits or deletes another author\'s comment', async () => {
    const { domain, registry, owner, human, agent, doc } = await fixture()
    const mine = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Owner words' }, human(owner))).value.id
    // A comment stored under the Space owner's principal is not the agent's either.
    const earlier = (await registry.addComment({
      pageId: doc, revisionId: registry.getPage(doc)!.headRevisionId, anchor: '', anchorUnit: 'none', body: 'Stored under owner', authorId: 'owner',
    })).comment.id
    for (const id of [mine, earlier]) {
      expect(await domain.act('editComment', { id, text: 'Taken over' }, agent('full'))).toMatchObject({ ok: false, reason: { key: 'knowledge.page/forbidden' } })
      expect(await domain.act('deleteComment', { id }, agent('full'))).toMatchObject({ ok: false, reason: { key: 'knowledge.page/forbidden' } })
    }
    expect(registry.listComments(doc).map(row => row.body)).toEqual(['Owner words', 'Stored under owner'])
  })

  it.each([['goal', 'g-1'], ['task', 'CAN-1']] as const)('lets an agent edit and delete only its own %s comment', async (kind, on) => {
    const { domain, owner, human, agent } = await fixture()
    const actor = agent('full')
    const said = await domain.act('createComment', { on: { kind, id: on }, text: 'Owner words' }, human(owner))
    const theirs = ok<{ id: string }>(said).value.id
    const refused = { ok: false, reason: { key: 'knowledge.page/forbidden' } }
    expect(await domain.act('editComment', { id: theirs, text: 'Taken over' }, actor)).toMatchObject(refused)
    expect(await domain.act('deleteComment', { id: theirs }, actor)).toMatchObject(refused)
    expect(domain.get('comment', EntityId(theirs), human(owner))).toMatchObject({ by: owner, text: 'Owner words' })

    const mine = ok<{ id: string }>(await domain.act('createComment', { on: { kind, id: on }, text: 'From the agent' }, actor)).value.id
    ok(await domain.act('editComment', { id: mine, text: 'Changed by the agent' }, actor))
    expect(domain.get('comment', EntityId(mine), human(owner))).toMatchObject({ by: 'full', text: 'Changed by the agent' })
    ok(await domain.act('deleteComment', { id: mine }, actor))
    expect(domain.get('comment', EntityId(mine), human(owner))).toBeUndefined()
  })
})

describe('mention notices', () => {
  it('tells a mentioned member once per page and comment, not for their own words, and again for nobody on a later save', async () => {
    const { domain, owner, member, human, doc, inbox } = await fixture()
    const link = (id: string) => `[x](orsus://person/${id})`
    const told = () => inbox.items.filter(item => item['kind'] === 'mention').map(item => item['to'])
    ok(await domain.act('writeDoc', { id: doc, text: `Ask ${link(member)} and ${link(owner)}` }, human(owner)))
    await vi.waitFor(() => { expect(told()).toEqual([[member]]) })
    ok(await domain.act('writeDoc', { id: doc, text: `Ask ${link(member)} and ${link(owner)} today` }, human(owner)))
    expect(told()).toEqual([[member]])
    const made = ok<{ id: string }>(await domain.act('createComment', { on: { kind: 'doc', id: doc }, text: 'Look' }, human(owner))).value.id
    ok(await domain.act('editComment', { id: made, text: `Look ${link(member)}` }, human(owner)))
    expect(told()).toEqual([[member], [member]])
    ok(await domain.act('editComment', { id: made, text: `Look again ${link(member)}` }, human(owner)))
    expect(told()).toEqual([[member], [member]])
  })
})
