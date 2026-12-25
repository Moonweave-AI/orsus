// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState, useSyncExternalStore } from 'react'
import { api } from './space-api.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceComments, type SpaceCommentContext } from '../src/client/SpaceComments.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

const t = (key: SpaceKey, values?: Record<string, string | number>): string => {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}
afterEach(cleanup)

async function fixture() {
  const host = await api()
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Discussion')
  await store.createPage('content', 'Research note')
  const pageId = store.getSnapshot().pageId!
  await store.saveDocument(pageId, 'Alpha beta', [{ id: 'source', type: 'paragraph', text: 'Alpha beta' }])
  const revisionId = store.getSnapshot().snapshot!.pages.find(page => page.id === pageId)!.headRevisionId
  const context: SpaceCommentContext = { pageId, revisionId, anchor: 'source', unit: 'block',
    selection: { quote: 'Alpha', ranges: [{ blockId: 'source', start: 0, end: 5 }] } }
  function Harness({ focusComposerOnOpen = true }: { focusComposerOnOpen?: boolean }) {
    const current = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const [activeId, setActiveId] = useState<string | null>(null)
    const [open, setOpen] = useState(true)
    return <SpaceComments open={open} focusComposerOnOpen={focusComposerOnOpen} context={context} comments={current.snapshot!.comments}
      authors={current.snapshot!.principals.map(person => ({ id: person.id, name: person.displayName }))}
      actorId={current.actorId ?? 'owner'} canModerate canComment={current.snapshot!.commentablePageIds.includes(context.pageId)} activeId={activeId} actions={createSpaceActions(store)}
      pages={current.snapshot!.pages} t={t} onSelect={setActiveId} onClose={() => { setOpen(false) }}
      onNew={() => { setActiveId(null) }} onOpenPage={(id) => { void store.selectPage(id) }} />
  }
  return { host, store, context, Harness }
}

it('preserves initial focus in an embedded task discussion and focuses explicit comments and replies', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    await store.comment('Retained discussion', context.anchor, context.unit, context)
    render(<Harness focusComposerOnOpen={false} />)
    const composer = () => screen.getByRole('textbox', { name: t('comment.placeholder') })
    expect(document.activeElement).not.toBe(composer())
    fireEvent.click(screen.getByRole('button', { name: t('comment.reply') }))
    expect(document.activeElement).toBe(composer())
    const newComment = screen.getByRole('button', { name: t('comment.new') })
    fireEvent.click(newComment)
    expect(document.activeElement).toBe(composer())
    newComment.focus()
    fireEvent.click(newComment)
    expect(document.activeElement).toBe(composer())
  } finally { await host.dispose() }
})

it('persists a selected quotation, accepts Chinese composition, replies in the same thread and resolves or reopens it', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: t('comment.placeholder') })
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '核对采样时间' } })
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(store.getSnapshot().snapshot!.comments).toEqual([])
    expect(document.activeElement).toBe(input)
    // Escape that leaves a candidate list must not close the discussion panel around the field.
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('textbox', { name: t('comment.placeholder') })).toBe(input)
    fireEvent.compositionEnd(input)
    fireEvent.click(screen.getByRole('button', { name: t('comment.send') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments).toHaveLength(1) })
    const root = store.getSnapshot().snapshot!.comments[0]!
    expect(root).toMatchObject({ pageId: context.pageId, revisionId: context.revisionId, selection: context.selection,
      body: '核对采样时间', parentId: null })
    fireEvent.click(screen.getByRole('button', { name: t('comment.reply') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('comment.placeholder') }), { target: { value: '已补充来源' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.send') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments).toHaveLength(2) })
    expect(store.getSnapshot().snapshot!.comments[1]).toMatchObject({ parentId: root.id, revisionId: root.revisionId,
      selection: root.selection, body: '已补充来源' })
    fireEvent.click(screen.getByRole('button', { name: t('comment.resolve') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments[0]!.resolvedAt).not.toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: t('comment.resolved') }))
    fireEvent.click(screen.getByRole('button', { name: t('comment.reopen') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments[0]!.resolvedAt).toBeNull() })
    await store.refresh()
    expect(store.getSnapshot().snapshot!.comments[1]!.body).toBe('已补充来源')
  } finally { await host.dispose() }
})

it('closes the mention list or date field on Escape and leaves the discussion open', async () => {
  const { host, Harness } = await fixture()
  try {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: t('comment.placeholder') })
    fireEvent.change(input, { target: { value: '@Research' } })
    expect(screen.getByRole('menuitemradio', { name: 'Research note' })).toBeTruthy()
    // An Escape that belongs to the input method cancels its candidate, not the list.
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('menuitemradio', { name: 'Research note' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('menuitemradio', { name: 'Research note' })).toBeNull()
    expect(screen.getByRole('textbox', { name: t('comment.placeholder') })).toBe(input)
    expect(input).toHaveProperty('value', '@Research')
    fireEvent.click(screen.getByRole('button', { name: t('comment.mentionPicker') }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: t('comment.date') }))
    expect(screen.getByLabelText(t('comment.date'))).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText(t('comment.date'))).toBeNull()
    expect(screen.getByRole('textbox', { name: t('comment.placeholder') })).toBe(input)
  } finally { await host.dispose() }
})

it('retains an edited comment after another writer changes its expected body', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    expect(await store.comment('Original', context.anchor, context.unit, context)).toBe(true)
    const root = store.getSnapshot().snapshot!.comments[0]!
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: t('comment.more') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('comment.edit') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('comment.edit') }), { target: { value: 'My unsaved correction' } })
    const changed = await host.api.editComment({ commentId: root.id, body: 'Remote correction', expectedBody: 'Original', actorId: 'owner' })
    expect(changed.ok).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: t('comment.save') }))
    await screen.findByRole('alert')
    expect(screen.getByRole('textbox', { name: t('comment.edit') })).toHaveProperty('value', 'My unsaved correction')
    await act(async () => { await store.refresh() })
    expect(store.getSnapshot().snapshot!.comments[0]!.body).toBe('Remote correction')
    expect(screen.getByRole('textbox', { name: t('comment.edit') })).toHaveProperty('value', 'My unsaved correction')
  } finally { await host.dispose() }
})

