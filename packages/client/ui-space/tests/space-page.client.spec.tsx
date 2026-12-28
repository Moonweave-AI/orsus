// @vitest-environment jsdom
import { api } from './space-api.ts'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { useState, useSyncExternalStore } from 'react'
import { LexicalComposerContext, createLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { describe, expect, it, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime from '@moonweaveai/orsus-llm'
import { buildModelCatalog } from '../../../api/session-controller/src/catalog.ts'
import { zh, type SpaceKey } from '../src/client/locales.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { AgentBadge, TurnIdentity } from '../src/client/SpaceConversationIdentity.tsx'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { getNearestEditorFromDOMNode, $getRoot, $getSelection, $isRangeSelection, UNDO_COMMAND } from 'lexical'
import { SpaceDocumentBlock } from '../src/client/SpaceDocumentBlocks.tsx'
import { SpaceDocumentEditor, SpaceDocumentInsertMenu } from '../src/client/SpaceDocumentEditor.tsx'
import { SpacePageTitle } from '../src/client/SpacePageTitle.tsx'
import { SpaceAgentWorkspace } from '../src/client/SpaceAgentWorkspace.tsx'
import { SpacePageAttributes } from '../src/client/SpacePageAttributes.tsx'

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = zh[key]
  if (values !== undefined) {
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}


afterEach(cleanup)

describe('space page', () => {
  it('edits a document and opens appearance, comments, and revision history only when requested', async () => {
    const host = await api()
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    const view = render(
      <SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => { throw new Error('No embedded conversation expected in this scenario') }}
        renderFactorySlot={() => {
          throw new Error('No document factory expected in this scenario')
        }}
        loadModels={async () => {
          throw new Error('No model catalog requested in this document scenario')
        }}
        actions={createSpaceActions(store)}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector =>
          selector(
            useSyncExternalStore(
              listener => store.subscribe(listener),
              () => store.getSnapshot(),
            ),
          )
        }
        t={translate}
        openPage={(id) => {
          void store.selectPage(id)
        }}
        openSession={() => {
          throw new Error('No session navigation expected in this scenario')
        }}
        startChat={() => {
          throw new Error('No new chat expected in this scenario')
        }}
      />,
    )
    fireEvent.change(screen.getByLabelText(zh['space.name']), { target: { value: '实验室' } })
    fireEvent.click(screen.getByRole('button', { name: zh['create.wizard.next'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['create.wizard.next'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['create.title'] }))
    await waitFor(() => { expect(store.getSnapshot().spaceId).not.toBeNull() })
    fireEvent.click(await screen.findByRole('button', { name: zh['create.wizard.finish'] }))
    await act(async () => {
      await store.createPage('content', zh['page.new'])
      store.navigate('page')
    })
    await screen.findByRole('textbox', { name: zh['title.placeholder'] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('switch', { name: '全宽' })).toBeNull()
    const editor = screen.getByLabelText(zh['body.placeholder'])
    const lexical = getNearestEditorFromDOMNode(editor)
    if (lexical === null) throw new Error('Document editor is not mounted')
    await act(async () => { lexical.update(() => { $getRoot().getFirstChildOrThrow().selectEnd().insertText('实验记录正文') }, { discrete: true }) })
    await waitFor(() => {
      const body = store.getSnapshot().body
      expect(body?.kind === 'text' && body.text).toBe('实验记录正文')
    })
    await screen.findByText('实验记录正文')
    fireEvent.click(screen.getAllByRole('button', { name: '页面菜单' }).at(-1)!)
    fireEvent.click(await screen.findByRole('menuitem', { name: '外观' }))
    await screen.findByRole('switch', { name: '全宽' })
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '重点' } })
    fireEvent.blur(screen.getByLabelText('标签'))
    await waitFor(() => {
      expect(store.getSnapshot().snapshot?.pages.some(page => page.tags.includes('重点'))).toBe(true)
    })
    fireEvent.keyDown(screen.getByLabelText('标签'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: '评论' })[0]!)
    await screen.findByRole('complementary', { name: '评论' })
    fireEvent.change(screen.getByLabelText('评论。要让代理回复，在正文里 @ 它的名字。'), {
      target: { value: '补充采样时间' },
    })
    fireEvent.click(screen.getByRole('button', { name: '发送评论' }))
    await waitFor(() => {
      expect(store.getSnapshot().snapshot?.comments.some(comment => comment.body === '补充采样时间')).toBe(true)
    })
    fireEvent.click(screen.getByRole('button', { name: '关闭讨论' }))
    fireEvent.click(screen.getAllByRole('button', { name: '页面菜单' }).at(-1)!)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh.revisions }))
    const history = within(await screen.findByRole('dialog', { name: zh.revisions }))
    fireEvent.click(await history.findByText(translate('revision.inspect', { sequence: 1 })))
    const sequence = store.getSnapshot().revisionHistory?.items[0]?.sequence
    if (sequence === undefined) throw new Error('Expected the existing history head')
    const before = store.getSnapshot().snapshot?.pages.find(page => page.id === store.getSnapshot().pageId)?.headRevisionId
    fireEvent.click(await history.findByRole('button', { name: translate('restore.revision', { sequence: 1 }) }))
    await waitFor(() => {
      expect(store.getSnapshot().snapshot?.pages.find(page => page.id === store.getSnapshot().pageId)?.headRevisionId).not.toBe(before)
    })
    await history.findByText(translate('revision.inspect', { sequence: sequence + 1 }))
    view.unmount()
    await host.dispose()
  }, 30_000)
})

describe('space commands through the host ledger', () => {
  it('keeps a cross-space copy pending until the matching preview is confirmed', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Source')
      const sourceId = store.getSnapshot().spaceId!
      await store.createPage('content', 'Research')
      await store.save('Collected evidence')
      await store.createSpace('Destination')
      const targetId = store.getSnapshot().spaceId!
      await store.selectSpace(sourceId)
      await store.copyAcross(targetId, null)
      expect(store.getSnapshot().error).toBeNull()
      expect(store.getSnapshot().confirmation?.kind).toBe('copy')
      const before = await host.api.snapshot({ spaceId: targetId })
      expect(before.ok && before.value.pages).toEqual([])
      await store.selectSpace(targetId)
      expect(store.getSnapshot().confirmation?.kind).toBe('copy')
      await store.confirmOperation()
      expect(store.getSnapshot().error).toBeNull()
      expect(store.getSnapshot().confirmation).toBeNull()
      const after = await host.api.snapshot({ spaceId: targetId })
      expect(after.ok && after.value.pages.map(page => page.title)).toEqual(['Research'])
    } finally {
      await host.dispose()
    }
  })

  it('trashes a tree target while retaining the open document', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Documents')
      await store.createPage('content', 'Archived research')
      const target = store.getSnapshot().pageId!
      await store.createPage('content', 'Current research')
      const current = store.getSnapshot().pageId!
      await store.save('Keep reading this document')
      await store.trash(target)
      expect(store.getSnapshot().error).toBeNull()
      expect(store.getSnapshot().pageId).toBe(current)
      expect(store.getSnapshot().snapshot?.pages.find(page => page.id === target)?.lifecycle).toBe('trashed')
      const body = store.getSnapshot().body
      expect(body?.kind === 'text' && body.text).toBe('Keep reading this document')
    } finally {
      await host.dispose()
    }
  })

  it('cancels a prepared copy without writing destination pages', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Source')
      const sourceId = store.getSnapshot().spaceId!
      await store.createPage('content', 'Private notes')
      await store.createSpace('Destination')
      const targetId = store.getSnapshot().spaceId!
      await store.selectSpace(sourceId)
      await store.copyAcross(targetId, null)
      const previewId = store.getSnapshot().confirmation!.previewId
      await store.dismissConfirmation()
      expect(store.getSnapshot().error).toBeNull()
      expect(store.getSnapshot().confirmation).toBeNull()
      await store.copyAcross(targetId, previewId)
      expect(store.getSnapshot().error).not.toBeNull()
      const target = await host.api.snapshot({ spaceId: targetId })
      expect(target.ok && target.value.pages).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('updates the selected named view without replacing another view', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Views')
      await store.createDatabase('Tasks', 'Stage', 'Due')
      const databaseId = store.getSnapshot().pageId!
      const property = store.getSnapshot().snapshot!.databases.find(item => item.pageId === databaseId)!
        .properties[0]!
      const fields = {
        filterPropertyId: property.id,
        filterEquals: 'Ready',
        sortPropertyId: null,
        groupPropertyId: null,
      }
      await store.saveDatabaseView({ ...fields, name: 'Ready tasks', kind: 'table' })
      const selectedId = store.getSnapshot().selectedViewId!
      await store.saveDatabaseView({ ...fields, filterEquals: 'Done' })
      const snapshot = store.getSnapshot().snapshot!
      expect(store.getSnapshot().error).toBeNull()
      expect(snapshot.views.filter(view => view.databasePageId === databaseId)).toHaveLength(2)
      expect(snapshot.views.find(view => view.id === selectedId)?.filterEquals).toBe('Done')
      store.selectDatabaseView(null)
      await store.saveDatabaseView({ ...fields, name: 'Ready board', kind: 'board' })
      expect(store.getSnapshot().snapshot!.views.filter(view => view.databasePageId === databaseId)).toHaveLength(3)
      expect(store.getSnapshot().snapshot!.views.find(view => view.id === selectedId)?.filterEquals).toBe('Done')
    } finally {
      await host.dispose()
    }
  })
})

