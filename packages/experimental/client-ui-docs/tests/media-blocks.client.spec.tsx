// @vitest-environment jsdom
/** Image and video blocks of a page: empty URL entry, rendered media, captions, clearing and the image lightbox. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { NotionSpecialBlock } from '../src/client/NotionBlocks.tsx'
import { en } from '../src/client/locales.ts'
import type { Block } from '../src/client/markdown.ts'
import { doc } from './store.support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function mountBlock(type: 'image' | 'video', payload: { url: string; caption: string }) {
  const block: Block = { id: 'b1', type, text: JSON.stringify(payload) }
  const onUpdateBlock = vi.fn()
  render(
    <NotionSpecialBlock
      block={block}
      blocks={[block]}
      doc={doc('plan')}
      docs={[]}
      people={[]}
      t={t}
      lang="en"
      now={0}
      commands={{} as never}
      onOpen={vi.fn()}
      onUpdateBlock={onUpdateBlock}
      onInsertAfter={vi.fn()}
    />,
  )
  return onUpdateBlock
}

describe('image block', () => {
  it('stores a pasted URL from the field, by Enter or by Apply', () => {
    const update = mountBlock('image', { url: '', caption: '' })
    const field = screen.getByLabelText(en['block.image.urlPh'])
    fireEvent.change(field, { target: { value: ' https://example.test/a.png ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: en['block.apply'] }))
    expect(update).toHaveBeenNthCalledWith(1, 'b1', JSON.stringify({ url: 'https://example.test/a.png', caption: '' }))
    expect(update).toHaveBeenNthCalledWith(2, 'b1', JSON.stringify({ url: 'https://example.test/a.png', caption: '' }))
  })

  it('shows the image with an editable caption, a clear action and a lightbox', () => {
    const update = mountBlock('image', { url: 'https://example.test/a.png', caption: 'Cap' })
    expect(screen.getByRole('img', { name: 'Cap' }).getAttribute('src')).toBe('https://example.test/a.png')
    fireEvent.change(screen.getByLabelText(en['block.captionPh']), { target: { value: 'New' } })
    expect(update).toHaveBeenCalledWith('b1', JSON.stringify({ url: 'https://example.test/a.png', caption: 'New' }))
    fireEvent.click(screen.getByRole('img', { name: 'Cap' }))
    expect(screen.getByRole('dialog', { name: 'Cap' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['block.clear'] }))
    expect(update).toHaveBeenLastCalledWith('b1', JSON.stringify({ url: '', caption: '' }))
  })
})

describe('video block', () => {
  it('stores a pasted URL from the field, by Enter or by Apply', () => {
    const update = mountBlock('video', { url: '', caption: 'c' })
    const field = screen.getByLabelText(en['block.video.urlPh'])
    fireEvent.change(field, { target: { value: ' https://example.test/v.mp4 ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: en['block.apply'] }))
    expect(update).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenLastCalledWith('b1', JSON.stringify({ url: 'https://example.test/v.mp4', caption: 'c' }))
  })

  it('embeds a hosted player or a plain video, edits the caption and clears the link', () => {
    const update = mountBlock('video', { url: 'https://youtu.be/abcdef123', caption: 'Talk' })
    expect(screen.getByTitle('Talk').getAttribute('src')).toBe('https://www.youtube.com/embed/abcdef123')
    fireEvent.change(screen.getByLabelText(en['block.captionPh']), { target: { value: 'Next' } })
    expect(update).toHaveBeenCalledWith('b1', JSON.stringify({ url: 'https://youtu.be/abcdef123', caption: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: en['block.clear'] }))
    expect(update).toHaveBeenLastCalledWith('b1', JSON.stringify({ url: '', caption: '' }))
    cleanup()
    mountBlock('video', { url: 'https://example.test/clip.mp4', caption: '' })
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://example.test/clip.mp4')
  })
})
