/* oxlint-disable typescript/no-deprecated -- exercises Editor.tsx contentEditable paths that use execCommand and caretRangeFromPoint */
// @vitest-environment jsdom
/** Coverage tests for lab InlineText, BlockEditor, marks, slash menu and block operations. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, kit } from '../src/index.ts'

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
      <kit.InlineText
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
    rerender(<kit.InlineText value="Fallback1" ariaLabel="F1" />)
    vi.spyOn(document, 'createElement')
      .mockImplementationOnce(((tag: string) => {
        const d = origCreate(tag)
        Object.defineProperty(d, 'contentEditable', { set: () => { throw new Error('unsupported') } })
        return d
      }) as never)
    rerender(<kit.InlineText value="Fallback2" ariaLabel="F2" />)
    vi.restoreAllMocks()

    // Multiline mode keeps newlines on paste and does not prevent Enter; autoFocus without selectAll
    rerender(
      <kit.InlineText value="" onChange={onChange} multiline autoFocus ariaLabel="Notes" />,
    )
    const multi = screen.getByRole('textbox', { name: 'Notes' })
    fireEvent.keyDown(multi, { key: 'Enter' })
    fireEvent.paste(multi, { clipboardData: { getData: () => 'x\ny' } })
    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'x\ny')

    // Read-only mode
    rerender(<kit.InlineText value="Fixed" readOnly ariaLabel="RO" />)
    expect(screen.getByRole('textbox', { name: 'RO' }).getAttribute('contenteditable')).toBe('false')
  })

  it('leaves Enter and Escape to an input method while it composes a candidate', () => {
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    render(<kit.InlineText value="Draft" onCommit={onCommit} onCancel={onCancel} ariaLabel="Title" />)
    const box = screen.getByRole('textbox', { name: 'Title' })
    act(() => { box.focus() })
    box.textContent = 'にほん'
    fireEvent.input(box)
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      expect(fireEvent.keyDown(box, { key: 'Enter', ...ime })).toBe(true)
      expect(fireEvent.keyDown(box, { key: 'Escape', ...ime })).toBe(true)
    }
    expect(document.activeElement).toBe(box)
    expect(box.textContent).toBe('にほん')
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()

    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('にほん')
  })

  it('keeps uncommitted text when a new value arrives, and saves the text on blur', () => {
    const onCommit = vi.fn()
    const { rerender } = render(<kit.InlineText value="Draft" onCommit={onCommit} ariaLabel="Title" />)
    const box = screen.getByRole('textbox', { name: 'Title' })
    act(() => { box.focus() })
    box.textContent = 'My text'
    fireEvent.input(box)
    rerender(<kit.InlineText value="Renamed elsewhere" onCommit={onCommit} ariaLabel="Title" />)
    expect(box.textContent).toBe('My text')
    act(() => { box.blur() })
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('My text')
    rerender(<kit.InlineText value="My text, saved" onCommit={onCommit} ariaLabel="Title" />)
    expect(box.textContent).toBe('My text, saved')
  })

  it('returns to the newest value on Escape, and shows a new value while nothing was typed', () => {
    const onCommit = vi.fn()
    const { rerender } = render(<kit.InlineText value="Draft" onCommit={onCommit} ariaLabel="Title" />)
    const box = screen.getByRole('textbox', { name: 'Title' })
    act(() => { box.focus() })
    rerender(<kit.InlineText value="Second" onCommit={onCommit} ariaLabel="Title" />)
    expect(box.textContent).toBe('Second')
    box.textContent = 'Half a word'
    fireEvent.input(box)
    rerender(<kit.InlineText value="Third" onCommit={onCommit} ariaLabel="Title" />)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box.textContent).toBe('Third')
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Third')
  })
})

describe('lab BlockEditor', () => {
  const allKinds: kit.Block[] = [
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
    function Host({ init }: { init: kit.Block[] }) {
      const [blocks, setBlocks] = useState(init)
      return (
        <kit.BlockEditor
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
    const grips = screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })
    fireEvent.click(grips[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.turnInto }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: kit.en.kToDo }))

    fireEvent.click(screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.turnInto }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: kit.en.kHeading1 }))

    fireEvent.click(screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.duplicate }))

    fireEvent.click(screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.delete }))

    // Drag and drop reorder: dragOver without drag, before drop, after drop, drop without target, dragOver outside row, self drop
    const editor = screen.getByRole('textbox', { name: kit.en.document })
    const rows = document.querySelectorAll<HTMLElement>('[data-be-row]')
    const row1 = rows[1] as HTMLElement
    row1.getBoundingClientRect = () => mkRect(100, 140, 0, 200, 200, 40)

    fireEvent.dragOver(row1)
    fireEvent.drop(editor) // drag is null
    const dt = { effectAllowed: '', setData: vi.fn() }
    const grip0 = screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement
    fireEvent.dragStart(grip0, { dataTransfer: dt })
    fireEvent.dragOver(editor) // outside any row
    fireEvent.dragOver(row1, { clientY: 110 }) // before
    fireEvent.drop(editor) // commit before
    const freshRows = document.querySelectorAll<HTMLElement>('[data-be-row]')
    const freshRow1 = freshRows[1] as HTMLElement
    freshRow1.getBoundingClientRect = () => mkRect(100, 140, 0, 200, 200, 40)
    const freshGrip0 = screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement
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
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 'only', type: 'h1', text: 'Title' }])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<SingleHost />)
    fireEvent.click(screen.getByRole('button', { name: kit.en.dragOrOpenBlockMenu }))
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.delete }))
    expect(document.querySelector('[data-be-row]')?.getAttribute('data-type')).toBe('p')
  })

  it('handles slash menu via initialSlashOpen, gutter +, keyboard nav, mouse choose and Escape', () => {
    Object.defineProperty(window, 'innerHeight', { value: 200, configurable: true })
    function SlashHost() {
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 's1', type: 'p', text: 'First' }])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} initialSlashOpen />
    }
    render(<SlashHost />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })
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
    const plusBtns = screen.getAllByRole('button', { name: kit.en.insertBelow })
    fireEvent.mouseDown(plusBtns[0] as HTMLElement)
    fireEvent.click(plusBtns[0] as HTMLElement)
    expect(screen.getByRole('listbox')).toBeTruthy()
    const slashRow = document.querySelectorAll<HTMLElement>('[data-be-row]')[1] as HTMLElement
    const slashText = slashRow.querySelector<HTMLElement>('[data-be-text]') as HTMLElement
    slashText.textContent = '/d'
    setCaret(slashRow.dataset['id'] as string, 2)
    fireEvent.input(editor)
    Range.prototype.getBoundingClientRect = () => mkRect(10, 26, 20, 30, 10, 16)
    fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(kit.en.kDivider) }))
    expect(document.querySelector('[data-type="divider"]')).not.toBeNull()

    // Open slash menu again, choose H1 (non-todo prose) via Enter, then open and close with Escape
    fireEvent.click(screen.getAllByRole('button', { name: kit.en.insertBelow })[0] as HTMLElement)
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.keyDown(editor, { key: 'Enter' })
    fireEvent.click(screen.getAllByRole('button', { name: kit.en.insertBelow })[0] as HTMLElement)
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()

    cleanup()
    render(<kit.BlockEditor value={[{ id: 'r1', type: 'p', text: 'RO' }]} onChange={() => undefined} readOnly initialSlashOpen />)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('inserts a block below from the block menu as one change', () => {
    const changes: (readonly { readonly text: string }[])[] = []
    render(<kit.BlockEditor value={[{ id: 'a', type: 'p', text: 'First' }, { id: 'b', type: 'p', text: 'Last' }]} onChange={(next) => { changes.push(next) }} />)
    fireEvent.click(screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[0] as HTMLElement)
    const entries = screen.getAllByRole('menuitem')
    expect(entries[0]?.textContent).toContain(kit.en.insertBelow)
    fireEvent.click(entries[0] as HTMLElement)
    expect(changes).toHaveLength(1)
    expect(changes[0]?.map(block => block.text)).toEqual(['First', '/', 'Last'])
  })

  it.each([0, 1])('puts the cursor into the block inserted below row %i from its menu', (row) => {
    function Owner() {
      const [value, setValue] = useState<kit.Block[]>([{ id: 'a', type: 'bullet', text: 'First', indent: 1 }, { id: 'b', type: 'p', text: 'Last' }])
      return <kit.BlockEditor value={value} onChange={setValue} />
    }
    const view = render(<Owner />)
    fireEvent.click(screen.getAllByRole('button', { name: kit.en.dragOrOpenBlockMenu })[row] as HTMLElement)
    fireEvent.click(screen.getAllByRole('menuitem')[0] as HTMLElement)
    const rows = view.container.querySelectorAll('[data-be-row]')
    expect(rows).toHaveLength(3)
    expect(rows[row + 1]?.contains(document.activeElement)).toBe(true)
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('offers no block menu on a read-only page', () => {
    render(<kit.BlockEditor value={[{ id: 'a', type: 'p', text: 'First' }]} onChange={() => undefined} readOnly />)
    expect(screen.queryByRole('button', { name: kit.en.dragOrOpenBlockMenu })).toBeNull()
  })

  it('keeps a to-do of a read-only page as it is', () => {
    const onChange = vi.fn()
    const view = render(<kit.BlockEditor value={[{ id: 't1', type: 'todo', text: 'Sign' }]} onChange={onChange} readOnly />)
    const box = screen.getByRole('checkbox', { name: 'Sign' })
    expect(box.getAttribute('aria-readonly')).toBe('true')
    fireEvent.click(box)
    expect(onChange).not.toHaveBeenCalled()
    view.rerender(<kit.BlockEditor value={[{ id: 't1', type: 'todo', text: 'Sign' }]} onChange={onChange} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sign' }))
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 't1', checked: true })])
  })

  it('handles beforeinput editing: split, markdown shortcuts, paste, cut, backward/forward delete and input', () => {
    function EditHost() {
      const [blocks, setBlocks] = useState<kit.Block[]>([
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
      return <kit.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<EditHost />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })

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
      const [blocks, setBlocks] = useState<kit.Block[]>([
        { id: 'd0', type: 'p', text: 'Hello' },
        { id: 'd1', type: 'divider', text: '' },
        { id: 'd2', type: 'p', text: 'below' },
      ])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} />
    }
    render(<DivHost />)
    const d0Text = document.querySelector<HTMLElement>('[data-id="d0"] [data-be-text]') as HTMLElement
    d0Text.textContent = ''
    d0Text.appendChild(document.createTextNode('Hel'))
    d0Text.appendChild(document.createTextNode('lo'))
    setCaret('d2', 0)
    fireBeforeInput(screen.getByRole('textbox', { name: kit.en.document }), { inputType: 'deleteContentBackward' })
    expect(document.querySelector('[data-id="d1"]')).toBeNull()
    // Merge d2 into d0 whose DOM still has 2 text nodes -> place() walks past 'Hel' to 'lo'
    setCaret('d2', 0)
    fireBeforeInput(screen.getByRole('textbox', { name: kit.en.document }), { inputType: 'deleteContentBackward' })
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
    const marks: kit.EditorMark[] = [
      { id: 'm1', block: 'b1', from: 0, to: 5 },
      { id: 'm2', block: 'b1', from: 0, to: 5, detached: true },
      { id: 'm3', block: 'missing', from: 0, to: 2 },
      { id: 'm4', block: 'b1', from: 0, to: 999 },
    ]

    const { rerender, unmount } = render(
      <div>
        <div data-testid="outside">Out</div>
        <kit.BlockEditor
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
    fireEvent.input(screen.getByRole('textbox', { name: kit.en.document }))

    // onMarkClick via mocked caretRangeFromPoint (before clearing marks)
    const textNode = document.querySelector('[data-id="b1"] [data-be-text]')?.firstChild as Text
    const hitRange = document.createRange()
    hitRange.setStart(textNode, 2)
    hitRange.collapse(true)
    document.caretRangeFromPoint = vi.fn(() => hitRange)

    fireEvent.click(screen.getByRole('textbox', { name: kit.en.document }), { clientX: 10, clientY: 10 })
    expect(onMarkClick).toHaveBeenCalledWith('m1')

    // Multiple text nodes in b1 -> covers rangeIn second-node loop & marks=undefined
    const b1Text = document.querySelector<HTMLElement>('[data-id="b1"] [data-be-text]') as HTMLElement
    b1Text.textContent = ''
    b1Text.appendChild(document.createTextNode('Hel'))
    b1Text.appendChild(document.createTextNode('lo world'))
    rerender(
      <div>
        <div data-testid="outside">Out</div>
        <kit.BlockEditor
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
        <kit.BlockEditor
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
      const [blocks, setBlocks] = useState<kit.Block[]>([
        { id: 'c1', type: 'code', text: '```' },
        { id: 'p1', type: 'p', text: 'ab' },
        { id: 'p2', type: 'p', text: '' },
      ])
      return (
        <kit.BlockEditor
          value={blocks}
          onChange={(next) => { onChange(next); setBlocks(next) }}
          onRange={onRange}
        />
      )
    }
    render(<Host />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })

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

describe('lab BlockEditor [[ and @ lists without workspace objects', () => {
  it.each([[10, 'above the fold'], [700, 'near the window bottom']])('offers pages and people with the caret at y=%i (%s)', (top) => {
    vi.stubGlobal('innerHeight', 768)
    Range.prototype.getBoundingClientRect = () => mkRect(top, top + 16, 20, 30, 10, 16)
    function Host() {
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 'w', type: 'p', text: '' }])
      return (
        <>
          <kit.BlockEditor
            value={blocks}
            onChange={setBlocks}
            wikilinkItems={[{ id: 'd1', title: 'Plan', kind: 'doc' }, { id: 'd2', title: 'Tracker', kind: 'db' }]}
            mentionItems={[{ id: 'ana', name: 'Ana', kind: 'human' }, { id: 'bo', name: 'Bo', kind: 'agent' }]}
          />
          <output>{blocks[0]?.text}</output>
        </>
      )
    }
    render(<Host />)
    const type = (value: string) => {
      const block = document.querySelector<HTMLElement>('[data-be-row][data-id="w"] [data-be-text]')!
      block.textContent = value
      setCaret('w', value.length)
      fireEvent.input(block)
    }
    const listTop = (option: HTMLElement) => option.closest<HTMLElement>('[style*="position: fixed"]')!.style.top
    type('[[')
    const pages = screen.getAllByRole('option')
    expect(pages.map(option => option.textContent)).toEqual(['Plan', 'Tracker'])
    expect(Number.parseInt(listTop(pages[0]!), 10) < top).toBe(top > 500)
    type('@a')
    const person = screen.getByRole('option', { name: 'Ana' })
    expect(Number.parseInt(listTop(person), 10) < top).toBe(top > 500)
    fireEvent.mouseDown(person)
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Ana')
  })

  it('puts the slash entry named by the query first, ahead of looser matches in earlier sections', () => {
    const slashItems = [
      { type: 'h1', section: 'basic', icon: Plus, label: 'Heading 1', description: 'Big section heading with a title' },
      { type: 'insert_date', section: 'advanced', icon: Plus, label: 'Insert date' },
      { type: 'reminder', section: 'advanced', icon: Plus, label: 'Date' },
    ] as const
    function Host() {
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 'r', type: 'p', text: '' }])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} slashItems={[...slashItems]} />
    }
    render(<Host />)
    const block = document.querySelector<HTMLElement>('[data-be-row][data-id="r"] [data-be-text]')!
    block.textContent = '/date'
    setCaret('r', 5)
    fireEvent.input(block)
    const options = screen.getAllByRole('option')
    expect(options[0]!.textContent).toContain('Date')
    expect(options[0]!.textContent).not.toContain('Insert')
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
  })

  it('ignores Windows AltGr formatting shortcuts, dismisses the link popover on Escape, and refuses javascript: URLs', () => {
    const formatLabels = { bold: 'Bold', italic: 'Italic', strike: 'Strike', code: 'Code', link: 'Link', comment: 'Comment' }
    function Host() {
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 'b1', type: 'p', text: 'Hello' }])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} formatLabels={formatLabels} />
    }
    render(<Host />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })
    setCaret('b1', 0, 'b1', 5)
    // Windows AltGr (ctrlKey + altKey) must not trigger code formatting (`€` on AltGr+E).
    fireEvent.keyDown(editor, { key: 'e', ctrlKey: true, altKey: true })
    expect(document.querySelector('[data-id="b1"] [data-be-text]')?.textContent).toBe('Hello')

    // Ctrl+K opens linkPop; Escape closes it without inserting a link.
    fireEvent.keyDown(editor, { key: 'k', ctrlKey: true })
    const linkInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Link' })
    fireEvent.keyDown(linkInput, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Link' })).toBeNull()

    // javascript: URLs are refused on Enter.
    setCaret('b1', 0, 'b1', 5)
    fireEvent.keyDown(editor, { key: 'k', ctrlKey: true })
    const secondInput = screen.getByRole<HTMLInputElement>('textbox', { name: 'Link' })
    fireEvent.change(secondInput, { target: { value: 'javascript:alert(1)' } })
    fireEvent.keyDown(secondInput, { key: 'Enter' })
    expect(document.querySelector('[data-id="b1"] [data-be-text]')?.textContent).toBe('Hello')
  })
})