describe('document autosave through real storage', () => {
  it('serializes rapid document updates and retains the final content', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Autosave')
      await store.createPage('content', 'Notes')
      const snapshot = store.getSnapshot()
      const page = snapshot.snapshot?.pages.find(item => item.id === snapshot.pageId)
      if (page === undefined) throw new Error('The created page was not selected')
      const first = store.saveDocument(page.id, 'First sentence', [{ id: 'paragraph', type: 'paragraph', text: 'First sentence' }], page.headRevisionId)
      const second = store.saveDocument(page.id, 'First sentence, continued', [{ id: 'paragraph', type: 'paragraph', text: 'First sentence, continued' }], page.headRevisionId)
      expect(await Promise.all([first, second])).toEqual([true, true])
      const body = await host.api.readBody({ pageId: page.id })
      expect(body.ok && body.value.kind === 'text' && body.value.text).toBe('First sentence, continued')
      expect(store.getSnapshot().documentDrafts[page.id]).toBeUndefined()
      expect(store.getSnapshot().error).toBeNull()
    } finally { await host.dispose() }
  })

  it('saves to the originating document while another page is selected', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Navigation')
      await store.createPage('content', 'First document')
      const firstId = store.getSnapshot().pageId
      await store.createPage('content', 'Second document')
      const secondId = store.getSnapshot().pageId
      if (firstId === null || secondId === null) throw new Error('The created documents were not selected')
      await store.selectPage(firstId)
      const first = store.getSnapshot().snapshot?.pages.find(page => page.id === firstId)
      if (first === undefined) throw new Error('The first document is missing')
      await Promise.all([
        store.saveDocument(firstId, 'Keep this text here', [{ id: 'paragraph', type: 'paragraph', text: 'Keep this text here' }], first.headRevisionId),
        store.selectPage(secondId),
      ])
      const saved = await host.api.readBody({ pageId: firstId })
      const untouched = await host.api.readBody({ pageId: secondId })
      expect(saved.ok && saved.value.kind === 'text' && saved.value.text).toBe('Keep this text here')
      expect(untouched.ok && untouched.value.kind === 'text' && untouched.value.text).toBe('')
      expect(store.getSnapshot().pageId).toBe(secondId)
    } finally { await host.dispose() }
  })

  it('queues document confirmations and retains each originating draft across navigation', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Confirmed edits')
      await store.createPage('content', 'First')
      const firstId = store.getSnapshot().pageId!
      await store.createPage('content', 'Second')
      const secondId = store.getSnapshot().pageId!
      const settings = store.getSnapshot().snapshot!.space.settings
      await store.saveSettings({ confirm: { ...settings.confirm, edit: 'confirm' } })
      expect(await store.saveDocument(firstId, 'First draft', [])).toBe(false)
      expect(await store.saveDocument(secondId, 'Second draft', [])).toBe(false)
      expect(store.getSnapshot().confirmation?.targetId).toBe(firstId)
      await store.selectPage(firstId)
      await Promise.all([store.confirmOperation(), store.confirmOperation()])
      expect(store.getSnapshot().confirmation?.targetId).toBe(secondId)
      await store.dismissConfirmation()
      expect(store.getSnapshot().confirmation).toBeNull()
      expect(store.getSnapshot().documentDrafts[secondId]).toMatchObject({ text: 'Second draft', status: 'error' })
      expect(await host.api.readBody({ pageId: firstId })).toMatchObject({ ok: true, value: { text: 'First draft' } })
      expect(await host.api.readBody({ pageId: secondId })).toMatchObject({ ok: true, value: { text: '' } })
      expect(await store.retryDocument(secondId)).toBe(false)
      await store.confirmOperation()
      expect(store.getSnapshot().documentDrafts[secondId]).toBeUndefined()
      expect(await host.api.readBody({ pageId: secondId })).toMatchObject({ ok: true, value: { text: 'Second draft' } })
      expect(await store.saveDocument(firstId, 'Discard this draft', [])).toBe(false)
      await store.discardDocumentDraft(firstId)
      expect(store.getSnapshot().confirmation).toBeNull()
      await store.confirmOperation()
      expect(await host.api.readBody({ pageId: firstId })).toMatchObject({ ok: true, value: { text: 'First draft' } })
    } finally { await host.dispose() }
  })

  it('retains local edits when the stored revision changed and never overwrites the newer revision', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Conflicts')
      await store.createPage('content', 'Shared document')
      const current = store.getSnapshot()
      const page = current.snapshot?.pages.find(item => item.id === current.pageId)
      if (page === undefined) throw new Error('The document is missing')
      const external = await host.api.saveText({ pageId: page.id, expectedHeadId: page.headRevisionId, text: 'Another editor saved this', actorId: 'owner' })
      expect(external.ok).toBe(true)
      await store.refresh()
      expect(await store.saveDocument(page.id, 'Unsaved local text', [{ id: 'paragraph', type: 'paragraph', text: 'Unsaved local text' }], page.headRevisionId)).toBe(false)
      await store.refresh()
      expect(store.getSnapshot().documentDrafts[page.id]).toMatchObject({ text: 'Unsaved local text', status: 'error' })
      const retained = await host.api.readBody({ pageId: page.id })
      expect(retained.ok && retained.value.kind === 'text' && retained.value.text).toBe('Another editor saved this')
      expect(await store.retryDocument(page.id)).toBe(false)
      await store.discardDocumentDraft(page.id)
      expect(store.getSnapshot().documentDrafts[page.id]).toBeUndefined()
      expect(store.getSnapshot().body).toMatchObject({ kind: 'text', text: 'Another editor saved this' })
    } finally { await host.dispose() }
  })
})

describe('document editor persistence acknowledgements', () => {
  it('keeps the caret and undo history when the host normalizes the text projection', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Writing')
      await store.createPage('content', 'Draft')
      const pageId = store.getSnapshot().pageId!
      await store.saveDocument(pageId, '# Heading\n\nFirst\n\nLast', [
        { id: 'heading', type: 'heading', level: 1, text: 'Heading' },
        { id: 'first', type: 'paragraph', text: 'First' },
        { id: 'last', type: 'paragraph', text: 'Last' },
      ])
      function Document() {
        const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
        const page = state.snapshot!.pages.find(item => item.id === pageId)!
        const revision = state.snapshot!.revisions.find(item => item.id === page.headRevisionId)!
        return <SpaceDocumentEditor
          pageId={pageId} revisionId={revision.id} text={revision.text ?? ''} blocks={revision.blocks}
          draft={state.documentDrafts[pageId]} locked={false} colors={[]} t={translate}
          onChange={(text, blocks, base) => { void store.saveDocument(pageId, text, blocks, base) }}
          onCreatePage={async () => { throw new Error('No page creation expected') }}
          onColor={() => { throw new Error('No color change expected') }}
          onComment={() => { throw new Error('No comment expected') }}
          onRetry={() => { void store.retryDocument(pageId) }}
          onDiscard={() => store.discardDocumentDraft(pageId)}
          renderEmbed={() => { throw new Error('No embed expected') }}
        />
      }
      const view = render(<Document />)
      const lexical = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: zh['body.placeholder'] }))!
      let lastKey = ''
      await act(async () => { lexical.update(() => { $getRoot().getLastChildOrThrow().selectEnd() }, { discrete: true }) })
      await act(async () => {
        lexical.update(() => {
          const last = $getRoot().getLastChildOrThrow()
          last.selectEnd().insertText(' edited')
          const selection = $getSelection()
          if (!$isRangeSelection(selection)) throw new Error('Expected a text caret')
          lastKey = selection.anchor.key
        }, { discrete: true })
      })
      await waitFor(() => {
        expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
        const body = store.getSnapshot().body
        expect(body?.kind === 'text' && body.text).toContain('Last edited')
      })
      lexical.getEditorState().read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) throw new Error('Expected the saved caret')
        expect(selection.anchor.key).toBe(lastKey)
        expect(selection.anchor.offset).toBe('Last edited'.length)
      })
      await act(async () => { lexical.dispatchCommand(UNDO_COMMAND, undefined) })
      await waitFor(() => {
        expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
        const body = store.getSnapshot().body
        expect(body?.kind === 'text' && body.text).not.toContain('Last edited')
      })
      expect(screen.getByText('Last')).toBeTruthy()
      expect(screen.getByText('First')).toBeTruthy()
      view.unmount()
    } finally { await host.dispose() }
  })
})


describe('page attributes through the host ledger', () => {
  it('creates, edits, renames and removes fields on an ordinary page without turning it into a database', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Research')
      await store.createPage('content', 'Notes')
      const pageId = store.getSnapshot().pageId!
      function Fields() {
        const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
        const page = state.snapshot!.pages.find(item => item.id === pageId)!
        return <SpacePageAttributes page={page} snapshot={state.snapshot!} actions={createSpaceActions(store)}
          avatars={state.avatars} t={translate}
          onOpen={() => { throw new Error('No linked page is opened') }} />
      }
      const view = render(<Fields />)
      fireEvent.click(screen.getByRole('button', { name: '添加属性' }))
      fireEvent.change(await screen.findByLabelText('属性名称'), { target: { value: 'Owner note' } })
      fireEvent.click(screen.getByRole('button', { name: '属性类型' }))
      let typeSearch = await screen.findByRole('textbox', { name: '搜索属性类型' })
      fireEvent.change(typeSearch, { target: { value: 'no such type' } })
      expect(screen.getByText('没有匹配的属性类型')).toBeTruthy()
      fireEvent.keyDown(typeSearch, { key: 'Enter' })
      expect(screen.getByRole('textbox', { name: '搜索属性类型' })).toBe(typeSearch)
      fireEvent.change(typeSearch, { target: { value: 'date' } })
      fireEvent.keyDown(typeSearch, { key: 'Enter', isComposing: true })
      fireEvent.keyDown(typeSearch, { key: 'Enter', keyCode: 229 })
      fireEvent.keyDown(typeSearch, { key: 'a' })
      expect(screen.getByRole('textbox', { name: '搜索属性类型' })).toBe(typeSearch)
      fireEvent.keyDown(typeSearch, { key: 'Enter' })
      expect(screen.queryByRole('textbox', { name: '搜索属性类型' })).toBeNull()
      expect(screen.getByRole('button', { name: '属性类型' }).textContent).toContain(zh['property.type.date'])
      fireEvent.click(screen.getByRole('button', { name: '属性类型' }))
      typeSearch = screen.getByRole('textbox', { name: '搜索属性类型' })
      fireEvent.change(typeSearch, { target: { value: 'text' } })
      fireEvent.click(screen.getByRole('menuitem', { name: '文本' }))
      expect(screen.queryByRole('textbox', { name: '搜索属性类型' })).toBeNull()
      fireEvent.click(screen.getAllByRole('button', { name: '添加属性' }).at(-1)!)
      const input = await screen.findByRole('textbox', { name: 'Owner note' })
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: 'Verified source' } })
      fireEvent.blur(input)
      await waitFor(() => {
        expect(store.getSnapshot().snapshot!.propertyValues.some(item => item.pageId === pageId && item.text === 'Verified source')).toBe(true)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Owner note的属性菜单' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: '修改属性' }))
      fireEvent.change(await screen.findByLabelText('属性名称'), { target: { value: 'Source note' } })
      fireEvent.click(screen.getByRole('button', { name: '应用修改' }))
      await screen.findByRole('textbox', { name: 'Source note' })
      fireEvent.click(screen.getByRole('button', { name: 'Source note的属性菜单' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: '删除属性' }))
      await waitFor(() => { expect(screen.queryByRole('textbox', { name: 'Source note' })).toBeNull() })
      const snapshot = store.getSnapshot().snapshot!
      expect(snapshot.databases).toEqual([])
      expect(snapshot.propertyValues.filter(item => item.pageId === pageId)).toEqual([])
      expect(snapshot.pages.find(item => item.id === pageId)?.kind).toBe('content')
      view.unmount()
    } finally { await host.dispose() }
  })
})

