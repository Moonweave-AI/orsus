// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { api } from './space-api.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en } from '../src/client/locales.ts'

it('downloads the selected saved page as structured Markdown through the normal page action', async () => {
  const host = await api()
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  const downloads: Blob[] = []
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => {
    downloads.push(blob)
    return 'blob:document-export'
  } })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Document export')
    await store.createPage('content', 'Structured output')
    const pageId = store.getSnapshot().pageId
    if (pageId === null) throw new Error('Expected a selected document')
    await store.saveDocument(pageId, '', [
      { id: 'title', type: 'heading', level: 2, text: 'Exported section' },
      { id: 'body', type: 'paragraph', text: 'First paragraph' },
      { id: 'body-two', type: 'paragraph', text: 'Second paragraph' },
      { id: 'list', type: 'list', ordered: false, text: 'An item' },
      { id: 'code', type: 'code', language: 'text', text: 'before\n\nafter' },
    ])
    render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={async () => { throw new Error('No review requested') }}
      controlNativeProject={async () => { throw new Error('No project execution requested') }}
      openTeamCollaboration={async () => { throw new Error('No conversation requested') }}
      resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference })}
      loadContentReferences={async () => { throw new Error('No content references requested') }}
      openGraphDataReference={async () => { throw new Error('No graph navigation requested') }}
      openContentReference={async () => { throw new Error('No reference navigation requested') }}
      loadDirectories={async () => { throw new Error('No directory catalog requested') }}
      pickDirectory={async () => { throw new Error('No folder picker requested') }}
      loadPermissionPresets={host.loadPermissionPresets} renderSlot={() => null} renderFactorySlot={() => null}
      loadModels={async () => { throw new Error('No model catalog requested') }}
      actions={createSpaceActions(store)} t={key => en[key]}
      useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      openPage={(id) => { void store.selectPage(id) }} openSession={() => {}} startChat={() => {}} />)
    const menu = screen.getAllByRole('button', { name: en['page.menu'] }).at(-1)
    if (menu === undefined) throw new Error('Expected the page menu')
    fireEvent.click(menu)
    fireEvent.click(await screen.findByRole('menuitem', { name: en['page.actions'] }))
    fireEvent.click(screen.getByRole('button', { name: en['page.export'] }))
    expect(click).toHaveBeenCalledOnce()
    const blob = downloads[0]
    if (blob === undefined) throw new Error('Expected the Markdown download')
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result)
        else reject(new Error('Expected text'))
      }
      reader.onerror = () => { reject(new Error('Unable to read the Markdown download', { cause: reader.error })) }
      reader.readAsText(blob)
    })
    expect(text).toBe('## Exported section\n\nFirst paragraph\n\nSecond paragraph\n\n- An item\n\n```text\nbefore\n\nafter\n```')
  } finally {
    await act(async () => { cleanup(); await host.dispose() })
    click.mockRestore()
    if (originalCreate === undefined) Reflect.deleteProperty(URL, 'createObjectURL')
    else Object.defineProperty(URL, 'createObjectURL', originalCreate)
    if (originalRevoke === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL')
    else Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
  }
})
