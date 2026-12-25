// @vitest-environment jsdom
/** Conversation references resolve production SQLite revisions before quoting or navigating. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import { scanLog } from '@moonweaveai/orsus-session-persistence-jsonl/src/format.ts'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import type {} from '../src/client/index.ts'
import { SessionInputShell } from '@moonweaveai/orsus-client-ui-conversation/src/client/input/facade.ts'
import { InputTriggerController } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import { SessionId } from '@moonweaveai/orsus-session'
import { UserTextRegistry } from '@moonweaveai/orsus-client-ui-conversation/src/client/conversation/user-text-registry.ts'
import { MarkdownDelegateProvider, MarkdownText } from '@moonweaveai/orsus-client-ui-primitives'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
import { createSpaceReferenceSource, contentReferenceMention, parseWorkspaceReferences, workspaceReferenceRule } from '../src/client/conversation-references.ts'
import { SpaceConversationReference } from '../src/client/SpaceConversationReference.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { zh } from '../src/client/locales.ts'
import { api } from './space-api.ts'

afterEach(cleanup)

it('quotes an authorized fixed block, navigates the same revision, and refuses it after access is revoked', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Reference library')
    const page = await host.space.createPage({ spaceId: space.id, title: 'Evidence [A] (draft)', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/markdown', blocks: [{ id: 'quote', type: 'paragraph', text: 'Measured result' },
        { id: 'other', type: 'paragraph', text: 'Unselected result' }] })
    const guest = await host.space.inviteMember(space.id, null, 'Reader', 'guest', 'reader-pass')
    await host.space.setAudience(page.page.id, 'private', 'owner')
    const grant = { pageId: page.page.id, actorId: 'owner', granteePrincipalId: guest.principalId,
      actions: ['read'] as const, expiresAt: null }
    const previewId = await host.space.share({ ...grant, previewId: null })
    await host.space.share({ ...grant, previewId })
    const actorId = guest.principalId
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    const open = async (url: string): Promise<void> => {
      const reference = parseContentReferenceLink(url)
      if (reference === null) throw new Error('Invalid reference')
      await store.navigateReference(await host.ctx.spaceController.resolveContentReference({ actorId, reference }))
    }
    const source = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier messages', messages: 'Messages in conversations', invalid: 'Invalid reference', nonText: 'Open the source',
      candidates: async (query, parent) => (await host.ctx.spaceController.referenceCandidates({ actorId, query,
        ...(parent === undefined ? {} : { parent }) })),
      resolve: reference => host.ctx.spaceController.resolveContentReference({ actorId, reference }),
      open, reportError: (error) => { throw error },
    })
    const url = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: page.page.id,
      revisionId: page.revision.id, anchor: { unit: 'block', blockId: 'quote' } })
    const candidates = await source.candidates({ sessionId: SessionId('reference-test') }, {
      query: page.page.title, position: 'inline', drilled: false, signal: AbortSignal.timeout(5000),
    })
    expect(candidates.some(candidate => candidate.name === page.page.title)).toBe(true)
    const unnamed = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier', messages: 'Messages in conversations', invalid: 'Invalid', nonText: 'Open',
      candidates: async () => ({ candidates: [{ kind: 'session', label: 's-9', url: contentReferenceLink({ type: 'session', sessionId: SessionId('s-9') }) }] }) as never,
      resolve: () => Promise.reject(new Error('not read')), open, reportError: () => {} })
    // The session-reference source lists conversations, so the top level only offers their messages.
    const request = { query: '', position: 'inline' as const, drilled: false, signal: AbortSignal.timeout(5000) }
    const top = await unnamed.candidates({ sessionId: SessionId('reference-test') }, request)
    expect(top.map(row => [row.name, row.drill])).toEqual([['Messages in conversations', true]])
    const outcome = unnamed.onPick({ candidate: top[0]!, action: 'pick' } as never)
    expect(outcome).toMatchObject({ text: '@', continue: true, navigation: { label: 'Messages in conversations' } })
    const [conversation] = await unnamed.candidates({ sessionId: SessionId('reference-test') }, {
      ...request, drilled: true, navigation: (outcome as { navigation: { value: string; label: string } }).navigation,
    })
    expect(conversation).toMatchObject({ name: 'New session', icon: 'session', drill: true })
    const serialized = await source.codec!.serialize(url, AbortSignal.timeout(5000))
    expect(serialized).toContain('Measured result')
    expect(serialized).not.toContain('Unselected result')
    const registry = new UserTextRegistry(host.ctx)
    registry.register(workspaceReferenceRule)
    const nodes = registry.createEvaluator()({ text: serialized, facts: {} })
    const node = nodes.find(item => item.id === 'workspace-content')
    if (node?.id !== 'workspace-content') throw new Error('Workspace reference did not survive serialization')
    expect(node.data.label).toBe(page.page.title)
    await host.space.appendRevision(page.page.id, page.revision.id, { text: 'Newer document content' })
    render(<SpaceConversationReference node={node} raw={serialized.slice(node.start, node.end)} interactive
      openContentReference={open} t={makeTranslate(zh, commonZh)} />)
    fireEvent.click(screen.getByText(page.page.title))
    await waitFor(() => { expect(store.getSnapshot().contentReference?.selectedText).toBe('Measured result') })
    expect(store.getSnapshot().contentReference?.kind).toBe('page')
    await host.space.revoke(page.page.id, guest.principalId)
    await expect(source.codec!.serialize(url, AbortSignal.timeout(5000))).rejects.toThrow()
    fireEvent.click(screen.getByText(page.page.title))
    expect(await screen.findByRole('alert')).toBeTruthy()
  } finally { await host.dispose() }
})

it('routes an authored assistant Markdown link through the same authorized workspace destination', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Links')
    const page = await host.space.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'Source body' })
    const url = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: page.page.id })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    let navigation: Promise<void> | undefined
    render(<MarkdownDelegateProvider openInternalLink={(href) => {
      const reference = parseContentReferenceLink(href)
      if (reference === null) return false
      navigation = host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference })
        .then(resolved => store.navigateReference(resolved))
      return true
    }}><MarkdownText text={`[Source](${url})`} labels={{ code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }} /></MarkdownDelegateProvider>)
    fireEvent.click(screen.getByRole('link', { name: 'Source' }))
    expect(navigation).toBeDefined()
    await navigation
    expect(store.getSnapshot().pageId).toBe(page.page.id)
    expect(store.getSnapshot().snapshot?.pages).toHaveLength(1)
    expect(contentReferenceMention('A [B] \\ C', url)).toContain('A \\[B\\] \\\\ C')
  } finally { await host.dispose() }
})


it('pastes canonical links as references while preserving surrounding prose and literal code', async () => {
  const host = await api()
  let input: SessionInputShell | undefined
  let controller: InputTriggerController | undefined
  try {
    const space = await host.space.createSpace('Clipboard sources')
    const page = await host.space.createPage({ spaceId: space.id, title: 'Clipboard evidence', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'Persisted source contents' })
    const url = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: page.page.id })
    const link = `[Label @ inside](${url})`
    const pasted = `Before ${link} after\n\`${link}\`\n\n\`\`\`md\n${link}\n\`\`\`\n@[Second](${url}) end`
    expect(parseWorkspaceReferences(pasted).map(item => item.label)).toEqual(['Label @ inside', 'Second'])
    const source = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier', messages: 'Messages in conversations', invalid: 'Invalid', nonText: 'Open',
      candidates: query => host.ctx.spaceController.referenceCandidates({ actorId: 'owner', query }),
      resolve: reference => host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference }),
      open: async () => { throw new Error('No navigation expected while pasting') }, reportError: (error) => { throw error },
    })
    controller = new InputTriggerController({ actx: host.ctx, sessionId: SessionId('clipboard'),
      roster: { all: () => [source], sources: trigger => trigger === '@' ? [source] : [] } })
    input = new SessionInputShell({ actx: host.ctx, inputTriggers: () => controller,
      defaultSink: async () => { throw new Error('Browser profile owns actual submission') },
      commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: token => token },
    })
    input.paste(pasted)
    expect(input.draftSnapshot.text).toBe(pasted)
    expect(input.draftSnapshot.references).toHaveLength(2)
    const registry = new UserTextRegistry(host.ctx)
    registry.register(workspaceReferenceRule)
    expect(registry.createEvaluator()({ text: pasted, facts: {} }).filter(node => node.id === 'workspace-content')).toHaveLength(2)
    for (const reference of input.draftSnapshot.references) {
      expect(await source.codec!.serialize(reference.ref, AbortSignal.timeout(5000))).toContain('Persisted source contents')
    }
  } finally { input?.dispose(); controller?.dispose(); await host.dispose() }
})

it('keeps exact drill destinations outside the draft and clears them on cancel or another trigger', async () => {
  const host = await api()
  let input: SessionInputShell | undefined
  let controller: InputTriggerController | undefined
  try {
    const space = await host.space.createSpace('Drill sources')
    const first = await host.space.createPage({ spaceId: space.id, title: 'Identical name', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/markdown', blocks: [{ id: 'first', type: 'paragraph', text: 'First source' }] })
    const second = await host.space.createPage({ spaceId: space.id, title: 'Identical name', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/markdown', blocks: [{ id: 'second', type: 'paragraph', text: 'Second source' }] })
    await host.space.createPage({ spaceId: space.id, parentId: second.page.id, title: 'Nested source', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/markdown', blocks: [{ id: 'nested', type: 'paragraph', text: 'Deep source' }] })
    const source = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier', messages: 'Messages in conversations', invalid: 'Invalid', nonText: 'Open',
      candidates: (query, parent, beforeSeq) => host.ctx.spaceController.referenceCandidates({ actorId: 'owner', query,
        ...(parent === undefined ? {} : { parent }), ...(beforeSeq === undefined ? {} : { beforeSeq }) }),
      resolve: reference => host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference }),
      open: async () => { throw new Error('No navigation expected while choosing') }, reportError: (error) => { throw error },
    })
    controller = new InputTriggerController({ actx: host.ctx, sessionId: SessionId('drill'),
      roster: { all: () => [source], sources: trigger => trigger === '@' ? [source] : [] } })
    input = new SessionInputShell({ actx: host.ctx, inputTriggers: () => controller,
      defaultSink: async () => { throw new Error('No submission expected while choosing') },
      commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: token => token },
    })
    host.ctx.on('slash/input-insert-text', request => input?.insertText(request.text, request.span, request.continue) ? true : undefined)
    host.ctx.on('slash/input-insert-reference', request => input?.insertReference(request.reference, request.span) ? true : undefined)
    input.setDraft('@Identical')
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items).toHaveLength(2) })
    const items = controller.menu.getSnapshot().groups[0]!.items
    const secondIndex = items.findIndex(item => parseContentReferenceLink(item.value ?? '')?.type === 'page'
      && item.value?.includes(encodeURIComponent(second.page.id)))
    expect(secondIndex).toBeGreaterThanOrEqual(0)
    controller.pick(source.name, secondIndex, 'drill')
    expect(input.draftSnapshot.text).toBe('@')
    expect(input.draftSnapshot.references).toHaveLength(0)
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items.some(item => item.name === 'Second source')).toBe(true) })
    expect(controller.headers.getSnapshot().get(source.name)?.at(-1)?.label).toBe('Identical name')
    const nestedIndex = controller.menu.getSnapshot().groups[0]!.items.findIndex(item => item.name === 'Nested source')
    controller.pick(source.name, nestedIndex, 'drill')
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items.some(item => item.name === 'Deep source')).toBe(true) })
    expect(input.draftSnapshot.text).toBe('@')
    controller.pickCrumb(source.name, 0)
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items
      .filter(item => item.name === 'Identical name')).toHaveLength(2) })
    expect(controller.headers.getSnapshot().get(source.name)).toBeUndefined()
    controller.arbitrate('escape', false)
    expect(input.draftSnapshot.text).toBe('@')
    input.setDraft('Elsewhere @Identical')
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items).toHaveLength(2) })
    const firstIndex = controller.menu.getSnapshot().groups[0]!.items.findIndex(item =>
      item.value?.includes(encodeURIComponent(first.page.id)))
    controller.pick(source.name, firstIndex, 'drill')
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items.some(item => item.name === 'First source')).toBe(true) })
    const blockIndex = controller.menu.getSnapshot().groups[0]!.items.findIndex(item => item.name === 'First source')
    controller.pick(source.name, blockIndex)
    expect(input.draftSnapshot.references).toHaveLength(1)
    const ref = input.draftSnapshot.references[0]!.ref
    expect(parseContentReferenceLink(ref)).toMatchObject({ type: 'page', pageId: first.page.id,
      anchor: { unit: 'block', blockId: 'first' } })
    expect(await source.codec!.serialize(ref, AbortSignal.timeout(5000))).toContain('First source')
  } finally { input?.dispose(); controller?.dispose(); await host.dispose() }
})


it('pages earlier recorded messages on the same visible token without dismissing the menu', async () => {
  const host = await api({ referenceListLimit: 6 })
  const root = await mkdtemp(join(tmpdir(), 'orsus-reference-messages-'))
  let input: SessionInputShell | undefined
  let controller: InputTriggerController | undefined
  try {
    await host.ctx.plugin(Persistence, { root, compression: 'none' })
    const recorded = scanLog(await readFile(join(process.cwd(), 'packages/api/space-controller/tests/fixtures/recorded-conversation/session.jsonl')))
    const writer = await host.ctx.sessionPersistence.create(recorded.meta)
    try { await writer.append(recorded.events); await writer.flush() } finally { await writer.close() }
    const parent = { type: 'session' as const, sessionId: String(recorded.meta.id) }
    const source = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier', messages: 'Messages in conversations', invalid: 'Invalid', nonText: 'Open',
      candidates: (query, selected, beforeSeq) => host.ctx.spaceController.referenceCandidates({ actorId: 'owner', query,
        parent: selected ?? parent, ...(beforeSeq === undefined ? {} : { beforeSeq }) }),
      resolve: reference => host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference }),
      open: async () => { throw new Error('No navigation expected while paging') }, reportError: (error) => { throw error },
    })
    controller = new InputTriggerController({ actx: host.ctx, sessionId: SessionId('message-picker'),
      roster: { all: () => [source], sources: trigger => trigger === '@' ? [source] : [] } })
    input = new SessionInputShell({ actx: host.ctx, inputTriggers: () => controller,
      defaultSink: async () => { throw new Error('No submission expected while paging') },
      commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: token => token },
    })
    host.ctx.on('slash/input-insert-text', request => input?.insertText(request.text, request.span, request.continue) ? true : undefined)
    input.setDraft(`@${contentReferenceLink(parent)}`)
    await waitFor(() => { expect(controller?.menu.getSnapshot().groups[0]?.items.some(item => item.name === 'Earlier')).toBe(true) })
    const first = controller.menu.getSnapshot().groups[0]!.items
    const index = first.findIndex(item => item.name === 'Earlier')
    const initialCursor = first[index]!.value
    controller.pick(source.name, index)
    await waitFor(() => {
      const state = controller?.menu.getSnapshot()
      expect(state?.open).toBe(true)
      const next = state?.groups[0]?.items.find(item => item.name === 'Earlier')
      expect(next?.value).toBeDefined()
      expect(next?.value).not.toBe(initialCursor)
    })
    expect(input.draftSnapshot.text).toBe('@')
    const second = controller.menu.getSnapshot().groups[0]!.items
    const secondIndex = second.findIndex(item => item.name === 'Earlier')
    const secondCursor = second[secondIndex]!.value
    controller.pick(source.name, secondIndex)
    await waitFor(() => {
      expect(controller?.menu.getSnapshot().open).toBe(true)
      const next = controller?.menu.getSnapshot().groups[0]?.items.find(item => item.name === 'Earlier')
      expect(next?.value).toBeDefined()
      expect(next?.value).not.toBe(secondCursor)
    })
    expect(input.draftSnapshot.text).toBe('@')
    expect(input.draftSnapshot.references).toHaveLength(0)
    const sibling = new InputTriggerController({ actx: host.ctx, sessionId: SessionId('another-message-picker'),
      roster: { all: () => [source], sources: trigger => trigger === '@' ? [source] : [] } })
    try {
      const query = `@${contentReferenceLink(parent)}`
      sibling.track(query, query.length, { tier: 'plain' }, 0)
      await waitFor(() => { expect(sibling.menu.getSnapshot().groups[0]?.items
        .find(item => item.name === 'Earlier')?.value).toBe(initialCursor) })
    } finally { sibling.dispose() }
  } finally { input?.dispose(); controller?.dispose(); await host.dispose(); await rm(root, { recursive: true, force: true }) }
})

it('shows a project directory as a folder, and a file or a page as a document', async () => {
  const link = (kind: 'directory' | 'file') => contentReferenceLink({ type: 'project', spaceId: 'space', mountId: null, path: 'docs', kind })
  const source = createSpaceReferenceSource({ section: 'Workspace', untitled: 'New session', earlier: 'Earlier', messages: 'Messages in conversations', invalid: 'Invalid', nonText: 'Open',
    candidates: async () => ({ truncated: false, candidates: [
      { kind: 'project', label: 'docs', url: link('directory') }, { kind: 'project', label: 'plan.md', url: link('file') },
    ] }),
    resolve: async () => { throw new Error('Nothing is resolved while listing') }, open: async () => {}, reportError: (error) => { throw error },
  })
  const rows = await source.candidates({ sessionId: SessionId('folders') }, { query: '', position: 'inline', drilled: false, signal: AbortSignal.timeout(5000) })
  expect(rows.map(row => [row.name, row.icon, row.drill])).toEqual([['docs', 'folder', true], ['plan.md', 'file', false]])
})