describe('CSV editing through the host ledger', () => {
  it('keeps a cell edit on its loaded revision when an external file update arrives', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Files')
      const created = await host.api.createPage({
        spaceId: store.getSnapshot().spaceId!, title: 'measurements.csv', kind: 'content',
        bodyKind: 'file', mediaType: 'text/csv', text: 'name,value\na,1',
      })
      if (!created.ok) throw new Error(created.error.message)
      await store.refresh()
      await store.selectPage(created.value.page.id)
      const base = store.getSnapshot().snapshot!.pages.find(item => item.id === created.value.page.id)!.headRevisionId
      const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => { throw new Error('No embedded conversation expected in this scenario') }}
        actions={createSpaceActions(store)} t={translate}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
        renderFactorySlot={() => { throw new Error('No factory required for CSV') }}
        loadModels={async () => { throw new Error('No model catalog requested') }}
        openPage={(id) => { void store.selectPage(id) }}
        openSession={() => { throw new Error('No session opened') }}
        startChat={() => { throw new Error('No chat opened') }}
      />)
      const input = await screen.findByLabelText('第 2 行，第 2 列')
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: 'Local value' } })
      const external = await host.api.saveText({
        pageId: created.value.page.id, expectedHeadId: base, text: 'name,value\na,External value',
        actorId: store.getSnapshot().actorId ?? 'owner', previewId: null,
      })
      if (!external.ok) throw new Error(external.error.message)
      await act(async () => { await store.refresh() })
      expect(screen.getByDisplayValue('Local value')).toBe(input)
      fireEvent.blur(input)
      await waitFor(() => { expect(store.getSnapshot().documentDrafts[created.value.page.id]?.status).toBe('error') })
      expect(store.getSnapshot().documentDrafts[created.value.page.id]?.baseRevisionId).toBe(base)
      expect(screen.getByDisplayValue('Local value')).toBeTruthy()
      const latest = await host.api.readBody({ pageId: created.value.page.id })
      if (!latest.ok) throw new Error(latest.error.message)
      expect(latest.value.kind === 'text' && latest.value.text).toBe('name,value\na,External value')
      view.unmount()
    } finally { await host.dispose() }
  })
})


describe('field drafts and confirmed writes', () => {
  it('keeps a property write pending through navigation and cancellation without applying it', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Confirmed fields')
      await store.createPage('content', 'Source')
      const pageId = store.getSnapshot().pageId!
      await store.savePageProperty({ pageId, scope: 'page', name: 'Note', type: 'text', expectedRevision: 0 })
      const propertyId = store.getSnapshot().snapshot!.pageMeta.find(item => item.pageId === pageId)!.properties[0]!.id
      await store.saveSettings({ confirm: { ...store.getSnapshot().snapshot!.space.settings.confirm, edit: 'confirm' } })
      const pending = store.setCell(pageId, propertyId, 'Confirmed value', null)
      await waitFor(() => { expect(store.getSnapshot().confirmation?.kind).toBe('edit') })
      expect(store.getSnapshot().snapshot!.propertyValues.some(item => item.propertyId === propertyId)).toBe(false)
      await store.createPage('content', 'Destination')
      const selected = store.getSnapshot().pageId
      await Promise.all([store.confirmOperation(), store.confirmOperation()])
      expect(await pending).toBe(true)
      expect(store.getSnapshot().pageId).toBe(selected)
      expect(store.getSnapshot().snapshot!.propertyValues.find(item => item.propertyId === propertyId)?.text).toBe('Confirmed value')
      const cancelled = store.setCell(pageId, propertyId, 'Discarded value', 'Confirmed value')
      await waitFor(() => { expect(store.getSnapshot().confirmation).not.toBeNull() })
      await store.dismissConfirmation()
      expect(await cancelled).toBe(false)
      expect(store.getSnapshot().snapshot!.propertyValues.find(item => item.propertyId === propertyId)?.text).toBe('Confirmed value')
    } finally { await host.dispose() }
  })

  it('retains a conflicting title across navigation without replacing the newer title', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Title edits')
      await store.createPage('content', 'Original')
      const page = store.getSnapshot().snapshot!.pages.find(item => item.id === store.getSnapshot().pageId)!
      store.updateTitleDraft(page.id, 'Local title', 'Original')
      const remote = await host.api.updatePage({ pageId: page.id, title: 'Remote title', expectedTitle: 'Original',
        expectedHeadId: page.headRevisionId, actorId: store.getSnapshot().actorId ?? 'owner' })
      expect(remote.ok).toBe(true)
      await store.refresh()
      expect(await store.renamePage(page.id, 'Local title', 'Original')).toBe(false)
      expect(store.getSnapshot().titleDrafts[page.id]?.title).toBe('Local title')
      expect(store.getSnapshot().titleDrafts[page.id]?.status).toBe('error')
      await store.createPage('content', 'Another page')
      await store.selectPage(page.id)
      expect(store.getSnapshot().titleDrafts[page.id]?.expectedTitle).toBe('Original')
      expect(store.getSnapshot().snapshot!.pages.find(item => item.id === page.id)?.title).toBe('Remote title')
      store.discardTitleDraft(page.id)
      expect(store.getSnapshot().titleDrafts[page.id]).toBeUndefined()
    } finally { await host.dispose() }
  })
})


describe('title drafts in the page editor', () => {
  it('saves a row title on Enter but keeps it focused while an input method is composing', async () => {
    const saved: string[] = []
    render(<SpacePageTitle row title="Original" draft={undefined} label={zh['title.placeholder']} t={translate}
      onDraft={() => {}} onSave={async (title) => { saved.push(title); return true }} onDiscard={() => {}} />)
    const input = screen.getByRole('textbox', { name: zh['title.placeholder'] })
    act(() => { input.focus() })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'a' })
    expect(document.activeElement).toBe(input)
    expect(saved).toEqual([])
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(document.activeElement).not.toBe(input)
    expect(saved).toEqual(['Original'])
  })

  it('retains the original title and local input after a concurrent rename and navigation', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Titles')
      await store.createPage('content', 'Original')
      const pageId = store.getSnapshot().pageId!
      function Heading() {
        const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
        const page = state.snapshot!.pages.find(item => item.id === state.pageId)!
        return <SpacePageTitle key={page.id} title={page.title} draft={state.titleDrafts[page.id]}
          label={zh['title.placeholder']} t={translate}
          onDraft={(title, expected) => { store.updateTitleDraft(page.id, title, expected) }}
          onSave={(title, expected) => store.renamePage(page.id, title, expected)}
          onDiscard={() => { store.discardTitleDraft(page.id) }} />
      }
      const view = render(<Heading />)
      fireEvent.focus(screen.getByRole('textbox', { name: zh['title.placeholder'] }))
      const input = screen.getByRole('textbox', { name: zh['title.placeholder'] })
      fireEvent.change(input, { target: { value: 'Local title' } })
      const page = store.getSnapshot().snapshot!.pages.find(item => item.id === pageId)!
      const renamed = await host.api.updatePage({
        pageId, title: 'Remote title', expectedTitle: 'Original',
        expectedHeadId: page.headRevisionId, actorId: store.getSnapshot().actorId ?? 'owner',
      })
      if (!renamed.ok) throw new Error(renamed.error.message)
      await act(async () => { await store.refresh() })
      expect(screen.getByDisplayValue('Local title')).toBe(input)
      fireEvent.blur(input)
      await waitFor(() => { expect(store.getSnapshot().titleDrafts[pageId]?.status).toBe('error') })
      await act(async () => { await store.createPage('content', 'Another page') })
      await act(async () => { await store.selectPage(pageId) })
      expect(screen.getByDisplayValue('Local title')).toBeTruthy()
      expect(store.getSnapshot().titleDrafts[pageId]?.expectedTitle).toBe('Original')
      fireEvent.click(screen.getByRole('button', { name: zh['editor.restoreServer'] }))
      expect(screen.getByText('Remote title')).toBeTruthy()
      expect(store.getSnapshot().titleDrafts[pageId]).toBeUndefined()
      view.unmount()
    } finally { await host.dispose() }
  })
})

describe('Markdown file presentation', () => {
  it('shows formatted Markdown first and saves exact source through the file document queue', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Files')
      const original = '# Readable heading\n\n**Bold** and `code`.\n\n```ts\nconst a = 1\n```'
      const created = await host.api.createPage({
        spaceId: store.getSnapshot().spaceId!, title: 'notes.md', kind: 'content',
        bodyKind: 'file', mediaType: 'text/markdown', text: original,
      })
      if (!created.ok) throw new Error(created.error.message)
      const pageId = created.value.page.id
      await store.refresh()
      await store.selectPage(pageId)
      const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => { throw new Error('No embedded conversation expected in this scenario') }} actions={createSpaceActions(store)} t={translate}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
        renderFactorySlot={() => { throw new Error('No file factory requested') }}
        loadModels={async () => { throw new Error('No model catalog requested') }}
        openPage={(id) => { void store.selectPage(id) }}
        openSession={() => { throw new Error('No session opened') }}
        startChat={() => { throw new Error('No chat opened') }} />)
      expect(screen.getByRole('heading', { name: 'Readable heading' })).toBeTruthy()
      expect(screen.queryByRole('textbox', { name: 'notes.md' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: zh['file.source'] }))
      const lexical = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: 'notes.md' }))!
      await act(async () => { lexical.update(() => { $getRoot().selectEnd().insertText('\nNew source line') }, { discrete: true }) })
      await waitFor(() => {
        expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
        const body = store.getSnapshot().body
        expect(body?.kind === 'text' && body.text).toBe(original + '\nNew source line')
      })
      fireEvent.click(screen.getByRole('button', { name: zh['file.preview'] }))
      expect(screen.getByRole('heading', { name: 'Readable heading' })).toBeTruthy()
      expect(screen.getByText('New source line')).toBeTruthy()
      const snapshot = store.getSnapshot().snapshot!
      const head = snapshot.pages.find(item => item.id === pageId)!.headRevisionId
      expect(snapshot.revisions.find(item => item.id === head)!.text).toBe(original + '\nNew source line')
      expect(snapshot.pages.find(item => item.id === pageId)!.bodyKind).toBe('file')
      view.unmount()
    } finally { await host.dispose() }
  })
})


describe('agent working surface', () => {
  it('keeps automatic task tables out of the member conversation surface', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Team')
      await store.saveAgent({ name: 'Researcher', duty: 'Review sources', instructions: 'Keep citations.', modelId: 'provider/model', avatar: { kind: 'monogram' } })
      const agent = store.getSnapshot().snapshot!.agents[0]!
      let opened: string | null = null
      function AgentWorkspace() {
        const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
        return <SpaceAgentWorkspace agent={agent} snapshot={state.snapshot!}
          renderSlot={() => { throw new Error('No conversation exists in this scenario') }}
          actions={createSpaceActions(store)}
          t={translate} activity={false} onOpenPage={(id) => { opened = id }}
          onOpenSession={() => { throw new Error('No session is opened when assigning a task') }} />
      }
      render(<AgentWorkspace />)
      expect(screen.queryByDisplayValue('Keep citations.')).toBeNull()
      expect(screen.getByRole('button', { name: '开始对话' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: '交办任务' })).toBeNull()
      expect(screen.queryByLabelText(zh['task.objective'])).toBeNull()
      expect(screen.queryByRole('button', { name: zh['database.row'] })).toBeNull()
      expect(store.getSnapshot().snapshot!.pages.filter(page => page.kind === 'task')).toEqual([])
      expect(store.getSnapshot().snapshot!.agents[0]!.instructions).toBe('Keep citations.')
      expect(opened).toBeNull()
    } finally { await host.dispose() }
  })
})


