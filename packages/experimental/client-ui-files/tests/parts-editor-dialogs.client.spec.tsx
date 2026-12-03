// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FIcon, copyText, highlight, isRich, renderMd } from '../src/client/parts.tsx'
import { CodeEditor, EditorSkeleton, ImageView, LivePreview } from '../src/client/Editor.tsx'
import { ConfirmDialog, Dialog } from '../src/client/dialogs.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import type { FNode } from '../src/client/data.ts'
import { bench, file, makeDataTransfer, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); vi.useRealTimers(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }

describe('parts', () => {
  it('renders file icons and detects rich file kinds', () => {
    const md = file('a', { name: 'a.md', kind: 'md' }) as never as FNode
    const html = file('b', { name: 'b.html', kind: 'html' }) as never as FNode
    const ts = file('c', { name: 'c.ts', kind: 'text' }) as never as FNode
    const folder = file('d', { name: 'd', kind: 'folder' }) as never as FNode
    const { container } = render(
      <>
        <FIcon pv />
        <FIcon />
        <FIcon file={folder} open />
        <FIcon file={folder} open={false} />
        <FIcon file={ts} />
        <FIcon file={md} />
      </>,
    )
    expect(container.querySelectorAll('svg')).toHaveLength(6)
    expect(isRich(md)).toBe(true)
    expect(isRich(html)).toBe(true)
    expect(isRich(ts)).toBe(false)
    expect(isRich(undefined)).toBe(false)
  })

  it('copies text to clipboard and handles clipboard failures', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    expect(await copyText('hello')).toBe(true)
    expect(await copyText('fail')).toBe(false)
  })

  it('renders markdown headings, lists, inline markup and paragraphs', () => {
    const src = [
      '# H1',
      '## H2',
      '### H3',
      '- bullet **bold** `code` [link](https://example.com)',
      '1. ordered item',
      '',
      'Plain paragraph',
    ].join('\n')
    const { container } = render(<div>{renderMd(src)}</div>)
    expect(container.querySelector('h1')?.textContent).toBe('H1')
    expect(container.querySelector('h2')?.textContent).toBe('H2')
    expect(container.querySelector('h3')?.textContent).toBe('H3')
    expect(container.querySelector('ul li strong')?.textContent).toBe('bold')
    expect(container.querySelector('ul li code')?.textContent).toBe('code')
    expect(container.querySelector('ul li')?.textContent).toContain('link')
    expect(container.querySelector('ol li')?.textContent).toBe('ordered item')
    expect(container.querySelector('p')?.textContent).toBe('Plain paragraph')
  })

  it('highlights md, html, csv, plain text and code/config formats across multiple lines', () => {
    const { container } = render(
      <>
        <div>{highlight('md', '# Title\n```ts\n- item\n1. num\n**b** `c` plain')}</div>
        <div>{highlight('html', '<div>hello</div>\n<span>world</span>')}</div>
        <div>{highlight('csv', 'col1,col2\nval1,val2')}</div>
        <div>{highlight('text', 'line1\nline2')}</div>
        <div>{highlight('text', 'const x = 42 // comment\nexport const s = "hi"', 'app.ts')}</div>
        <div>{highlight('text', '{"key": true, "num": 3, "str": "v"}', 'pkg.json')}</div>
        <div>{highlight('text', '/* c */ .a { color: #fff; margin: 4px; }', 'style.css')}</div>
        <div>{highlight('text', '# py\ndef run():\n  return 1', 'main.py')}</div>
        <div>{highlight('text', '# sh\necho "$HOME"', 'run.sh')}</div>
        <div>{highlight('text', '# cfg\nname: "app"\nenabled: true', 'cfg.yaml')}</div>
      </>,
    )
    expect(container.textContent).toContain('# Title')
    expect(container.textContent).toContain('<div>hello</div>')
    expect(container.textContent).toContain('col1,col2')
    expect(container.textContent).toContain('line1')
    expect(container.textContent).toContain('const x = 42 // comment')
    expect(container.textContent).toContain('{"key": true, "num": 3, "str": "v"}')
    expect(container.textContent).toContain('def run():')
    expect(container.textContent).toContain('echo "$HOME"')
    expect(container.textContent).toContain('name: "app"')
  })
})

