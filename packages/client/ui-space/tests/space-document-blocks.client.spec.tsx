// @vitest-environment jsdom
import { useState } from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SpaceDocumentBlock } from '../src/client/SpaceDocumentBlocks.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

describe('synced block sources', () => {
  it('renders the complete referenced block and changes source only after choosing a block', () => {
    const changes: SpaceBlock[] = []
    const pages = [
      { id: 'first', title: 'First source', headRevisionId: 'first-head', kind: 'content' as const },
      { id: 'second', title: 'Second source', headRevisionId: 'second-head', kind: 'content' as const },
    ]
    const revisions = [
      { id: 'first-head', blocks: [{ id: 'image', type: 'image' as const, uri: 'https://example.com/image.png', title: 'Source image' }] },
      { id: 'second-head', blocks: [{ id: 'heading', type: 'heading' as const, level: 2 as const, text: 'New source heading' }] },
    ]
    function Reference() {
      const [block, setBlock] = useState<SpaceBlock>({ id: 'reference', type: 'synced', sourcePageId: 'first', blockId: 'image' })
      return <SpaceDocumentBlock block={block} pages={pages} revisions={revisions} agents={[]} locked={false}
        t={key => zh[key]} onChange={(next) => { changes.push(next); setBlock(next) }}
        onOpen={() => { throw new Error('No navigation expected') }} onRun={() => { throw new Error('No run expected') }} />
    }
    render(<Reference />)
    expect(screen.getByRole('img', { name: 'Source image' }).getAttribute('src')).toBe('https://example.com/image.png')
    fireEvent.click(screen.getByRole('button', { name: zh['block.sourcePage'] }))
    fireEvent.change(screen.getByRole('textbox', { name: zh['picker.search'] }), { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Second source' }))
    expect(changes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: zh['block.sourceBlock'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'New source heading' }))
    expect(changes).toEqual([{ id: 'reference', type: 'synced', sourcePageId: 'second', blockId: 'heading' }])
    expect(screen.getByRole('heading', { name: 'New source heading', level: 2 })).toBeTruthy()
  })

  it('terminates cyclic references while retaining source navigation', () => {
    const block = { id: 'loop', type: 'synced' as const, sourcePageId: 'page', blockId: 'loop' }
    render(<SpaceDocumentBlock block={block}
      pages={[{ id: 'page', title: 'Source', headRevisionId: 'head', kind: 'content' }]}
      revisions={[{ id: 'head', blocks: [block] }]} agents={[]} locked t={key => zh[key]}
      onChange={() => { throw new Error('Read-only source cannot write') }}
      onOpen={() => { throw new Error('No navigation expected') }} onRun={() => { throw new Error('No run expected') }} />)
    expect(screen.getAllByRole('button', { name: 'Source' }).length).toBe(2)
  })
})