it('edits labeled task properties and chooses the exact output page among duplicate titles', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Task properties')
    const spaceId = store.getSnapshot().spaceId!
    const colleague = await host.space.inviteMember(spaceId, 'owner', 'Aiko', 'member', 'test-password')
    const removed = await host.space.inviteMember(spaceId, 'owner', 'Former collaborator', 'member', 'test-password')
    await host.space.removeMember(spaceId, 'owner', removed.principalId)
    const agent = await host.space.upsertAgent({ spaceId, name: 'Researcher', duty: 'Research', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    await store.refresh()
    await store.createPage('content', 'Results')
    await store.createPage('content', 'Results')
    const outputId = store.getSnapshot().pageId!
    await store.createPage('task', 'Review results')
    const taskId = store.getSnapshot().pageId!
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation expected') }}
      renderFactorySlot={() => { throw new Error('No preview expected') }}
      loadModels={async () => { throw new Error('No model catalog expected') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session expected') }}
      startChat={() => { throw new Error('No chat expected') }} />)
    act(() => { store.navigate('tasks') })
    fireEvent.click(screen.getByText(zh['task.details']))
    const panel = within(screen.getByRole('region', { name: zh['home.taskInstructions'] }))
    expect(panel.getByText(zh['task.priority'])).toBeTruthy()
    expect(panel.getByText(zh['plan.weight'])).toBeTruthy()
    fireEvent.click(panel.getByRole('button', { name: zh['task.increasePriority'] }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.priority).toBe(1) })
    fireEvent.click(panel.getByRole('button', { name: zh['task.collaborators'] }))
    const collaborators = within(await screen.findByRole('dialog', { name: zh['task.collaborators'] }))
    expect(collaborators.queryByRole('checkbox', { name: 'Former collaborator' })).toBeNull()
    fireEvent.click(collaborators.getByRole('checkbox', { name: 'Aiko' }))
    await waitFor(() => {
      expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.collaboratorIds).toEqual([colleague.principalId])
    })
    fireEvent.change(collaborators.getByRole('textbox', { name: zh['picker.search'] }), { target: { value: 'Research' } })
    expect(collaborators.queryByRole('checkbox', { name: 'Aiko' })).toBeNull()
    fireEvent.click(collaborators.getByRole('checkbox', { name: 'Researcher' }))
    await waitFor(() => {
      expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.collaboratorIds).toEqual([
        colleague.principalId, agent.id,
      ])
    })
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(panel.getByRole('button', { name: zh['task.currency'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^USD ·/ }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.budget).toEqual({ currency: 'USD', amount: 0 }) })
    const amount = panel.getByRole('spinbutton', { name: zh['task.amount'] })
    fireEvent.focus(amount)
    fireEvent.change(amount, { target: { value: '25.5' } })
    fireEvent.blur(amount)
    await waitFor(() => { expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.budget).toEqual({ currency: 'USD', amount: 25.5 }) })
    expect(panel.queryByRole('textbox', { name: zh['task.collaborators'] })).toBeNull()
    fireEvent.click(panel.getByRole('button', { name: zh['task.output'] }))
    const results = await screen.findAllByRole('menuitem', { name: 'Results' })
    expect(results).toHaveLength(2)
    fireEvent.click(results[1]!)
    await waitFor(() => {
      expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === taskId)?.outputPageId).toBe(outputId)
    })
    expect(panel.queryByRole('combobox', { name: zh['plan.parent'] })).toBeNull()
    expect(panel.getByRole('button', { name: zh['plan.parent'] })).toBeTruthy()
    const planTitle = panel.getByRole('textbox', { name: zh['plan.add'] })
    fireEvent.change(planTitle, { target: { value: 'Review sources' } })
    fireEvent.click(panel.getByRole('button', { name: zh['plan.increaseWeight'] }))
    fireEvent.click(panel.getByRole('button', { name: zh['plan.add'] }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.planItems.some(item => item.title === 'Review sources')).toBe(true) })
    const parent = store.getSnapshot().snapshot!.planItems.find(item => item.title === 'Review sources')!
    expect(parent.weight).toBe(2)
    fireEvent.click(panel.getByRole('button', { name: zh['plan.parent'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Review sources' }))
    fireEvent.change(planTitle, { target: { value: 'Check citations' } })
    fireEvent.click(panel.getByRole('button', { name: zh['plan.add'] }))
    await waitFor(() => {
      const items = store.getSnapshot().snapshot!.planItems
      const child = items.find(item => item.title === 'Check citations')
      expect(child).toBeDefined()
      expect(items.find(item => item.id === child?.parentItemId)?.title).toBe('Review sources')
    })
  } finally { await host.dispose() }
}, 30_000)

describe('agent settings with the live model directory', () => {
  it('loads the model catalog once when navigation opens Agent creation, including on page remount', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Starter space')
      const loadModels = vi.fn(async () => ({
        default: { provider: 'provider', model: 'model' },
        routableProviders: ['provider'],
        groups: [{ id: 'provider', name: 'Test provider', models: [{ id: 'model', name: 'Test model' }] }],
        failures: [],
      }))
      const page = <SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }} actions={createSpaceActions(store)} t={translate} loadModels={loadModels}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
        loadPermissionPresets={host.loadPermissionPresets}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }}
        loadDirectories={async () => { throw new Error('No directory catalog requested') }}
        pickDirectory={async () => { throw new Error('No folder picker requested') }}
        renderSlot={() => { throw new Error('No embedded conversation expected') }}
        renderFactorySlot={() => { throw new Error('No document preview expected') }}
        openPage={(id) => { void store.selectPage(id) }}
        openSession={() => { throw new Error('No session expected') }}
        startChat={() => { throw new Error('No chat expected') }} />
      const mounted = render(page)
      expect(loadModels).not.toHaveBeenCalled()
      act(() => { store.navigate('agent') })
      const dialog = await screen.findByRole('dialog', { name: zh['agent.new'] })
      fireEvent.click(within(dialog).getByRole('button', { name: zh['agent.model'] }))
      expect(await screen.findByRole('menuitemradio', { name: 'Test model' })).toBeTruthy()
      await act(async () => { await store.refresh() })
      expect(loadModels).toHaveBeenCalledTimes(1)
      mounted.unmount()
      render(page)
      await waitFor(() => { expect(loadModels).toHaveBeenCalledTimes(2) })
    } finally {
      cleanup()
      await host.dispose()
    }
  })

  it('keeps work-set choices independent and reports unavailable permission configuration without granting access', async () => {
    const host = await api()
    const catalogContext = new Context()
    await catalogContext.plugin(LlmRuntime)
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Work-set selections')
      await store.createPage('content', 'Discarded source')
      await store.trash(store.getSnapshot().pageId!)
      await store.createPage('content', 'Research source')
      await store.createPage('content', 'Draft output')
      await store.saveAgent({ name: 'Researcher', duty: 'Read sources', instructions: 'Retain citations.',
        modelId: 'provider/model', avatar: { kind: 'monogram' } })
      const agentId = store.getSnapshot().snapshot!.agents[0]!.id
      render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => { throw new Error('No embedded conversation expected in this scenario') }} actions={createSpaceActions(store)}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
        t={translate} loadModels={() => buildModelCatalog(catalogContext, { provider: 'provider', model: 'model' })}
        renderFactorySlot={() => { throw new Error('No document preview expected') }}
        openPage={(id) => { void store.selectPage(id) }}
        openSession={() => { throw new Error('No session expected') }}
        startChat={() => { throw new Error('No chat expected') }} />)
      fireEvent.click(screen.getByRole('tab', { name: zh['agent.settings'] }))
      fireEvent.click(screen.getByText(zh['work.title']))
      fireEvent.click(screen.getByRole('button', { name: zh['work.readable'] }))
      let choices = within(await screen.findByRole('dialog', { name: zh['work.readable'] }))
      expect(choices.queryByRole('checkbox', { name: 'Discarded source' })).toBeNull()
      fireEvent.change(choices.getByRole('textbox', { name: zh['picker.search'] }), { target: { value: 'Research' } })
      expect(choices.queryByRole('checkbox', { name: 'Draft output' })).toBeNull()
      fireEvent.click(choices.getByRole('checkbox', { name: 'Research source' }))
      await waitFor(() => { expect(store.getSnapshot().error).toContain('permission presets') })
      expect(store.getSnapshot().snapshot!.workSets.filter(set => set.aiMemberId === agentId)).toEqual([])
      expect(choices.getByRole('checkbox', { name: 'Research source' })).toHaveProperty('checked', true)
      fireEvent.keyDown(choices.getByRole('textbox'), { key: 'Escape' })
      fireEvent.click(screen.getByRole('button', { name: zh['work.writable'] }))
      choices = within(await screen.findByRole('dialog', { name: zh['work.writable'] }))
      fireEvent.click(choices.getByRole('checkbox', { name: 'Draft output' }))
      expect(choices.getByRole('checkbox', { name: 'Draft output' })).toHaveProperty('checked', true)
      expect(choices.getByRole('checkbox', { name: 'Research source' })).toHaveProperty('checked', false)
      fireEvent.keyDown(choices.getByRole('textbox'), { key: 'Escape' })
      fireEvent.click(screen.getByRole('button', { name: zh['work.readable'] }))
      choices = within(await screen.findByRole('dialog', { name: zh['work.readable'] }))
      fireEvent.click(choices.getByRole('checkbox', { name: 'Research source' }))
      expect(choices.getByRole('checkbox', { name: 'Research source' })).toHaveProperty('checked', false)
      fireEvent.keyDown(choices.getByRole('textbox'), { key: 'Escape' })
      fireEvent.click(screen.getByRole('button', { name: zh['work.writable'] }))
      choices = within(await screen.findByRole('dialog', { name: zh['work.writable'] }))
      expect(choices.getByRole('checkbox', { name: 'Draft output' })).toHaveProperty('checked', true)
      expect(store.getSnapshot().snapshot!.workSets.filter(set => set.aiMemberId === agentId)).toEqual([])
    } finally {
      await catalogContext.fiber.dispose()
      await host.dispose()
    }
  })

  it('keeps an uploaded image when another setting changes and recovers catalog loading after the runtime starts', async () => {
    const host = await api()
    const catalogContext = new Context()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Agent settings')
      await store.saveAgent({ name: 'Recorder', duty: 'Keep notes', instructions: 'Retain sources.',
        modelId: 'provider/model', avatar: { kind: 'emoji', value: '🌙' } })
      const agent = store.getSnapshot().snapshot!.agents[0]!
      const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
        useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
        requestNativeReview={async () => { throw new Error('No independent review requested') }}
        controlNativeProject={async () => { throw new Error('No project execution requested') }}
        openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
        resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
          actorId: store.getSnapshot().actorId ?? 'owner', reference,
        })}
        loadContentReferences={async () => { throw new Error('No content references requested') }}
        openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
        openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => { throw new Error('No embedded conversation expected in this scenario') }}
        actions={createSpaceActions(store)}
        useViewRendererKinds={selector => selector([])}
        useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
        t={translate}
        loadModels={() => buildModelCatalog(catalogContext, { provider: 'provider', model: 'model' })}
        renderFactorySlot={() => { throw new Error('No document preview expected') }}
        openPage={(id) => { void store.selectPage(id) }}
        openSession={() => { throw new Error('No session expected') }}
        startChat={() => { throw new Error('No chat expected') }}
      />)
      fireEvent.click(screen.getByRole('tab', { name: zh['agent.settings'] }))
      const failures = await screen.findAllByRole('alert')
      expect(failures.every(failure => failure.textContent !== '')).toBe(true)
      await catalogContext.plugin(LlmRuntime)
      fireEvent.click(screen.getAllByRole('button', { name: zh['editor.retry'] })[0]!)
      await waitFor(() => { expect(screen.getAllByRole('alert')).toHaveLength(1) })
      expect(screen.queryByRole('textbox', { name: zh['agent.preset'] })).toBeNull()
      expect(screen.getByRole('button', { name: zh['agent.preset'] })).toBeDefined()
      expect(screen.getByRole('switch', { name: zh['agent.owner'] })).toBeDefined()
      expect(screen.queryByRole('button', { name: zh['agent.image'] })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: zh['agent.model'] }))
      await screen.findByText(zh['agent.noModels'])
      expect(screen.queryByRole('combobox', { name: zh['agent.model'] })).toBeNull()
      fireEvent.keyDown(screen.getByRole('textbox', { name: zh['agent.searchModels'] }), { key: 'Escape' })
      const image = await store.uploadAvatar('image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDgAAAABJRU5ErkJggg==')
      expect(image).not.toBeNull()
      if (image === null) throw new Error('Image upload failed')
      await act(async () => { await store.saveAgent({ ...agent, agentId: agent.id, expectedName: agent.name,
        avatar: { kind: 'image', blobId: image } }) })
      const duty = screen.getByRole('textbox', { name: zh['agent.duty'] })
      fireEvent.change(duty, { target: { value: 'Record verified sources' } })
      fireEvent.blur(duty)
      await waitFor(() => { expect(store.getSnapshot().snapshot!.agents[0]!.duty).toBe('Record verified sources') })
      expect(store.getSnapshot().snapshot!.agents[0]!.avatar).toEqual({ kind: 'image', blobId: image })
      fireEvent.click(screen.getByRole('button', { name: /图标/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'globe' }))
      await waitFor(() => { expect(store.getSnapshot().snapshot!.agents[0]!.avatar).toEqual({ kind: 'emoji', value: 'icon:lucide:globe:default' }) })
      expect(screen.queryByRole('textbox', { name: zh['agent.emoji'] })).toBeNull()
      view.unmount()
    } finally {
      await catalogContext.fiber.dispose()
      await host.dispose()
    }
  })
})