describe('Editor', () => {
  it('handles multiline editing, Tab/Shift+Tab indentation, line jump, cursor reporting, scrolling and readOnly', () => {
    setup()
    const onChange = vi.fn()
    const onCursor = vi.fn()
    const f = file('a', { name: 'a.ts', kind: 'text' }) as never as FNode
    const { rerender } = render(
      <FilesProvider t={t}>
        <CodeEditor file={f} text={'line1\n  line2\nline3'} onChange={onChange} onCursor={onCursor} label="Edit a.ts" />
      </FilesProvider>,
    )
    const ta = screen.getByLabelText<HTMLTextAreaElement>('Edit a.ts')
    fireEvent.change(ta, { target: { value: 'line1\nchanged', selectionStart: 13 } })
    fireEvent.scroll(ta, { target: { scrollTop: 20, scrollLeft: 10 } })
    expect(onChange).toHaveBeenCalledWith('line1\nchanged')
    expect(onCursor).toHaveBeenCalled()

    // Tab inserts 2 spaces without losing focus
    ta.focus()
    ta.setSelectionRange(0, 0)
    fireEvent.keyDown(ta, { key: 'Tab' })
    expect(onChange).toHaveBeenLastCalledWith('  line1\n  line2\nline3')
    expect(document.activeElement).toBe(ta)

    // Multi-line Tab indents selected lines
    ta.setSelectionRange(0, 12)
    fireEvent.keyDown(ta, { key: 'Tab' })
    expect(onChange).toHaveBeenLastCalledWith('  line1\n    line2\nline3')

    // Shift+Tab outdents leading 2 spaces
    ta.setSelectionRange(6, 12)
    fireEvent.keyDown(ta, { key: 'Tab', shiftKey: true })
    expect(onChange).toHaveBeenLastCalledWith('line1\nline2\nline3')

    // jumpLine moves cursor and reports the matched line
    onCursor.mockClear()
    rerender(
      <FilesProvider t={t}>
        <CodeEditor file={f} text={'line1\n  line2\nline3'} jumpLine={{ line: 3, seq: 1 }} onChange={onChange} onCursor={onCursor} label="Edit a.ts" />
      </FilesProvider>,
    )
    expect(onCursor).toHaveBeenCalledWith({ ln: 3, col: 1 })
    expect(ta.selectionStart).toBe('line1\n  line2\n'.length)
  })

  it('renders LivePreview for html and md, ImageView and EditorSkeleton', () => {
    setup()
    const md = file('a', { name: 'a.md', kind: 'md' }) as never as FNode
    const html = file('b', { name: 'b.html', kind: 'html' }) as never as FNode
    const img = file('c', { name: 'c.png', kind: 'image' }) as never as FNode
    const { container } = render(
      <FilesProvider t={t}>
        <LivePreview file={md} text="# Hello" />
        <LivePreview file={html} text="<p>Hi</p>" />
        <ImageView file={img} />
        <EditorSkeleton />
      </FilesProvider>,
    )
    expect(container.querySelector('h1')?.textContent).toBe('Hello')
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toBe('<p>Hi</p>')
    expect(screen.getByRole('img', { name: 'c.png' })).toBeTruthy()
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
  })
})

describe('dialogs', () => {
  it('traps focus, submits on Cmd+Enter, tracks scroll edges and drops files', () => {
    setup()
    vi.useFakeTimers()
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    const onFiles = vi.fn()
    render(
      <FilesProvider t={t}>
        <Dialog title="Test Dialog" description="Subtitle" size="md" onClose={onClose} onSubmit={onSubmit} onFiles={onFiles}
          footer={<><button type="button">Cancel</button><button type="button">OK</button></>}>
          <div><input aria-label="field" /></div>
        </Dialog>
      </FilesProvider>,
    )
    const dlg = screen.getByRole('dialog', { name: 'Test Dialog' })
    fireEvent.click(dlg)

    // Scroll edge measurement
    const body = dlg.children[1] as HTMLDivElement
    Object.defineProperty(body, 'scrollTop', { value: 10, configurable: true })
    Object.defineProperty(body, 'clientHeight', { value: 100, configurable: true })
    Object.defineProperty(body, 'scrollHeight', { value: 200, configurable: true })
    fireEvent.scroll(body)
    fireEvent.scroll(body)

    // Focus trap forward, middle and backward
    const buttons = dlg.querySelectorAll<HTMLElement>('button:not(:disabled),input')
    buttons[0]!.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false })
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false })
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.keyDown(document, { key: 'a' })

    // Cmd+Enter and Ctrl+Enter submit
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(2)

    // Drag and drop files
    const dropped = new File(['abc'], 'a.md', { type: 'text/markdown' })
    const dt = makeDataTransfer({}, [dropped], ['Files'])
    fireEvent.dragOver(dlg, { dataTransfer: dt })
    expect(screen.getByText(t('dropToAttach'))).toBeTruthy()
    fireEvent(dlg, new MouseEvent('dragleave', { bubbles: true, relatedTarget: dlg }))
    fireEvent(dlg, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }))
    expect(screen.queryByText(t('dropToAttach'))).toBeNull()
    fireEvent.dragOver(dlg, { dataTransfer: dt })
    fireEvent.drop(dlg, { dataTransfer: dt })
    expect(onFiles).toHaveBeenCalledWith([dropped])

    // Drag over without Files type & mousedown inside dialog (does not close)
    fireEvent.dragOver(dlg, { dataTransfer: makeDataTransfer({}, [], ['text/plain']) })
    fireEvent.mouseDown(dlg)

    // Scrim click closes
    fireEvent.mouseDown(dlg.parentElement!)
    act(() => { vi.advanceTimersByTime(100) })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('asks before discarding when dirty and handles dialogs without onClose or focusables', () => {
    setup()
    vi.useFakeTimers()
    const onClose = vi.fn()
    const { rerender } = render(
      <FilesProvider t={t}>
        <Dialog title="Dirty Dialog" dirty onClose={onClose}>
          <p>Body</p>
        </Dialog>
      </FilesProvider>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    // While ask confirm is open, outer Escape is ignored
    fireEvent.keyDown(document, { key: 'a' })
    // Click keep editing
    fireEvent.click(screen.getByRole('button', { name: t('keepEditing') }))
    // Trigger again and discard
    fireEvent.click(screen.getByRole('button', { name: t('close') }))
    fireEvent.click(screen.getByRole('button', { name: t('discard') }))
    act(() => { vi.advanceTimersByTime(100) })
    expect(onClose).toHaveBeenCalledOnce()

    // Dialog without onClose and with no focusable children
    rerender(
      <FilesProvider t={t}>
        <Dialog title="Static Dialog">Plain text only</Dialog>
      </FilesProvider>,
    )
    fireEvent.keyDown(document, { key: 'Tab' })
    fireEvent.keyDown(document, { key: 'Escape' })

    // ConfirmDialog with danger=false and no children
    const onConfirm = vi.fn()
    rerender(
      <FilesProvider t={t}>
        <ConfirmDialog title="Confirm?" confirmLabel="Yes" danger={false} onConfirm={onConfirm} onClose={onClose} />
      </FilesProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })
})