it('inserts existing page links and explicit dates through the mention picker without creating reminders', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: t('comment.mentionPicker') }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Research note' }))
    const input = screen.getByRole('textbox', { name: t('comment.placeholder') })
    expect(input).toHaveProperty('value', `[Research note](space-page/${context.pageId}) `)
    fireEvent.click(screen.getByRole('button', { name: t('comment.mentionPicker') }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: t('comment.date') }))
    fireEvent.change(screen.getByLabelText(t('comment.date')), { target: { value: '2026-10-25' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.send') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments).toHaveLength(1) })
    expect(store.getSnapshot().snapshot!.comments[0]!.body).toContain('2026-10-25')
    expect(store.getSnapshot().snapshot!.comments[0]!.body).toContain(`space-page/${context.pageId}`)
    expect(store.getSnapshot().snapshot!.triggers).toEqual([])
  } finally { await host.dispose() }
})

it('removes explicit recipients when their mention text is deleted, without inferring identities from names', async () => {
  const { host, store, Harness } = await fixture()
  try {
    const member = await host.space.inviteMember(store.getSnapshot().spaceId!, 'owner', 'Aiko', 'member', 'test-password')
    await store.refresh()
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: t('comment.mentionPicker') }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Aiko' }))
    const input = screen.getByRole('textbox', { name: t('comment.placeholder') })
    expect(input).toHaveProperty('value', '@Aiko ')
    fireEvent.change(input, { target: { value: 'A normal comment' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.send') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments).toHaveLength(1) })
    expect(store.getSnapshot().snapshot!.comments[0]!.mentionedPrincipalIds).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: t('comment.mentionPicker') }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Aiko' }))
    fireEvent.change(input, { target: { value: '@Aiko Keep this explicit recipient' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.send') }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.comments).toHaveLength(2) })
    expect(store.getSnapshot().snapshot!.comments[1]!.mentionedPrincipalIds).toEqual([member.principalId])
  } finally { await host.dispose() }
})

it('shows nested persisted replies and retains unsent text when switching between discussions', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    await store.comment('First discussion', context.anchor, context.unit, context)
    const first = store.getSnapshot().snapshot!.comments[0]!
    await store.comment('Human reply', context.anchor, context.unit, { ...context, parentId: first.id })
    const reply = store.getSnapshot().snapshot!.comments.find(comment => comment.parentId === first.id)!
    await host.space.addReply(reply.id, 'Nested persisted reply', 'persisted-comment-session')
    await store.comment('Second discussion', context.anchor, context.unit, context)
    await store.refresh()
    render(<Harness />)
    fireEvent.change(screen.getByRole('textbox', { name: t('comment.placeholder') }), { target: { value: 'Unsent new discussion' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.replies', { count: 2 }) }))
    expect(screen.getByText('Nested persisted reply')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: t('comment.placeholder') }), { target: { value: 'Unsent first reply' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.reply') }))
    fireEvent.change(screen.getByRole('textbox', { name: t('comment.placeholder') }), { target: { value: 'Unsent second reply' } })
    fireEvent.click(screen.getByRole('button', { name: t('comment.replies', { count: 2 }) }))
    expect(screen.getByRole('textbox', { name: t('comment.placeholder') })).toHaveProperty('value', 'Unsent first reply')
    fireEvent.click(screen.getByRole('button', { name: t('comment.new') }))
    expect(screen.getByRole('textbox', { name: t('comment.placeholder') })).toHaveProperty('value', 'Unsent new discussion')
    expect(store.getSnapshot().snapshot!.comments).toHaveLength(4)
  } finally { await host.dispose() }
})

it('names a discussion with exactly one reply in the singular', async () => {
  const { host, store, context, Harness } = await fixture()
  try {
    await store.comment('Only discussion', context.anchor, context.unit, context)
    const first = store.getSnapshot().snapshot!.comments[0]!
    await store.comment('Single reply', context.anchor, context.unit, { ...context, parentId: first.id })
    await store.refresh()
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: t('comment.replies.one', { count: 1 }) }))
    expect(screen.getByText('Single reply')).toBeTruthy()
  } finally { await host.dispose() }
})

it('labels a comment and a reply by an agent with the agent\'s name without offering a mention', async () => {
  const { host, store, context } = await fixture()
  try {
    await store.comment('Root from an agent', context.anchor, context.unit, context)
    const root = store.getSnapshot().snapshot!.comments[0]!
    await store.comment('Reply from an agent', context.anchor, context.unit, { ...context, parentId: root.id })
    const comments = store.getSnapshot().snapshot!.comments.map(comment => ({ ...comment, authorId: 'scout' }))
    render(<SpaceComments open context={context} comments={comments} authors={[]} agentAuthors={[{ id: 'scout', name: 'Scout' }]}
      actorId="owner" canModerate canComment activeId={root.id} actions={createSpaceActions(store)} pages={[]} t={t}
      onSelect={() => {}} onClose={() => {}} onNew={() => {}} onOpenPage={() => {}} />)
    expect(screen.getAllByText('Scout')).toHaveLength(2)
    expect(screen.queryByText(t('comment.unknownAuthor'))).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: t('comment.mentionPicker') })[0]!)
    expect(screen.queryByRole('menuitemradio', { name: 'Scout' })).toBeNull()
  } finally { await host.dispose() }
})
