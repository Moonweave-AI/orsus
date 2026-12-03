// @vitest-environment jsdom
/** Caret navigation across blocks and IME composition sync in the lab BlockEditor. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lab } from '../src/index.ts'

const mkRect = (top: number, bottom: number, height: number): DOMRect => ({
  top, bottom, left: 0, right: 10, width: 10, height, x: 0, y: top, toJSON: () => ({}),
})

beforeEach(() => {
  vi.stubGlobal('CSS', {})
  Range.prototype.getBoundingClientRect = () => mkRect(10, 26, 16)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  getSelection()?.removeAllRanges()
})

function textOf(blockId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-be-row][data-id="${blockId}"] [data-be-text]`)
  if (!el) throw new Error(`Missing block ${blockId}`)
  return el
}

function setCaret(blockId: string, offset: number): void {
  const el = textOf(blockId)
  const range = document.createRange()
  const node = el.firstChild
  if (node?.nodeType === Node.TEXT_NODE) range.setStart(node, Math.min(offset, node.textContent?.length ?? 0))
  else range.setStart(el, 0)
  range.collapse(true)
  const sel = getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
}

function renderEditor(initial: lab.Block[], onChange?: (blocks: lab.Block[]) => void): HTMLElement {
  function Host() {
    const [blocks, setBlocks] = useState(initial)
    return <lab.BlockEditor value={blocks} onChange={(next) => { setBlocks(next); onChange?.(next) }} />
  }
  render(<Host />)
  return screen.getByRole('textbox', { name: lab.en.document })
}

const prose: lab.Block[] = [
  { id: 'a', type: 'p', text: 'Alpha' },
  { id: 'd', type: 'divider', text: '' },
  { id: 'b', type: 'p', text: 'Beta' },
]

describe('lab BlockEditor horizontal caret navigation', () => {
  it('moves from the start of a block to the end of the previous prose block, skipping non-prose blocks', () => {
    const editor = renderEditor(prose)
    setCaret('b', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowLeft' })).toBe(false)
  })

  it('moves from the end of a block to the start of the next prose block, skipping non-prose blocks', () => {
    const editor = renderEditor(prose)
    setCaret('a', 5)
    expect(fireEvent.keyDown(editor, { key: 'ArrowRight' })).toBe(false)
  })

  it('leaves the arrow to the browser at the document edges and inside a block', () => {
    const editor = renderEditor(prose)
    setCaret('a', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowLeft' })).toBe(true)
    setCaret('b', 4)
    expect(fireEvent.keyDown(editor, { key: 'ArrowRight' })).toBe(true)
    setCaret('a', 2)
    expect(fireEvent.keyDown(editor, { key: 'ArrowLeft' })).toBe(true)
    expect(fireEvent.keyDown(editor, { key: 'ArrowRight' })).toBe(true)
    setCaret('a', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowLeft', shiftKey: true })).toBe(true)
  })
})

describe('lab BlockEditor vertical caret navigation', () => {
  const lines: lab.Block[] = [
    { id: 'a', type: 'p', text: 'one\ntwo' },
    { id: 'b', type: 'p', text: 'three\nfour' },
  ]

  it('uses line breaks in the text when the block has no layout', () => {
    const editor = renderEditor(lines)
    setCaret('b', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(false)
    setCaret('b', 7)
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(true)
    setCaret('a', 5)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(false)
    setCaret('a', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(true)
  })

  it('does not leave the first or last block upward or downward', () => {
    const editor = renderEditor(lines)
    setCaret('a', 0)
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(true)
    setCaret('b', 10)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(true)
  })

  it('uses the caret rectangle against the block rectangle when the block has layout', () => {
    const editor = renderEditor(lines)
    const block = textOf('b')
    block.getBoundingClientRect = () => mkRect(0, 100, 100)
    setCaret('b', 2)
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(false)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(true)
    block.getBoundingClientRect = () => mkRect(0, 30, 30)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(true)
    const first = textOf('a')
    first.getBoundingClientRect = () => mkRect(0, 30, 30)
    setCaret('a', 2)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(false)
  })
})

describe('lab BlockEditor arrows with unusable selections', () => {
  it('leaves arrows to the browser for a range selection or a row that is not a known block', () => {
    const editor = renderEditor(prose)
    const range = document.createRange()
    range.selectNodeContents(textOf('a'))
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    for (const key of ['ArrowLeft', 'ArrowUp']) expect(fireEvent.keyDown(editor, { key })).toBe(true)
    setCaret('b', 0)
    document.querySelector('[data-be-row][data-id="b"]')?.setAttribute('data-id', 'ghost')
    setCaret('ghost', 0)
    for (const key of ['ArrowLeft', 'ArrowUp']) expect(fireEvent.keyDown(editor, { key })).toBe(true)
  })
})

describe('lab BlockEditor IME composition', () => {
  it('syncs the block text once composition ends', () => {
    const changes: lab.Block[][] = []
    renderEditor([{ id: 'a', type: 'p', text: 'x' }], (next) => { changes.push(next) })
    const block = textOf('a')
    setCaret('a', 1)
    fireEvent.compositionStart(block)
    block.textContent = 'composed'
    setCaret('a', 1)
    fireEvent.compositionEnd(block)
    expect(changes.at(-1)?.[0]?.text).toBe('composed')
  })

  it('ignores composition that ends inside a special block', () => {
    const changes: lab.Block[][] = []
    function Host() {
      const [blocks, setBlocks] = useState<lab.Block[]>([{ id: 's', type: 'custom', text: '' }])
      return (
        <lab.BlockEditor
          value={blocks}
          onChange={(next) => { setBlocks(next); changes.push(next) }}
          special={() => <input data-testid="inner" />}
        />
      )
    }
    render(<Host />)
    fireEvent.compositionEnd(screen.getByTestId('inner'))
    expect(changes).toEqual([])
  })
})
