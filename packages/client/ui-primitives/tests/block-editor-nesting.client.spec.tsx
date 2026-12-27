// @vitest-environment jsdom
/** List numbering by depth, turn-into choices and row selection of the block editor. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kit } from '../src/index.ts'

beforeEach(() => { vi.stubGlobal('CSS', {}) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Harness({ initial, onValue }: { initial: kit.Block[]; onValue?: (value: kit.Block[]) => void }) {
  const [value, setValue] = useState(initial)
  return <kit.BlockEditor value={value} onChange={(next) => { setValue(next); onValue?.(next) }} />
}

const list: kit.Block[] = [
  { id: 'a', type: 'num', text: 'one' }, { id: 'b', type: 'num', text: 'inner', indent: 1 }, { id: 'c', type: 'num', text: 'two' },
]

describe('block editor', () => {
  it('counts each list level on its own', () => {
    const { container } = render(<Harness initial={list} />)
    const marks = [...container.querySelectorAll('[data-be-row]')].map(row => /\d+/.exec(row.textContent ?? '')?.[0])
    expect(marks).toEqual(['1', '1', '2'])
  })

  it('keeps a toggle heading title when it is turned into text', () => {
    const onValue = vi.fn()
    const { container } = render(<Harness initial={[{ id: 'a', type: 'toggle_h1', text: '{"title":"Head","body":"","open":true}' }]} onValue={onValue} />)
    expect(container.querySelector('[data-be-row]')?.parentElement).toBe(screen.getByRole('textbox', { name: kit.en.document }))
    fireEvent.click(container.querySelector('[draggable="true"]') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.turnInto }))
    expect(screen.queryByRole('menuitemradio', { name: /emoji/i })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: kit.en.kText }))
    expect(onValue).toHaveBeenLastCalledWith([expect.objectContaining({ type: 'p', text: 'Head' })])
  })

  it('selects a range with Shift on the grips and deletes it together', () => {
    const onValue = vi.fn()
    const { container } = render(<Harness initial={list} onValue={onValue} />)
    const grips = [...container.querySelectorAll<HTMLElement>('[draggable="true"]')]
    fireEvent.click(grips[0] as HTMLElement, { shiftKey: true })
    fireEvent.click(grips[1] as HTMLElement, { shiftKey: true })
    expect(container.querySelectorAll('[data-picked]')).toHaveLength(2)
    fireEvent.click(grips[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete|删除/ }))
    expect(onValue).toHaveBeenLastCalledWith([list[2]])
  })

  it('gives a script address no link', () => {
    const { container } = render(<Harness initial={[{ id: 'a', type: 'p', text: '[x](javascript:void`1`) [y](https://example.com/)' }]} />)
    expect([...container.querySelectorAll('a[data-inline-chip]')].map(link => link.getAttribute('href')))
      .toEqual([null, 'https://example.com/'])
  })

  it('pastes the text of a clipboard that also holds a picture of it, and takes a lone picture as a file', () => {
    const onFiles = vi.fn()
    const { container } = render(<kit.BlockEditor value={list} onChange={() => undefined} onFiles={onFiles} />)
    const files = [new File(['x'], 'a.png', { type: 'image/png' })]
    const text = container.querySelector('[data-be-text]') as HTMLElement
    fireEvent.paste(text, { clipboardData: { files, getData: (type: string) => (type === 'text/html' ? '<b>cell</b>' : 'cell') } })
    expect(onFiles).not.toHaveBeenCalled()
    fireEvent.paste(text, { clipboardData: { files, getData: () => '' } })
    expect(onFiles).toHaveBeenCalledOnce()
  })

  it('stands two blocks beside each other from a drop on an edge', () => {
    const make = vi.fn((moved: readonly kit.Block[], target: kit.Block): kit.Block => ({ id: 'set', type: 'columns', text: `${target.text}|${moved[0]?.text ?? ''}` }))
    const onValue = vi.fn()
    const { container } = render(<kit.BlockEditor value={[{ id: 'a', type: 'p', text: 'left' }, { id: 'b', type: 'p', text: 'right' }]}
      onChange={onValue} beside={{ label: 'Beside', make }} />)
    const [first, second] = [...container.querySelectorAll<HTMLElement>('[data-be-row]')]
    first!.getBoundingClientRect = () => new DOMRect(0, 0, 800, 30)
    const data = new Map<string, string>()
    const dataTransfer = { get types() { return [...data.keys()] }, files: [], setData: (type: string, value: string) => { data.set(type, value) }, getData: (type: string) => data.get(type) ?? '' }
    fireEvent.dragStart(second!.querySelector('[draggable="true"]')!, { dataTransfer })
    fireEvent(first!, Object.assign(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 790, clientY: 10 }), { dataTransfer }))
    expect(first!.getAttribute('data-drop')).toBe('right')
    fireEvent.drop(first!, { dataTransfer })
    expect(onValue).toHaveBeenLastCalledWith([{ id: 'set', type: 'columns', text: 'left|right' }])
  })
})