describe('child insertion through the host ledger', () => {
  it('publishes one complete database on retry without changing the selected document', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Nested documents')
      await store.createPage('content', 'Parent')
      const parentId = store.getSnapshot().pageId!
      const requestId = randomUUID()
      const definition = { properties: [{ name: 'Status', type: 'select' as const }], viewName: 'Table' }
      const childId = await store.createLinkedPage(parentId, 'Research', requestId, definition)
      expect(childId).not.toBeNull()
      expect(await store.createLinkedPage(parentId, 'Research', requestId, definition)).toBe(childId)
      const state = store.getSnapshot()
      expect(state.pageId).toBe(parentId)
      expect(state.snapshot!.pages.filter(page => page.parentId === parentId)).toHaveLength(1)
      const database = state.snapshot!.databases.find(item => item.pageId === childId)!
      expect(database.properties.map(item => item.name)).toEqual(['Status'])
      expect(state.snapshot!.views.some(item => item.databasePageId === childId && item.name === 'Table')).toBe(true)
      expect(await store.createLinkedPage(parentId, 'Changed request', requestId, definition)).toBeNull()
      expect(store.getSnapshot().snapshot!.pages.find(page => page.id === childId)?.title).toBe('Research')
    } finally { await host.dispose() }
  })

  it('retains a failed child title and caret, then inserts and opens its persisted reference', async () => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Writing children')
      await store.createPage('content', 'Parent')
      const parentId = store.getSnapshot().pageId!
      await store.saveDocument(parentId, 'Keep this paragraph', [{ id: 'paragraph', type: 'paragraph', text: 'Keep this paragraph' }])
      const create = (_kind: 'page' | 'database', title: string, requestId: string) => store.createLinkedPage(parentId, title, requestId)
      function Document() {
        const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
        const page = state.snapshot!.pages.find(item => item.id === parentId)!
        const revision = state.snapshot!.revisions.find(item => item.id === page.headRevisionId)!
        return <SpaceDocumentEditor pageId={parentId} revisionId={revision.id} text={revision.text ?? ''} blocks={revision.blocks}
          draft={state.documentDrafts[parentId]} locked={false} colors={[]} t={translate}
          onChange={(text, blocks, base) => { void store.saveDocument(parentId, text, blocks, base) }}
          onCreatePage={create} onColor={() => { throw new Error('No color change expected') }}
          onComment={() => { throw new Error('No comment expected') }} onRetry={() => { void store.retryDocument(parentId) }}
          onDiscard={() => store.discardDocumentDraft(parentId)}
          renderEmbed={(block, onChange) => <SpaceDocumentBlock block={block} onChange={onChange}
            pages={state.snapshot!.pages} revisions={state.snapshot!.revisions} agents={state.snapshot!.agents}
            locked={false} t={translate} onOpen={(id) => { void store.selectPage(id) }}
            onRun={() => { throw new Error('No run expected') }} />} />
      }
      const documentView = render(<Document />)
      const editor = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: zh['body.placeholder'] }))!
      await act(async () => { editor.update(() => { $getRoot().getLastChildOrThrow().selectEnd() }, { discrete: true }) })
      function Commands() {
        const [rect, setRect] = useState<DOMRect | null>(new DOMRect(0, 0, 20, 20))
        return <LexicalComposerContext.Provider value={[editor, createLexicalComposerContext(null, null)]}>
          <SpaceDocumentInsertMenu commandRect={rect} closeCommands={() => { setRect(null) }}
            t={translate} onCreatePage={create} renderEmbed={() => { throw new Error('No source picker expected') }} />
        </LexicalComposerContext.Provider>
      }
      const menuView = render(<Commands />)
      fireEvent.click(await screen.findByRole('menuitem', { name: zh['editor.createPage'] }))
      const title = await screen.findByRole('textbox', { name: zh['title.placeholder'] })
      fireEvent.change(title, { target: { value: 'Child notes' } })
      expect((await host.api.trashPage({ pageId: parentId })).ok).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: zh['create.action'] }))
      await screen.findByRole('alert')
      expect((title as HTMLInputElement).value).toBe('Child notes')
      expect(screen.getByText('Keep this paragraph')).toBeTruthy()
      expect((await host.api.untrashPage({ pageId: parentId })).ok).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: zh['create.action'] }))
      await waitFor(() => {
        const state = store.getSnapshot()
        const page = state.snapshot!.pages.find(item => item.id === parentId)!
        const revision = state.snapshot!.revisions.find(item => item.id === page.headRevisionId)!
        expect(revision.blocks.some(block => block.type === 'reference')).toBe(true)
        expect(state.documentDrafts[parentId]).toBeUndefined()
      })
      const child = store.getSnapshot().snapshot!.pages.find(page => page.parentId === parentId)!
      expect(child.title).toBe('Child notes')
      expect(store.getSnapshot().pageId).toBe(parentId)
      fireEvent.click(await screen.findByRole('button', { name: zh['nav.open'] }))
      await waitFor(() => { expect(store.getSnapshot().pageId).toBe(child.id) })
      menuView.unmount()
      documentView.unmount()
    } finally { await host.dispose() }
  })
})


it('manages one task across the Space task views while its document retains only content', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Nested work')
    await store.saveAgent({ name: 'Researcher', duty: '', instructions: '', modelId: 'provider/model', avatar: { kind: 'emoji', value: '🔬' } })
    const agent = store.getSnapshot().snapshot!.agents[0]!
    await store.createPage('task', 'Parent task')
    const parentId = store.getSnapshot().pageId!
    const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory requested') }}
      pickDirectory={async () => { throw new Error('No directory requested') }} loadPermissionPresets={host.loadPermissionPresets}
      actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    expect(screen.queryByRole('table')).toBeNull()
    act(() => { store.navigate('tasks') })
    const work = within(screen.getByRole('region', { name: zh['home.assigned'] }))
    fireEvent.click(screen.getAllByRole('button', { name: zh['database.row'] })[0]!)
    const title = await screen.findByRole('textbox', { name: translate('db.renameRow', { title: zh['database.untitled'] }) })
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'Review record' } })
    fireEvent.blur(title)
    await waitFor(() => { expect(store.getSnapshot().snapshot!.pages.some(page => page.title === 'Review record')).toBe(true) })
    const record = store.getSnapshot().snapshot!.pages.find(page => page.title === 'Review record')!
    expect(record.parentId).toBeNull()
    expect(store.getSnapshot().pageId).toBe(parentId)
    fireEvent.click(within(title.closest('tr')!).getByRole('button', { name: zh['task.assignee'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: agent.name }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.pages.find(page => page.id === record.id)?.assigneeAgentId).toBe(agent.id) })
    expect(screen.getByText('🔬')).toBeTruthy()
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: zh['view.gallery'] }))
    expect(work.getByRole('button', { name: record.title })).toBeTruthy()
    expect(work.getByText(agent.name)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['database.filter'] }))
    fireEvent.click(screen.getAllByRole('button', { name: zh['database.filter'] })[1]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['task.assignee'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['db.equals'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['agent.unassigned'] }))
    expect(work.queryByRole('button', { name: record.title })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['db.equals'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: agent.name }))
    expect(work.getByRole('button', { name: record.title })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: zh['database.filter'] })[0]!)
    fireEvent.click(screen.getByRole('tab', { name: zh['view.table'] }))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: translate('db.renameRow', { title: record.title }) }).value).toBe(record.title)
    // The title cell styles the first child of the title's row as the input's wrapper.
    expect(screen.getByRole('textbox', { name: translate('db.renameRow', { title: record.title }) })
      .matches('[class*="titleCell"] > div > span:first-child > input')).toBe(true)
    expect(store.getSnapshot().snapshot!.pages.filter(page => page.kind === 'task')).toHaveLength(2)
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    view.unmount()
  } finally { await host.dispose() }
})

