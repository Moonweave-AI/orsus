// @vitest-environment jsdom
/** Comment counts beside the text of a page, and finding a quoted text again. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { CommentCounts } from '../src/client/CommentCounts.tsx'
import { en } from '../src/client/locales.ts'
import { placeAnchor } from '../src/client/markdown.ts'

const t = makeTranslate(en)
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
})

function Page({ counts, onOpen }: { readonly counts: ReadonlyMap<string, number>; readonly onOpen: () => void }): ReactNode {
  const wrap = useRef<HTMLDivElement>(null)
  return (
    <div ref={wrap}>
      <div role="textbox">
        <div data-be-row="" data-id="b0"><div data-be-text="">Ships in December</div></div>
        <div data-be-row="" data-id="b1"><div data-be-text="" /></div>
      </div>
      <CommentCounts wrap={wrap} counts={counts} t={t} onOpen={onOpen} />
    </div>
  )
}

it('places a count after the last line of each commented block and opens the comments', () => {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) { return this.toString() === '' ? [] : [new DOMRect(10, 20, 300, 22), new DOMRect(10, 44, 120, 22)] },
  })
  const onOpen = vi.fn()
  render(<Page counts={new Map([['b0', 2], ['b1', 1], ['gone', 1]])} onOpen={onOpen} />)
  const button = screen.getByRole('button', { name: t('comments.view', { count: 2 }) })
  expect(screen.getAllByRole('button')).toEqual([button])
  expect(button.style).toMatchObject({ left: '130px', top: '45px' })
  fireEvent.click(button)
  expect(onOpen).toHaveBeenCalledOnce()
})

it('finds a quote at its place, moved in its block, or in the block that took its number', () => {
  const anchor = { block: 'b1', from: 4, to: 7, quote: '9.%' }
  const blocks = (...texts: string[]) => texts.map((text, index) => ({ id: `b${index}`, text }))
  expect(placeAnchor(blocks('a', 'The 9.% rate'), anchor)).toBe(anchor)
  expect(placeAnchor(blocks('a', '9.% then all of the 9.%'), anchor)).toEqual({ ...anchor, from: 0, to: 3 })
  expect(placeAnchor(blocks('a', 'new', 'The 9.% rate'), anchor)).toEqual({ ...anchor, block: 'b2' })
  expect(placeAnchor(blocks('a', '90%'), anchor)).toBeNull()
  expect(placeAnchor(blocks('a', 'b'), { ...anchor, block: 'gone', quote: '' })).toBeNull()
})

it('draws nothing while the editor it measures is not on the page', () => {
  render(<CommentCounts wrap={{ current: null }} counts={new Map([['b0', 1]])} t={t} onOpen={vi.fn()} />)
  expect(screen.queryByRole('button')).toBeNull()
})
