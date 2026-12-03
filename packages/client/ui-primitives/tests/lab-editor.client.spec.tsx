/* oxlint-disable typescript/no-deprecated -- exercises Editor.tsx contentEditable paths that use execCommand and caretRangeFromPoint */
// @vitest-environment jsdom
/** Coverage tests for lab InlineText, BlockEditor, marks, slash menu and block operations. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, lab } from '../src/index.ts'

const mkRect = (top: number, bottom: number, left: number, right: number, width: number, height: number): DOMRect => ({
  top, bottom, left, right, width, height, x: left, y: top, toJSON: () => ({}),
})

beforeEach(() => {
  vi.stubGlobal('CSS', {})
  Range.prototype.getBoundingClientRect = () => mkRect(10, 26, 20, 30, 10, 16)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  getSelection()?.removeAllRanges()
})

function setCaret(blockId: string, startOffset: number, endBlockId = blockId, endOffset = startOffset) {
  const startEl = document.querySelector<HTMLElement>(`[data-be-row][data-id="${blockId}"] [data-be-text]`)
  const endEl = document.querySelector<HTMLElement>(`[data-be-row][data-id="${endBlockId}"] [data-be-text]`)
  if (!startEl || !endEl) throw new Error(`Missing block ${blockId} or ${endBlockId}`)
  const range = document.createRange()
  const setPoint = (el: HTMLElement, offset: number, isStart: boolean) => {
    const textNode = el.firstChild
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      const clamped = Math.min(offset, textNode.textContent?.length ?? 0)
      if (isStart) range.setStart(textNode, clamped)
      else range.setEnd(textNode, clamped)
    } else {
      if (isStart) range.setStart(el, 0)
      else range.setEnd(el, 0)
    }
  }
  setPoint(startEl, startOffset, true)
  setPoint(endEl, endOffset, false)
  const sel = getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
  act(() => { document.dispatchEvent(new Event('selectionchange')) })
}

function fireBeforeInput(el: HTMLElement, init: { inputType: string; data?: string | null; pasteText?: string }) {
  const ev = new Event('beforeinput', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'inputType', { value: init.inputType })
  Object.defineProperty(ev, 'data', { value: init.data ?? null })
  if (init.pasteText !== undefined) {
    Object.defineProperty(ev, 'dataTransfer', { value: { getData: () => init.pasteText } })
  }
  act(() => { el.dispatchEvent(ev) })
}

describe('lab InlineText', () => {
  it('handles autoFocus, selectAll, input, commit, cancel, multiline, readOnly and paste', () => {
    const onChange = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    const execSpy = vi.fn(() => true)
    document.execCommand = execSpy

    const { rerender } = render(
      <lab.InlineText
        value="Hello"
        onChange={onChange}
        onCommit={onCommit}
        onCancel={onCancel}
        placeholder="Type..."
        autoFocus
        selectAll
      />,
    )

    const box = screen.getByRole('textbox', { name: 'Type...' })
    fireEvent.focus(box)
    box.textContent = 'World'
    fireEvent.input(box)
    expect(onChange).toHaveBeenCalledWith('World')

    // Paste strips newlines in single-line mode
    fireEvent.paste(box, { clipboardData: { getData: () => 'a\nb' } })
    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'a b')

    // Escape restores initial value and cancels
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledOnce()
    expect(box.textContent).toBe('Hello')

    // Enter blurs and commits in single-line mode; unhandled key is a no-op
    fireEvent.focus(box)
    box.textContent = 'Saved'
    fireEvent.keyDown(box, { key: 'a' })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.blur(box)
    expect(onCommit).toHaveBeenCalledWith('Saved')

    // Cover plain() fallback when contentEditable='plaintext-only' is unsupported or throws
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement')
      .mockImplementationOnce(((tag: string) => {
        const d = origCreate(tag)
        Object.defineProperty(d, 'contentEditable', { get: () => 'true', set: () => undefined })
        return d
      }) as never)
    rerender(<lab.InlineText value="Fallback1" ariaLabel="F1" />)
    vi.spyOn(document, 'createElement')
      .mockImplementationOnce(((tag: string) => {
        const d = origCreate(tag)
        Object.defineProperty(d, 'contentEditable', { set: () => { throw new Error('unsupported') } })
        return d
      }) as never)
    rerender(<lab.InlineText value="Fallback2" ariaLabel="F2" />)
    vi.restoreAllMocks()

    // Multiline mode keeps newlines on paste and does not prevent Enter; autoFocus without selectAll
    rerender(
      <lab.InlineText value="" onChange={onChange} multiline autoFocus ariaLabel="Notes" />,
    )
    const multi = screen.getByRole('textbox', { name: 'Notes' })
    fireEvent.keyDown(multi, { key: 'Enter' })
    fireEvent.paste(multi, { clipboardData: { getData: () => 'x\ny' } })
    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'x\ny')

    // Read-only mode
    rerender(<lab.InlineText value="Fixed" readOnly ariaLabel="RO" />)
    expect(screen.getByRole('textbox', { name: 'RO' }).getAttribute('contenteditable')).toBe('false')
  })
})

describe('lab BlockEditor', () => {
  const allKinds: lab.Block[] = [
    { id: 'b-p', type: 'p', text: 'Paragraph', agent: 'Atlas' },
    { id: 'b-h1', type: 'h1', text: 'H1' },
    { id: 'b-h2', type: 'h2', text: 'H2' },
    { id: 'b-h3', type: 'h3', text: 'H3' },
    { id: 'b-bul', type: 'bullet', text: 'Bullet' },
    { id: 'b-n1', type: 'num', text: 'One' },
    { id: 'b-n2', type: 'num', text: 'Two' },
    { id: 'b-todo', type: 'todo', text: 'Task', checked: false },
    { id: 'b-quo', type: 'quote', text: 'Quote' },
    { id: 'b-cal', type: 'callout', text: 'Callout' },
    { id: 'b-tog', type: 'toggle', text: 'Toggle' },
    { id: 'b-cod', type: 'code', text: 'const x = 1' },
    { id: 'b-div', type: 'divider', text: '' },
    { id: 'b-spc', type: 'custom', text: '' },
  ]

  it('renders all block kinds, toggles todo, handles gutter menu, duplicate, delete and drag reorder', () => {
    function Host({ init }: { init: lab.Block[] }) {
      const [blocks, setBlocks] = useState(init)
      return (
        <lab.BlockEditor
          value={blocks}
          onChange={setBlocks}
          special={b => <div data-testid={`spec-${b.id}`}>Special</div>}
          extraItems={[{ type: 'custom', icon: IconPlusOutlineRegular as never, labelKey: 'kText' }]}
        />
      )
    }

    render(<Host init={allKinds} />)
    expect(screen.getByTestId('spec-b-spc')).toBeTruthy()

    // Toggle todo checkbox (+ mouseDown preventDefault)
    const chk = screen.getByRole('checkbox')
    fireEvent.mouseDown(chk)
    fireEvent.click(chk)
    expect(chk.getAttribute('aria-checked')).toBe('true')

    // Gutter menu: Turn into -> Todo and H1, Duplicate, Delete
    const grips = screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })
    fireEvent.click(grips[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.turnInto }))
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.kToDo }))

    fireEvent.click(screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.turnInto }))
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.kHeading1 }))

    fireEvent.click(screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.duplicate }))

    fireEvent.click(screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.delete }))

    // Drag and drop reorder: dragOver without drag, before drop, after drop, drop without target, dragOver outside row, self drop
    const editor = screen.getByRole('textbox', { name: lab.en.document })
    const rows = document.querySelectorAll<HTMLElement>('[data-be-row]')
    const row1 = rows[1] as HTMLElement
    row1.getBoundingClientRect = () => mkRect(100, 140, 0, 200, 200, 40)

    fireEvent.dragOver(row1)
    fireEvent.drop(editor) // drag is null
    const dt = { effectAllowed: '', setData: vi.fn() }
    const grip0 = screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })[0] as HTMLElement
    fireEvent.dragStart(grip0, { dataTransfer: dt })
    fireEvent.dragOver(editor) // outside any row
    fireEvent.dragOver(row1, { clientY: 110 }) // before
    fireEvent.drop(editor) // commit before
    const freshRows = document.querySelectorAll<HTMLElement>('[data-be-row]')
    const freshRow1 = freshRows[1] as HTMLElement
    freshRow1.getBoundingClientRect = () => mkRect(100, 140, 0, 200, 200, 40)
    const freshGrip0 = screen.getAllByRole('button', { name: lab.en.dragOrOpenBlockMenu })[0] as HTMLElement
    fireEvent.dragStart(freshGrip0, { dataTransfer: dt })
    act(() => { freshRow1.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 135 })) })
    fireEvent.drop(editor) // commit after
    // Drop onto self (no-op) + dragEnd
    fireEvent.dragStart(freshGrip0, { dataTransfer: dt })
    fireEvent.dragOver(freshRows[0] as HTMLElement, { clientY: 10 })
    fireEvent.drop(editor)
    fireEvent.dragEnd(freshGrip0)

    // Delete on single-block editor resets to empty paragraph
    cleanup()
    function SingleHost() {
      const [blocks, setBlocks] = useState<lab.Block[]>([{ id: 'only', type: 'h1', text: 'Title' }])
      return <lab.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<SingleHost />)
    fireEvent.click(screen.getByRole('button', { name: lab.en.dragOrOpenBlockMenu }))
    fireEvent.click(screen.getByRole('menuitem', { name: lab.en.delete }))
    expect(document.querySelector('[data-be-row]')?.getAttribute('data-type')).toBe('p')
  })

  it('handles slash menu via initialSlashOpen, gutter +, keyboard nav, mouse choose and Escape', () => {
    Object.defineProperty(window, 'innerHeight', { value: 200, configurable: true })
    function SlashHost() {
      const [blocks, setBlocks] = useState<lab.Block[]>([{ id: 's1', type: 'p', text: 'First' }])
      return <lab.BlockEditor value={blocks} onChange={setBlocks} initialSlashOpen />
    }
    render(<SlashHost />)
    const editor = screen.getByRole('textbox', { name: lab.en.document })
    expect(screen.getByRole('listbox')).toBeTruthy()

    // ArrowDown, ArrowUp, unhandled key, mouseEnter, Tab to choose a todo block
    fireEvent.keyDown(editor, { key: 'a' })
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.keyDown(editor, { key: 'ArrowUp' })
    const opts = screen.getAllByRole('option')
    fireEvent.mouseEnter(opts[6] as HTMLElement) // To-do
    fireEvent.keyDown(editor, { key: 'Tab' })
    expect(screen.queryByRole('listbox')).toBeNull()

    // KeyDown when slash is closed
    fireEvent.keyDown(editor, { key: 'a' })

    // Open slash menu via gutter + button with large innerHeight and 0x0 caret rect fallback, type '/d' to update cur.i
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true })
    Range.prototype.getBoundingClientRect = () => mkRect(0, 0, 0, 0, 0, 0)
    const plusBtns = screen.getAllByRole('button', { name: lab.en.insertBelow })
    fireEvent.mouseDown(plusBtns[0] as HTMLElement)
    fireEvent.click(plusBtns[0] as HTMLElement)
    expect(screen.getByRole('listbox')).toBeTruthy()
    const slashRow = document.querySelectorAll<HTMLElement>('[data-be-row]')[1] as HTMLElement
    const slashText = slashRow.querySelector<HTMLElement>('[data-be-text]') as HTMLElement
    slashText.textContent = '/d'
    setCaret(slashRow.dataset['id'] as string, 2)
    fireEvent.input(editor)
    Range.prototype.getBoundingClientRect = () => mkRect(10, 26, 20, 30, 10, 16)
    fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(lab.en.kDivider) }))
    expect(document.querySelector('[data-type="divider"]')).not.toBeNull()

    // Open slash menu again, choose H1 (non-todo prose) via Enter, then open and close with Escape
    fireEvent.click(screen.getAllByRole('button', { name: lab.en.insertBelow })[0] as HTMLElement)
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.keyDown(editor, { key: 'Enter' })
    fireEvent.click(screen.getAllByRole('button', { name: lab.en.insertBelow })[0] as HTMLElement)
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()

    cleanup()
    render(<lab.BlockEditor value={[{ id: 'r1', type: 'p', text: 'RO' }]} onChange={() => undefined} readOnly initialSlashOpen />)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('handles beforeinput editing: split, markdown shortcuts, paste, cut, backward/forward delete and input', () => {
    function EditHost() {
      const [blocks, setBlocks] = useState<lab.Block[]>([
        { id: 'e1', type: 'p', text: 'Hello world' },
        { id: 'e2', type: 'bullet', text: '' },
        { id: 'e2b', type: 'todo', text: '' },
        { id: 'e2c', type: 'quote', text: '' },
        { id: 'e3', type: 'code', text: 'code line' },
        { id: 'e4', type: 'p', text: '---' },
        { id: 'e5', type: 'p', text: '```' },
        { id: 'e6', type: 'p', text: '[]' },
        { id: 'e6b', type: 'p', text: '#' },
        { id: 'e7', type: 'p', text: 'after' },
      ])
      return <lab.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<EditHost />)
    const editor = screen.getByRole('textbox', { name: lab.en.document })

    // 0. No-selection beforeinput & input + outside selection
    getSelection()?.removeAllRanges()
    fireBeforeInput(editor, { inputType: 'insertText', data: 'a' })
    fireEvent.input(editor)
    const outRange = document.createRange()
    outRange.selectNodeContents(document.body)
    getSelection()?.addRange(outRange)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    fireEvent.input(editor)

    // 1. insertParagraph on '---' -> divider + p
    setCaret('e4', 3)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    expect(document.querySelector('[data-id="e4"]')?.getAttribute('data-type')).toBe('divider')

    // 2. insertParagraph on '```' -> code block
    setCaret('e5', 3)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    expect(document.querySelector('[data-id="e5"]')?.getAttribute('data-type')).toBe('code')

    // 3. insertParagraph on code block (collapsed) -> early return
    setCaret('e3', 4)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })

    // 4. insertParagraph on empty bullet/todo/quote -> converts to p; split on p
    setCaret('e2', 0)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    expect(document.querySelector('[data-id="e2"]')?.getAttribute('data-type')).toBe('p')
    setCaret('e2b', 0)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    setCaret('e2c', 0)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })

    // 5. insertText ' ' on '[]' -> todo, '#' -> h1, non-matching ' ' & normal char 'a'
    setCaret('e6', 2)
    fireBeforeInput(editor, { inputType: 'insertText', data: ' ' })
    expect(document.querySelector('[data-id="e6"]')?.getAttribute('data-type')).toBe('todo')
    setCaret('e6b', 1)
    fireBeforeInput(editor, { inputType: 'insertText', data: ' ' })
    expect(document.querySelector('[data-id="e6b"]')?.getAttribute('data-type')).toBe('h1')
    setCaret('e7', 2)
    fireBeforeInput(editor, { inputType: 'insertText', data: ' ' })
    fireBeforeInput(editor, { inputType: 'insertText', data: 'a' })

    // 6. insertParagraph splits non-empty todo -> creates another todo; multi-line paste in todo
    const e6Text = document.querySelector<HTMLElement>('[data-id="e6"] [data-be-text]') as HTMLElement
    e6Text.textContent = 'task item'
    setCaret('e6', 9)
    fireEvent.input(editor)
    fireEvent.input(editor) // unchanged text branch
    setCaret('e6', 4)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    setCaret('e6', 2)
    fireBeforeInput(editor, { inputType: 'insertFromPaste', pasteText: 't1\nt2' })

    // 7. Paste, replacement text, cut, non-collapsed insertText/delete and split p
    setCaret('e1', 5)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    setCaret('e1', 0, 'e1', 5)
    fireBeforeInput(editor, { inputType: 'insertFromPaste', pasteText: 'Hello' })
    setCaret('e1', 0, 'e1', 2)
    fireBeforeInput(editor, { inputType: 'deleteContentBackward' })
    setCaret('e1', 0, 'e1', 1)
    fireBeforeInput(editor, { inputType: 'insertText' })
    setCaret('e1', 1)
    fireBeforeInput(editor, { inputType: 'insertReplacementText', data: 'rep' })
    setCaret('e1', 1)
    fireBeforeInput(editor, { inputType: 'insertReplacementText' })
    setCaret('e1', 2)
    fireBeforeInput(editor, { inputType: 'insertFromPaste', pasteText: 'A\nB\nC' })
    setCaret('e1', 0, 'e1', 2)
    fireBeforeInput(editor, { inputType: 'deleteByCut' })
    setCaret('e1', 0, 'e1', 1)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })

    // 8. Backward delete at offset 0 & forward delete mid-text
    setCaret('e1', 0)
    fireBeforeInput(editor, { inputType: 'deleteContentBackward' })
    setCaret('e7', 0)
    fireBeforeInput(editor, { inputType: 'deleteContentForward' })
    setCaret('e6', 0)
    fireBeforeInput(editor, { inputType: 'deleteContentBackward' })
    expect(document.querySelector('[data-id="e6"]')?.getAttribute('data-type')).toBe('p')

    // 9. Forward delete at end of block merges next block
    setCaret('e6', 4)
    fireBeforeInput(editor, { inputType: 'deleteContentForward' })

    // 10. Backward delete on p right after divider removes divider; backward delete on p after prose merges
    setCaret('e7', 0)
    fireBeforeInput(editor, { inputType: 'deleteContentBackward' })

    // Test backward delete right after a divider + place() across multiple text nodes
    cleanup()
    function DivHost() {
      const [blocks, setBlocks] = useState<lab.Block[]>([
        { id: 'd0', type: 'p', text: 'Hello' },
        { id: 'd1', type: 'divider', text: '' },
        { id: 'd2', type: 'p', text: 'below' },
      ])
      return <lab.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<DivHost />)
    const d0Text = document.querySelector<HTMLElement>('[data-id="d0"] [data-be-text]') as HTMLElement
    d0Text.textContent = ''
    d0Text.appendChild(document.createTextNode('Hel'))
    d0Text.appendChild(document.createTextNode('lo'))
    setCaret('d2', 0)
    fireBeforeInput(screen.getByRole('textbox', { name: lab.en.document }), { inputType: 'deleteContentBackward' })
    expect(document.querySelector('[data-id="d1"]')).toBeNull()
    // Merge d2 into d0 whose DOM still has 2 text nodes -> place() walks past 'Hel' to 'lo'
    setCaret('d2', 0)
    fireBeforeInput(screen.getByRole('textbox', { name: lab.en.document }), { inputType: 'deleteContentBackward' })
    expect(document.querySelector('[data-id="d2"]')).toBeNull()
  })

  it('highlights inline marks, fires onMarkClick and reports selection ranges via onRange', () => {
    const highlights = new Map<string, unknown>()
    vi.stubGlobal('CSS', { highlights })
    class FakeHighlight {
      ranges: Range[]
      constructor(...r: Range[]) { this.ranges = r }
    }
    vi.stubGlobal('Highlight', FakeHighlight)

    const onMarkClick = vi.fn()
    const onRange = vi.fn()
    const marks: lab.EditorMark[] = [
      { id: 'm1', block: 'b1', from: 0, to: 5 },
      { id: 'm2', block: 'b1', from: 0, to: 5, detached: true },
      { id: 'm3', block: 'missing', from: 0, to: 2 },
      { id: 'm4', block: 'b1', from: 0, to: 999 },
    ]

    const { rerender, unmount } = render(
      <div>
        <div data-testid="outside">Out</div>
        <lab.BlockEditor
          value={[{ id: 'b1', type: 'p', text: 'Hello world' }, { id: 'b2', type: 'p', text: 'Second' }]}
          onChange={() => undefined}
          marks={marks}
          onMarkClick={onMarkClick}
          onRange={onRange}
        />
      </div>,
    )

    expect(highlights.has('dx-comment')).toBe(true)

    // Non-collapsed selection inside b1 -> onRange with quote
    setCaret('b1', 0, 'b1', 5)
    expect(onRange).toHaveBeenLastCalledWith({ block: 'b1', from: 0, to: 5, quote: 'Hello' })

    // Cross-block selection -> clamps to end of b1; cross-block starting at end of b1 -> to <= s.a.offset -> null
    setCaret('b1', 6, 'b2', 3)
    expect(onRange).toHaveBeenLastCalledWith({ block: 'b1', from: 6, to: 11, quote: 'world' })
    setCaret('b1', 11, 'b2', 3)
    expect(onRange).toHaveBeenLastCalledWith(null)
    // Non-collapsed selection with input event -> syncSlash clears
    fireEvent.input(screen.getByRole('textbox', { name: lab.en.document }))

    // onMarkClick via mocked caretRangeFromPoint (before clearing marks)
    const textNode = document.querySelector('[data-id="b1"] [data-be-text]')?.firstChild as Text
    const hitRange = document.createRange()
    hitRange.setStart(textNode, 2)
    hitRange.collapse(true)
    document.caretRangeFromPoint = vi.fn(() => hitRange)

    fireEvent.click(screen.getByRole('textbox', { name: lab.en.document }), { clientX: 10, clientY: 10 })
    expect(onMarkClick).toHaveBeenCalledWith('m1')

    // Multiple text nodes in b1 -> covers rangeIn second-node loop & marks=undefined
    const b1Text = document.querySelector<HTMLElement>('[data-id="b1"] [data-be-text]') as HTMLElement
    b1Text.textContent = ''
    b1Text.appendChild(document.createTextNode('Hel'))
    b1Text.appendChild(document.createTextNode('lo world'))
    rerender(
      <div>
        <div data-testid="outside">Out</div>
        <lab.BlockEditor
          value={[{ id: 'b1', type: 'p', text: 'Hello world' }, { id: 'b2', type: 'p', text: 'Second' }]}
          onChange={() => undefined}
          marks={[{ id: 'm-second', block: 'b1', from: 4, to: 8 }]}
          onMarkClick={onMarkClick}
          onRange={onRange}
        />
      </div>,
    )
    rerender(
      <div>
        <div data-testid="outside">Out</div>
        <lab.BlockEditor
          value={[{ id: 'b1', type: 'p', text: 'Hello world' }, { id: 'b2', type: 'p', text: 'Second' }]}
          onChange={() => undefined}
          onMarkClick={onMarkClick}
          onRange={onRange}
        />
      </div>,
    )

    // Collapsed selection -> onRange(null)
    setCaret('b1', 2, 'b1', 2)
    expect(onRange).toHaveBeenLastCalledWith(null)

    unmount()
    expect(highlights.has('dx-comment')).toBe(false)
  })

  it('guards pos() errors, multi-text-node place(), missing text element in selection handler, and code-fence split()', () => {
    const onRange = vi.fn()
    const onChange = vi.fn()
    function Host() {
      const [blocks, setBlocks] = useState<lab.Block[]>([
        { id: 'c1', type: 'code', text: '```' },
        { id: 'p1', type: 'p', text: 'ab' },
        { id: 'p2', type: 'p', text: '' },
      ])
      return (
        <lab.BlockEditor
          value={blocks}
          onChange={(next) => { onChange(next); setBlocks(next) }}
          onRange={onRange}
        />
      )
    }
    render(<Host />)
    const editor = screen.getByRole('textbox', { name: lab.en.document })

    // 1. split() returns early for a code block whose text before caret is ```
    setCaret('c1', 3)
    fireBeforeInput(editor, { inputType: 'insertParagraph' })
    expect(onChange).not.toHaveBeenCalled()

    // 2. pos() catches Range.setEnd errors and falls back to offset 0
    setCaret('p1', 1)
    vi.spyOn(Range.prototype, 'setEnd').mockImplementationOnce(() => { throw new Error('bad end') })
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    vi.restoreAllMocks()

    // 3. place() walks multiple text nodes when merging an empty block keeps p1's two text nodes intact
    const p1Text = document.querySelector<HTMLElement>('[data-id="p1"] [data-be-text]') as HTMLElement
    p1Text.textContent = ''
    p1Text.appendChild(document.createTextNode('a'))
    p1Text.appendChild(document.createTextNode('b'))
    setCaret('p2', 0)
    fireBeforeInput(editor, { inputType: 'deleteContentBackward' })

    // 4. selection handler null guard when row lacks matching data-id for querySelector
    const p1Row = document.querySelector<HTMLElement>('[data-id="p1"]') as HTMLElement
    p1Row.removeAttribute('data-id')
    const nr = document.createRange()
    nr.setStart(p1Text.firstChild!, 0)
    nr.setEnd(p1Text.firstChild!, 1)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(nr)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    expect(onRange).toHaveBeenLastCalledWith(null)
  })
})