it('keeps the agent name and avatar on its session after selecting another workspace', async () => {
  const host = await api()
  try {
    const first = await host.space.createSpace('Agent workspace')
    const other = await host.space.createSpace('Other workspace')
    const agent = await host.space.upsertAgent({ spaceId: first.id, name: 'Research partner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'emoji', value: '🔬' } })
    const sessionId = 'workspace-agent-identity' as SessionId
    await host.space.bindWorkSet({ spaceId: first.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      sessionId, purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    await host.space.stampAssignment(sessionId, agent.id, 0)
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectSpace(other.id)
    function Identity() {
      const useSpace: Parameters<typeof AgentBadge>[0]['useSpace'] = selector => selector(useSyncExternalStore(
        listener => store.subscribe(listener), () => store.getSnapshot()))
      return <><AgentBadge sessionId={sessionId} useSpace={useSpace} t={translate}
        openPage={() => { throw new Error('No navigation requested') }} />
      <TurnIdentity sessionId={sessionId} seq={10} useSpace={useSpace} /></>
    }
    render(<Identity />)
    expect(screen.getByRole('button', { name: translate('agent.badge', { name: agent.name }) })).toBeDefined()
    expect(screen.getByText('Research partner')).toBeDefined()
    expect(screen.getAllByText('🔬')).toHaveLength(2)
  } finally { await host.dispose() }
})

it('keeps one properties section and one editor through page navigation and foreground refreshes', async () => {
  const host = await api()
  try {
    const created = await host.space.createSpace('Navigation lifetime')
    const note = await host.space.createPage({ spaceId: created.id, actorId: 'owner', title: 'Field notes',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'First body' })
    const task = await host.space.createPage({ spaceId: created.id, actorId: 'owner', title: 'Review measurements',
      kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: 'Task body' })
    const database = await host.space.createPage({ spaceId: created.id, actorId: 'owner', title: 'Measurements',
      kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: 'Database description',
      databaseDefinition: { requestId: 'navigation-database', viewName: 'Table', properties: [{ name: 'Reading', type: 'number' }] } })
    const source = await host.space.createPage({ spaceId: created.id, actorId: 'owner', title: 'analysis.js',
      kind: 'content', bodyKind: 'prose', mediaType: 'application/javascript', text: 'const reading = 12' })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectPage(note.page.id)
    const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation expected') }}
      renderFactorySlot={() => { throw new Error('No file preview expected') }}
      loadModels={async () => { throw new Error('No model catalog expected') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session expected') }}
      startChat={() => { throw new Error('No chat expected') }} />)
    for (const target of [task, database, source, note, database, task, note]) {
      const expectSingleEditor = (): void => {
        expect(view.container.querySelectorAll('[contenteditable="true"]')).toHaveLength(1)
        if (target === database) {
          expect(screen.queryByRole('region', { name: zh['page.properties'] })).toBeNull()
          expect(screen.getAllByRole('button', { name: translate('space.propertyCount', { count: 1 }) })).toHaveLength(1)
        } else {
          expect(screen.getAllByRole('region', { name: zh['page.properties'] })).toHaveLength(1)
          expect(screen.getAllByRole('button', { name: zh['property.add'] })).toHaveLength(1)
          expect(screen.queryByRole('region', { name: zh['database.title'] })).toBeNull()
        }
      }
      await act(async () => { await store.selectPage(target.page.id) })
      await waitFor(expectSingleEditor)
      await act(async () => {
        fireEvent.focus(window)
        await store.refresh()
        fireEvent.blur(window)
        fireEvent.focus(window)
        await store.refresh()
      })
      expectSingleEditor()
    }
    await act(async () => { await store.selectPage(database.page.id) })
    fireEvent.click(screen.getByRole('button', { name: translate('space.propertyCount', { count: 1 }) }))
    const schema = await screen.findByRole('dialog', { name: zh['page.properties'] })
    expect(schema.closest('[data-placement]')?.getAttribute('data-placement')).toBe('end')
    const name = within(schema).getByRole<HTMLInputElement>('textbox', { name: zh['property.name'] })
    const submit = within(schema).getByRole<HTMLButtonElement>('button', { name: zh['property.add'] })
    expect(submit.disabled).toBe(true)
    fireEvent.change(name, { target: { value: 'Calibration note' } })
    fireEvent.click(submit)
    await within(schema).findByText('Calibration note')
    expect(store.getSnapshot().snapshot?.databases.find(item => item.pageId === database.page.id)?.properties)
      .toContainEqual(expect.objectContaining({ name: 'Calibration note', type: 'text' }))
    await waitFor(() => { expect(name.value).toBe('') })
    view.unmount()
    expect(view.container.children).toHaveLength(0)
  } finally { await host.dispose() }
}, 30_000)

it('searches page bodies and opens a distinct Home with real recent-page navigation', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Search collection')
    await store.createPage('content', 'Reading page')
    const parentId = store.getSnapshot().pageId!
    await store.saveDocument(parentId, 'Keep this editor', [{ id: 'text', type: 'paragraph', text: 'Keep this editor' }])
    const childId = await store.createLinkedPage(parentId, 'Hidden match', randomUUID())
    expect(childId).not.toBeNull()
    await store.saveDocument(childId!, 'A unique telescope observation', [
      { id: 'result', type: 'paragraph', text: 'A unique telescope observation' },
    ])
    await store.selectPage(parentId)
    const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No file preview requested') }}
      loadModels={async () => { throw new Error('No models requested') }}
      openPage={(id) => { void store.selectPage(id) }}
      openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    const editor = await screen.findByRole('textbox', { name: zh['body.placeholder'] })
    act(() => { store.navigate('search') })
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'telescope' } })
    const result = await within(dialog).findByRole('button', { name: /Hidden match/ })
    expect(result.querySelector('svg')).not.toBeNull()
    expect(result.textContent).toContain('Reading page')
    fireEvent.keyDown(within(dialog).getByRole('textbox'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(screen.getByRole('textbox', { name: zh['body.placeholder'] })).toBe(editor)
    act(() => { store.navigate('home') })
    expect(screen.queryByRole('textbox', { name: zh['body.placeholder'] })).toBeNull()
    expect(screen.getByRole('region', { name: zh['space.homeQuick'] })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: zh['space.searchAll'] }), { target: { value: 'reading' } })
    expect(screen.queryByRole('button', { name: /Hidden match/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Reading page/ }))
    await screen.findByRole('textbox', { name: zh['body.placeholder'] })
    expect(store.getSnapshot().pageId).toBe(parentId)
    view.unmount()
  } finally { await host.dispose() }
})

it('blocks record execution while a property conflict or a title draft remains unresolved', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Execution drafts')
    await store.createPage('content', 'Record')
    const pageId = store.getSnapshot().pageId!
    await store.savePageProperty({ pageId, scope: 'page', name: 'Result', type: 'text', expectedRevision: 0 })
    const propertyId = store.getSnapshot().snapshot!.pageMeta.find(item => item.pageId === pageId)!.properties[0]!.id
    expect((await host.api.setProperty({ pageId, propertyId, text: 'External edit', expectedText: null,
      actorId: store.getSnapshot().actorId ?? 'owner' })).ok).toBe(true)
    expect(await store.setCell(pageId, propertyId, 'Local edit', null)).toBe(false)
    expect(await store.prepareRecordRun(pageId)).toBe(false)
    expect(store.getSnapshot().confirmation).toBeNull()
    expect(store.getSnapshot().snapshot!.previews).toHaveLength(0)
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    await store.refresh()
    function RetainedFields() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      return <SpacePageAttributes page={state.snapshot!.pages.find(page => page.id === pageId)!}
        snapshot={state.snapshot!} actions={createSpaceActions(store)} avatars={state.avatars}
        cellDrafts={state.cellDrafts} t={translate} onOpen={() => { throw new Error('No navigation requested') }} />
    }
    const restored = render(<RetainedFields />)
    const retainedInput = screen.getByRole('textbox', { name: 'Result' })
    expect((retainedInput as HTMLInputElement).value).toBe('Local edit')
    fireEvent.keyDown(retainedInput, { key: 'Escape' })
    expect(store.getSnapshot().cellDrafts[pageId]?.[propertyId]).toBeUndefined()
    expect((retainedInput as HTMLInputElement).value).toBe('External edit')
    restored.unmount()
    store.updateTitleDraft(pageId, 'Uncommitted title', 'Record')
    expect(await store.prepareRecordRun(pageId)).toBe(false)
    expect(store.getSnapshot().snapshot!.previews).toHaveLength(0)
    expect(await store.renamePage(pageId, 'Uncommitted title', 'Record')).toBe(true)
    expect(store.getSnapshot().titleDrafts[pageId]).toBeUndefined()
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    const saved = await host.api.readBody({ pageId })
    expect(saved.ok).toBe(true)
  } finally { await host.dispose() }
})

it('drops a prepared approval when the signed-in person changes before confirmation', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Approval source')
    const sourceId = store.getSnapshot().spaceId!
    await store.createPage('content', 'Private work')
    await store.invite('Reviewer', 'local-regression-password', 'member')
    await store.createSpace('Approval destination')
    const destinationId = store.getSnapshot().spaceId!
    await store.selectSpace(sourceId)
    await store.copyAcross(destinationId, null)
    expect(store.getSnapshot().confirmation?.kind).toBe('copy')
    await store.login('Reviewer', 'local-regression-password')
    expect(store.getSnapshot().memberName).toBe('Reviewer')
    expect(store.getSnapshot().confirmation).toBeNull()
    await store.confirmOperation()
    const destination = await host.api.snapshot({ spaceId: destinationId })
    expect(destination.ok && destination.value.pages).toEqual([])
  } finally { await host.dispose() }
})

it('retains conflicting task instructions across navigation and blocks execution until explicitly restored', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Task agreement drafts')
    await store.createPage('task', 'Original task')
    await store.saveAgreement({ objective: 'Original instruction' })
    const pageId = store.getSnapshot().pageId!
    const original = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
    const view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    expect(screen.queryByRole('textbox', { name: zh['task.objective'] })).toBeNull()
    act(() => { store.navigate('tasks') })
    const input = screen.getByRole('textbox', { name: zh['task.objective'] })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Local task instruction' } })
    const external = await host.api.saveTask({ pageId, expectedRevision: original.revision,
      objective: 'Updated external instruction', acceptanceCriteria: 'Check external sources' })
    expect(external.ok).toBe(true)
    await act(async () => { await store.refresh() })
    expect((input as HTMLTextAreaElement).value).toBe('Local task instruction')
    fireEvent.blur(input)
    await waitFor(() => { expect(store.getSnapshot().agreementDrafts[pageId]?.status).toBe('error') })
    expect(store.getSnapshot().agreementDrafts[pageId]?.request.expectedRevision).toBe(original.revision)
    expect(await screen.findByText(zh['task.agreementConflict'], { exact: false })).toBeTruthy()
    expect(await store.prepareRecordRun(pageId)).toBe(false)
    expect(store.getSnapshot().confirmation).toBeNull()
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    await act(async () => {
      await store.createPage('content', 'Another page')
      await store.selectPage(pageId)
    })
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: zh['task.objective'] }).value)
      .toBe('Local task instruction')
    fireEvent.click(screen.getByRole('button', { name: zh['editor.retry'] }))
    await waitFor(() => { expect(store.getSnapshot().agreementDrafts[pageId]?.status).toBe('error') })
    expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)?.objective)
      .toBe('Updated external instruction')
    fireEvent.click(screen.getByRole('button', { name: zh['editor.restoreServer'] }))
    await waitFor(() => {
      expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined()
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: zh['task.objective'] }).value)
        .toBe('Updated external instruction')
    })
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: zh['task.criteria'] }).value)
      .toBe('Check external sources')
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    view.unmount()
  } finally { await host.dispose() }
})

it('changes a task status from its own menu and asks for a cancellation reason', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Task states')
    await store.createPage('task', 'Review sources')
    const pageId = store.getSnapshot().pageId!
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation expected') }}
      renderFactorySlot={() => { throw new Error('No preview expected') }}
      loadModels={async () => { throw new Error('No model catalog expected') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session expected') }}
      startChat={() => { throw new Error('No chat expected') }} />)
    expect(screen.queryByRole('button', { name: zh['property.type.status'] })).toBeNull()
    act(() => { store.navigate('tasks') })
    fireEvent.click(screen.getByRole('button', { name: zh['property.type.status'] }))
    expect(screen.queryByRole('dialog', { name: zh['task.details'] })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['status.queued'] }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.pages.find(page => page.id === pageId)?.status).toBe('queued') })
    fireEvent.click(screen.getByRole('button', { name: zh['property.type.status'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['status.cancelled'] }))
    const dialog = within(await screen.findByRole('dialog', { name: zh['task.cancelAction'] }))
    expect(dialog.getByRole('button', { name: zh['task.cancelAction'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(dialog.getByRole('textbox', { name: zh['task.cancel'] }), { target: { value: 'Sources are no longer needed' } })
    fireEvent.click(dialog.getByRole('button', { name: zh['task.cancelAction'] }))
    await waitFor(() => { expect(store.getSnapshot().snapshot!.pages.find(page => page.id === pageId)?.status).toBe('cancelled') })
    expect(store.getSnapshot().snapshot!.taskMeta.find(meta => meta.pageId === pageId)?.cancelReason).toBe('Sources are no longer needed')
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: zh['task.cancelAction'] })).toBeNull() })
  } finally { await host.dispose() }
})

it('serializes agent field patches and leaves navigation unchanged when their acknowledgements arrive', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Agent save order')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: 'Keep evidence.',
      modelId: 'provider/model', avatar: { kind: 'emoji', value: '🔬' } })
    const agent = store.getSnapshot().snapshot!.agents[0]!
    await store.createPage('content', 'Other page')
    const destination = store.getSnapshot().pageId!
    await store.selectPage(agent.pageId)
    const first = store.saveAgent({ agentId: agent.id, duty: 'Updated duty' })
    const second = store.saveAgent({ agentId: agent.id, toolPreset: 'danger-full-access', mayOwnTasks: false })
    const third = store.saveAgent({ agentId: agent.id, avatar: { kind: 'emoji', value: '📚' } })
    await store.selectPage(destination)
    expect(await Promise.all([first, second, third])).toEqual([true, true, true])
    expect(store.getSnapshot().pageId).toBe(destination)
    const saved = store.getSnapshot().snapshot!.agents.find(item => item.id === agent.id)!
    expect(saved.duty).toBe('Updated duty')
    expect(saved.toolPreset).toBe('danger-full-access')
    expect(saved.mayOwnTasks).toBe(false)
    expect(saved.avatar).toEqual({ kind: 'emoji', value: '📚' })
    expect(saved.instructions).toBe('Keep evidence.')
    expect(saved.name).toBe('Researcher')
  } finally { await host.dispose() }
})

it('does not merge a rejected agent patch into the next saved fields', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Rejected agent edit')
    await store.saveAgent({ name: 'First', duty: 'Original duty', instructions: 'Keep evidence.',
      modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const agent = store.getSnapshot().snapshot!.agents[0]!
    await store.saveAgent({ name: 'Second', duty: '', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const rejected = store.saveAgent({ agentId: agent.id, name: 'Second', expectedName: 'First', duty: 'Rejected duty' })
    const accepted = store.saveAgent({ agentId: agent.id, mayOwnTasks: false })
    expect(await rejected).toBe(false)
    expect(await accepted).toBe(true)
    const saved = store.getSnapshot().snapshot!.agents.find(item => item.id === agent.id)!
    expect(saved.name).toBe('First')
    expect(saved.duty).toBe('Original duty')
    expect(saved.mayOwnTasks).toBe(false)
  } finally { await host.dispose() }
})

it('restores the visible agent switch when the host rejects its settings update', async () => {
  const host = await api()
  const catalogContext = new Context()
  await catalogContext.plugin(LlmRuntime)
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Agent setting conflict')
    await store.saveAgent({ name: 'Original agent', duty: '', instructions: '', modelId: 'provider/model',
      avatar: { kind: 'monogram' } })
    const agent = store.getSnapshot().snapshot!.agents[0]!
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }} pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets} actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      loadModels={() => buildModelCatalog(catalogContext, { provider: 'provider', model: 'model' })}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    fireEvent.click(screen.getByRole('tab', { name: zh['agent.settings'] }))
    const owner = screen.getByRole('switch', { name: zh['agent.owner'] })
    expect(owner.getAttribute('aria-checked')).toBe('true')
    expect((await host.api.upsertAgent({ actorId: 'owner', ...agent, agentId: agent.id, expectedName: agent.name, name: 'Renamed elsewhere' })).ok)
      .toBe(true)
    fireEvent.click(owner)
    await waitFor(() => { expect(store.getSnapshot().error).toContain('agent name changed') })
    await waitFor(() => { expect(owner.getAttribute('aria-checked')).toBe('true') })
    const persisted = await host.api.snapshot({ spaceId: agent.spaceId, actorId: 'owner' })
    if (!persisted.ok) throw new Error(persisted.error.message)
    expect(persisted.value.agents.find(item => item.id === agent.id)?.mayOwnTasks).toBe(true)
  } finally { await catalogContext.fiber.dispose(); await host.dispose() }
})

it('restores an unconfirmed document only when its original person returns', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Draft identity')
    await store.createPage('content', 'Shared notes')
    const pageId = store.getSnapshot().pageId!
    await store.invite('Editor', 'local-regression-password', 'admin')
    const settings = store.getSnapshot().snapshot!.space.settings
    await store.saveSettings({ confirm: { ...settings.confirm, edit: 'confirm' } })
    expect(await store.saveDocument(pageId, 'Retain these notes', [])).toBe(false)
    expect(store.getSnapshot().documentDrafts[pageId]?.status).toBe('confirmation')
    await store.login('Editor', 'local-regression-password')
    expect(store.getSnapshot().confirmation).toBeNull()
    expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
    store.signOut()
    await waitFor(() => { expect(store.getSnapshot().status).toBe('ready') })
    expect(store.getSnapshot().documentDrafts[pageId]).toMatchObject({ text: 'Retain these notes', status: 'error' })
    expect(await store.retryDocument(pageId)).toBe(false)
    expect(store.getSnapshot().confirmation?.kind).toBe('edit')
    await store.confirmOperation()
    expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
    expect(await host.api.readBody({ pageId })).toMatchObject({ ok: true, value: { text: 'Retain these notes' } })
  } finally { await host.dispose() }
})

it('requires an explicit conversation choice before reviewing execution, including after reopening the composer', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Explicit conversation')
    await store.saveAgent({ name: 'Researcher', duty: '', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const agent = store.getSnapshot().snapshot!.agents[0]!
    await store.createPage('task', 'Check a measurement')
    const pageId = store.getSnapshot().pageId!
    await store.assign(pageId, agent.id)
    await store.saveAgreement({ objective: 'Check the selected measurement source.' })
    const root = await host.space.createPage({ spaceId: store.getSnapshot().spaceId!, title: 'Separate execution destination',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await store.refresh()
    await store.prepareRecordRun(pageId)
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory requested') }}
      pickDirectory={async () => { throw new Error('No directory requested') }} loadPermissionPresets={host.loadPermissionPresets}
      actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    const composer = within(screen.getByRole('dialog', { name: zh['execution.compose'] }))
    expect(composer.getByRole('button', { name: zh['execution.review'] }).hasAttribute('disabled')).toBe(true)
    expect(composer.getByText(zh['execution.chooseSession'])).toBeTruthy()
    fireEvent.click(composer.getByRole('button', { name: zh['execution.root'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: root.page.title }))
    expect(composer.getByRole('button', { name: zh['execution.root'] }).textContent).toContain(root.page.title)
    expect(host.space.getPage(pageId)?.parentId).toBeNull()
    // This real fixture intentionally has no Session runtime; its catalog failure must stay visible.
    await screen.findByText('conversation choices require the session runtime', { exact: false })
    expect(composer.getByRole('button', { name: zh['execution.review'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(composer.getByRole('button', { name: zh['execution.session'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['execution.newSession'] }))
    expect(composer.getByRole('button', { name: zh['execution.review'] }).hasAttribute('disabled')).toBe(false)
    fireEvent.change(composer.getByRole('textbox', { name: zh['execution.instruction'] }), { target: { value: 'Check both sources.' } })
    expect(composer.getByText(zh['execution.newSession'])).toBeTruthy()
    fireEvent.click(composer.getByText(zh['confirm.cancel']))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: zh['execution.compose'] })).toBeNull() })
    await act(async () => { await store.prepareRecordRun(pageId) })
    const reopened = within(screen.getByRole('dialog', { name: zh['execution.compose'] }))
    expect(reopened.getByRole('button', { name: zh['execution.review'] }).hasAttribute('disabled')).toBe(true)
    expect(store.getSnapshot().snapshot!.runs).toHaveLength(0)
    expect(store.getSnapshot().snapshot!.previews).toHaveLength(0)
  } finally { await host.dispose() }
})

it('targets Home task mutations by record identity while another document remains selected', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Managed tasks')
    await store.createPage('task', 'Managed task')
    const taskId = store.getSnapshot().pageId!
    await store.createPage('content', 'Reading document')
    const documentId = store.getSnapshot().pageId!
    await store.setDue('2026-11-01T00:00:00.000Z', taskId)
    await store.addPlanItem('Check result', 2, null, taskId)
    expect(await store.cancel('Duplicate request', taskId)).toBe(true)
    const snapshot = store.getSnapshot().snapshot!
    expect(snapshot.pages.find(page => page.id === taskId)).toMatchObject({ status: 'cancelled', dueAt: '2026-11-01T00:00:00.000Z' })
    expect(snapshot.pages.find(page => page.id === documentId)).toMatchObject({ status: null, dueAt: null, kind: 'content' })
    expect(snapshot.planItems).toHaveLength(1)
    expect(snapshot.planItems[0]).toMatchObject({ taskPageId: taskId, title: 'Check result', weight: 2 })
    expect(store.getSnapshot().pageId).toBe(documentId)
  } finally { await host.dispose() }
})

it('keeps accepted and closed attempt history separate from the task current status', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Task outcomes')
    const agent = await host.space.upsertAgent({ spaceId: store.getSnapshot().spaceId!, name: 'Result reviewer',
      duty: 'Review measured results', instructions: 'Check the measured result against its source.', modelId: 'test/model',
      toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    await store.createPage('task', 'Review the result')
    const taskId = store.getSnapshot().pageId!
    await host.space.transitionTask(taskId, 'queued', 'owner')
    const first = await host.space.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id,
      readablePageIds: [], toolPreset: 'workspace-write', instruction: 'Review the measured result.' })
    await host.space.submitRun(first.run.id)
    await store.refresh()
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory requested') }}
      pickDirectory={async () => { throw new Error('No directory requested') }} loadPermissionPresets={host.loadPermissionPresets}
      actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    act(() => { store.navigate('tasks') })
    const history = () => within(screen.getByRole('region', { name: zh['run.history'] }))
    expect(history().getByText(zh['agent.workspace.phase.submitted'])).toBeTruthy()
    await act(async () => {
      await host.space.acceptRun(first.run.id, 'owner', 'Measurements match the source.')
      await store.refresh()
    })
    const accepted = store.getSnapshot().snapshot!
    expect(accepted.pages.find(page => page.id === taskId)?.status).toBe('done')
    // The durable submission label stays unchanged; the rendered outcome must use its acceptance.
    expect(accepted.runs.find(run => run.id === first.run.id)).toMatchObject({ phase: 'submitted', stageLabel: null })
    expect(history().getByText(zh['run.accepted'])).toBeTruthy()
    expect(history().queryByText(zh['agent.workspace.phase.submitted'])).toBeNull()
    expect(history().queryByText('待验收')).toBeNull()
    await act(async () => {
      await host.space.reopenTask(taskId, 'Check another measurement.')
      const second = await host.space.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id,
        readablePageIds: [], toolPreset: 'workspace-write', instruction: 'Check the second measurement.' })
      await host.space.submitRun(second.run.id)
      await host.space.reworkTask(taskId, 'owner')
      await host.space.transitionTask(taskId, 'queued', 'owner')
      const third = await host.space.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id,
        readablePageIds: [], toolPreset: 'workspace-write', instruction: 'Correct the measurement.' })
      await host.space.submitRun(third.run.id)
      await store.refresh()
    })
    expect(store.getSnapshot().snapshot!.pages.find(page => page.id === taskId)?.status).toBe('review')
    expect(history().getByText(zh['run.accepted'])).toBeTruthy()
    expect(history().getByText(zh['run.closedWithoutAcceptance'])).toBeTruthy()
    expect(history().getAllByText(zh['agent.workspace.phase.submitted'])).toHaveLength(1)
  } finally { await host.dispose() }
})

it('saves acceptance criteria focused before the preceding objective write finishes', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Continuous task editing')
    await store.createPage('task', 'Review measurements')
    await store.saveAgreement({ objective: 'Original objective', acceptanceCriteria: 'Original criteria' })
    const pageId = store.getSnapshot().pageId!
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No independent review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({
        actorId: store.getSnapshot().actorId ?? 'owner', reference,
      })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
      openContentReference={async () => { throw new Error('No content reference navigation requested') }} loadDirectories={async () => { throw new Error('No directory catalog requested') }}
      pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets}
      actions={createSpaceActions(store)} t={translate}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      renderSlot={() => { throw new Error('No conversation requested') }}
      renderFactorySlot={() => { throw new Error('No preview requested') }}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session requested') }}
      startChat={() => { throw new Error('No chat requested') }} />)
    act(() => { store.navigate('tasks') })
    const objective = screen.getByRole('textbox', { name: zh['task.objective'] })
    const criteria = screen.getByRole('textbox', { name: zh['task.criteria'] })
    fireEvent.focus(objective)
    fireEvent.change(objective, { target: { value: 'Measure the selected source' } })
    fireEvent.blur(objective)
    expect(store.getSnapshot().agreementDrafts[pageId]?.status).toBe('saving')
    fireEvent.focus(criteria)
    fireEvent.change(criteria, { target: { value: 'Include units and uncertainty' } })
    await waitFor(() => { expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined() })
    expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)?.objective)
      .toBe('Measure the selected source')
    fireEvent.blur(criteria)
    await waitFor(() => { expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined() })
    expect(store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId))
      .toMatchObject({ objective: 'Measure the selected source', acceptanceCriteria: 'Include units and uncertainty' })
    expect(screen.queryByRole('alert')).toBeNull()
  } finally { await host.dispose() }
})

function renderPage(host: Awaited<ReturnType<typeof api>>, store: SpaceScreenStore,
  claimDock: (requestClose: () => boolean) => (() => void) | undefined = () => () => {}) {
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  return render(<SpacePage claimDock={claimDock} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
    useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
    requestNativeReview={unexpected} controlNativeProject={unexpected} openTeamCollaboration={unexpected}
    resolveContentReference={unexpected} loadContentReferences={unexpected} openGraphDataReference={unexpected}
    openContentReference={unexpected} loadDirectories={unexpected} pickDirectory={unexpected}
    loadPermissionPresets={host.loadPermissionPresets} loadModels={unexpected}
    actions={createSpaceActions(store)} t={translate} useViewRendererKinds={selector => selector([])}
    useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
    renderSlot={() => { throw new Error('No conversation expected') }}
    renderFactorySlot={() => { throw new Error('No preview expected') }}
    openPage={() => {}} openSession={() => { throw new Error('No session expected') }}
    startChat={() => { throw new Error('No chat expected') }} />)
}

it.each([false, true])('keeps the Undo offer after the only Space is deleted (restore refused: %s)', async (refused) => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(refused ? { ...host.api, restoreDeletedSpace: async () => ({ ok: false,
      error: new RemoteError('space/forbidden', 'Restore refused', {}) }) } : host.api)
    await store.createSpace('Only Space')
    const spaceId = store.getSnapshot().spaceId!
    renderPage(host, store)
    act(() => { store.navigate('settings') })
    fireEvent.keyDown(await screen.findByRole('tab', { name: zh['space.general'] }), { key: 'End' })
    fireEvent.click(screen.getByRole('button', { name: zh['space.deleteAction'] }))
    const modal = screen.getByRole('dialog', { name: translate('space.deleteConfirm', { name: 'Only Space' }) })
    fireEvent.change(within(modal).getByRole('textbox'), { target: { value: 'Only Space' } })
    fireEvent.click(within(modal).getByRole('button', { name: zh['space.deleteAction'] }))
    await waitFor(() => { expect(store.getSnapshot().spaces).toEqual([]) })
    await screen.findByLabelText(zh['space.name'])
    fireEvent.click(await screen.findByRole('button', { name: zh['space.undo'] }))
    if (refused) {
      await screen.findByText(zh['space.actionError'])
      expect(host.space.getSpace(spaceId)?.deleted).not.toBeNull()
    } else {
      await waitFor(() => { expect(store.getSnapshot().spaces.map(space => space.id)).toEqual([spaceId]) })
      expect(host.space.getSpace(spaceId)?.deleted).toBeNull()
    }
  } finally { await host.dispose() }
})

it('withdraws the Undo offer once its toast fades', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Fading Space')
    renderPage(host, store)
    act(() => { store.navigate('settings') })
    fireEvent.keyDown(await screen.findByRole('tab', { name: zh['space.general'] }), { key: 'End' })
    fireEvent.click(screen.getByRole('button', { name: zh['space.deleteAction'] }))
    const modal = screen.getByRole('dialog', { name: translate('space.deleteConfirm', { name: 'Fading Space' }) })
    fireEvent.change(within(modal).getByRole('textbox'), { target: { value: 'Fading Space' } })
    const fades: (() => void)[] = []
    const realSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((handler: () => void, delay?: number) => {
      if (delay !== undefined && delay >= 6000) fades.push(handler)
      return realSetTimeout(handler, delay)
    })
    fireEvent.click(within(modal).getByRole('button', { name: zh['space.deleteAction'] }))
    await screen.findByRole('button', { name: zh['space.undo'] })
    expect(fades).toHaveLength(1)
    await act(async () => { fades[0]!() })
    expect(screen.queryByRole('button', { name: zh['space.undo'] })).toBeNull()
  } finally { vi.restoreAllMocks(); await host.dispose() }
})

it('withdraws the Undo offer as soon as another Space lifecycle action starts', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Kept Space')
    await store.createSpace('Shelved Space')
    renderPage(host, store)
    act(() => { store.navigate('settings') })
    fireEvent.click(await screen.findByRole('button', { name: zh['space.archiveAction'] }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: zh['space.archiveAction'] }))
    await screen.findByRole('button', { name: zh['space.undo'] })
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(`^${zh['space.archivedSpaces']}`) }))
    fireEvent.click(screen.getByRole('button', { name: zh.restore }))
    expect(screen.queryByRole('button', { name: zh['space.undo'] })).toBeNull()
  } finally { await host.dispose() }
})

it.each(['granted', 'refused'] as const)('hides the inline discussion when the right side is %s to another panel', async (claim) => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Right side')
    await store.createPage('content', 'Notes')
    const requests: (() => boolean)[] = []
    const release = vi.fn()
    renderPage(host, store, (requestClose) => {
      requests.push(requestClose)
      return claim === 'granted' ? release : undefined
    })
    act(() => { store.navigate('page') })
    fireEvent.click((await screen.findAllByRole('button', { name: zh['comment.action'] }))[0]!)
    await waitFor(() => { expect(requests).toHaveLength(1) })
    if (claim === 'granted') {
      expect(screen.getByRole('complementary', { name: zh['comment.action'] })).toBeTruthy()
      act(() => { expect(requests[0]!()).toBe(true) })
      await waitFor(() => { expect(release).toHaveBeenCalledTimes(1) })
    }
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: zh['comment.action'] })).toBeNull() })
  } finally { await host.dispose() }
})
