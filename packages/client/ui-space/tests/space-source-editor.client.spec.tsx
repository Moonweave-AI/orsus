// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  $createTextNode,
  $getRoot,
  $isElementNode,
  $setSelection,
  getNearestEditorFromDOMNode,
  UNDO_COMMAND,
  REDO_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  SELECT_ALL_COMMAND,
  DELETE_CHARACTER_COMMAND,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
} from 'lexical'
import { SpaceSourceEditor } from '../src/client/SpaceSourceEditor.tsx'
import type { SpaceSourceEditorProps } from '../src/client/SpaceSourceEditor.tsx'
import { en } from '../src/client/locales.ts'

const title = 'source.ts'
afterEach(cleanup)

function props(
  changes: { text: string; base: string }[],
  selection: { text: string; start: number; end: number }[] = [],
): SpaceSourceEditorProps {
  return {
    pageId: 'source',
    revisionId: 'first',
    title,
    text: 'const message = "你好";\n\n',
    locked: false,
    draft: undefined,
    t: key => en[key],
    onChange: (text, base) => {
      changes.push({ text, base })
    },
    onSelect: (text, start, end) => {
      selection.push({ text, start, end })
    },
    onRetry: () => {
      throw new Error('Retry was not requested')
    },
    onDiscard: async () => {
      throw new Error('Discard was not requested')
    },
  }
}
function editor() {
  const result = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: title }))
  if (result === null) throw new Error('Source editor did not mount')
  return result
}
function replace(text: string): void {
  editor().update(
    () => {
      const code = $getRoot().getFirstChildOrThrow()
      if (!$isElementNode(code)) throw new Error('Source code node is missing')
      code.clear().append($createTextNode(text))
      code.selectEnd()
    },
    { discrete: true, tag: 'history-push' },
  )
}
function value(): string {
  return editor()
    .getEditorState()
    .read(() => $getRoot().getTextContent())
}

describe('inline source editing', () => {
  it.each([
    ['.gitattributes', '* text=auto\n*.bat text eol=crlf\n*.md text eol=lf\n'],
    ['.gitattributes', '* text=auto\r\n*.bat text eol=crlf\r\n*.md text eol=lf\r\n'],
    ['source.ts', 'export const text = 1\r\n\r\n'],
    ['source.ts', 'first\r\nsecond\nthird\r\nfourth\r'],
  ])('keeps untouched %s bytes clean after highlighting', async (name, text) => {
    const changes: { text: string; base: string }[] = []
    const { container } = render(<SpaceSourceEditor {...props(changes)} title={name} text={text} />)
    await waitFor(() => { expect(container.querySelector('[data-gutter]')).not.toBeNull() })
    await act(async () => { await Promise.resolve() })
    const source = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name }))
    if (source === null) throw new Error('Source editor did not mount')
    expect(source.getEditorState().read(() => $getRoot().getTextContent())).toBe(text.replace(/\r\n|\r/g, '\n'))
    expect(changes).toEqual([])
    await act(async () => {
      source.update(() => { $getRoot().selectStart() }, { discrete: true })
      source.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, '!')
    })
    expect(changes.at(-1)?.text).toBe(`!${text}`)
  })

  it('retains code structure and insertion selection after selecting and deleting all source', async () => {
    const changes: { text: string; base: string }[] = []
    const { container } = render(<SpaceSourceEditor {...props(changes)} />)
    await act(async () => { editor().dispatchCommand(SELECT_ALL_COMMAND, new KeyboardEvent('keydown', { key: 'a', metaKey: true })) })
    await act(async () => { editor().dispatchCommand(DELETE_CHARACTER_COMMAND, true) })
    expect(value()).toBe('')
    expect(container.querySelector('code')).not.toBeNull()
    await act(async () => { editor().dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, 'const replacement = 25') })
    expect(value()).toBe('const replacement = 25')
    expect(changes.at(-1)).toEqual({ text: 'const replacement = 25', base: 'first' })
    expect(container.querySelector('code')?.textContent).toBe('const replacement = 25')
  })

  it('restores the exact mixed line endings when undo restores a deleted line', async () => {
    const changes: { text: string; base: string }[] = []
    const original = 'first\r\nsecond\nthird\r\n'
    render(<SpaceSourceEditor {...props(changes)} text={original} />)
    await act(async () => { replace('first\nthird\n') })
    expect(changes.at(-1)?.text).toBe('first\r\nthird\r\n')
    await act(async () => { editor().dispatchCommand(UNDO_COMMAND, undefined) })
    expect(changes.at(-1)?.text).toBe(original)
    await act(async () => { editor().dispatchCommand(REDO_COMMAND, undefined) })
    expect(changes.at(-1)?.text).toBe('first\r\nthird\r\n')
  })

  it('maps displayed selections to the original CRLF character offsets', async () => {
    const selections: { text: string; start: number; end: number }[] = []
    render(<SpaceSourceEditor {...props([], selections)} text={'first\r\nsecond\nthird'} selectionUnit="char" />)
    const textbox = screen.getByRole('textbox', { name: title })
    await waitFor(() => { expect(textbox.querySelector('[data-gutter]')).not.toBeNull() })
    const text = Array.from(textbox.querySelector('code')?.childNodes ?? []).find(node => node.textContent === 'second')?.firstChild
    if (text == null) throw new Error('Second line is missing')
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 6)
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(range)
    fireEvent.mouseUp(textbox)
    expect(selections).toEqual([{ text: 'second', start: 7, end: 13 }])
  })

  it('continuously emits raw source and preserves initial undo history, syntax, and blank lines', async () => {
    const changes: { text: string; base: string }[] = []
    const input = props(changes)
    const { container } = render(<SpaceSourceEditor {...input} />)
    expect(changes).toEqual([])
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(value()).toBe(input.text)
    await waitFor(() => {
      expect(container.querySelector('[data-gutter]')).not.toBeNull()
    })
    expect(container.querySelector('[data-gutter]')?.textContent).toContain('const message')
    expect(container.querySelector('[data-gutter]')?.querySelector('span[class]')).not.toBeNull()
    const source = '# raw *source*\nconst next = "再见";\n\n'
    await act(async () => {
      replace(source)
    })
    expect(changes.at(-1)).toEqual({ text: source, base: 'first' })
    await act(async () => {
      editor().dispatchCommand(UNDO_COMMAND, undefined)
    })
    expect(value()).toBe(input.text)
    await act(async () => {
      editor().dispatchCommand(REDO_COMMAND, undefined)
    })
    expect(value()).toBe(source)
    await act(async () => {
      editor().dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined)
    })
    expect(value()).toBe(`${source}\n`)
    expect(
      editor()
        .getEditorState()
        .read(() =>
          $getRoot()
            .getChildren()
            .map(node => node.getType()),
        ),
    ).toEqual(['code'])
  })

  it('accepts clean revisions and exact save acknowledgments without replacing dirty source', async () => {
    const changes: { text: string; base: string }[] = []
    const input = props(changes)
    const { rerender } = render(<SpaceSourceEditor {...input} />)
    const firstEditor = editor()
    rerender(<SpaceSourceEditor {...input} text="clean remote" revisionId="second" />)
    expect(editor()).toBe(firstEditor)
    expect(value()).toBe('clean remote')
    await act(async () => {
      replace('local draft')
    })
    expect(changes.at(-1)).toEqual({ text: 'local draft', base: 'second' })
    rerender(
      <SpaceSourceEditor
        {...input}
        text="conflicting remote"
        revisionId="third"
        draft={{
          text: 'local draft',
          blocks: [],
          baseRevisionId: 'second',
          status: 'error',
          error: 'Revision changed',
        }}
      />,
    )
    expect(value()).toBe('local draft')
    expect(screen.getByText('Revision changed')).toBeTruthy()
    rerender(<SpaceSourceEditor {...input} text="conflicting remote" revisionId="third" />)
    expect(value()).toBe('local draft')
    rerender(<SpaceSourceEditor {...input} text="local draft" revisionId="accepted" />)
    await act(async () => {
      replace('next draft')
    })
    expect(changes.at(-1)?.base).toBe('accepted')
    rerender(<SpaceSourceEditor {...input} pageId="another" revisionId="other-base" text="other page" />)
    expect(editor()).not.toBe(firstEditor)
    expect(value()).toBe('other page')
    await act(async () => {
      replace('other edit')
    })
    expect(changes.at(-1)).toEqual({ text: 'other edit', base: 'other-base' })
  })

  it('reports exact repeated-line selections and permits selecting locked code', async () => {
    const changes: { text: string; base: string }[] = []
    const selections: { text: string; start: number; end: number }[] = []
    const input = props(changes, selections)
    render(<SpaceSourceEditor {...input} locked text={'same\nsame\nlast'} />)
    expect(editor().isEditable()).toBe(false)
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: title }).querySelector('[data-gutter]')).not.toBeNull()
    })
    const code = screen.getByRole('textbox', { name: title }).querySelector('code')
    if (code === null || code === undefined) throw new Error('Code DOM missing')
    const second = Array.from(code.childNodes).find((node, index) => index > 0 && node.textContent === 'same')
    if (second?.firstChild === null || second?.firstChild === undefined)
      throw new Error(`Second line missing: ${code.outerHTML}`)
    const range = document.createRange()
    range.setStart(second.firstChild, 0)
    range.setEnd(second.firstChild, 4)
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(range)
    fireEvent.mouseUp(screen.getByRole('textbox', { name: title }))
    expect(selections).toEqual([{ text: 'same', start: 1, end: 2 }])
    expect(changes).toEqual([])
  })
})

function selectSource(start: number, end: number, capture = true): void {
  const root = screen.getByRole('textbox', { name: title })
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text) nodes.push(node)
  }
  const point = (offset: number): { node: Text; offset: number } => {
    let remaining = offset
    for (const node of nodes) {
      if (remaining <= node.length) return { node, offset: remaining }
      remaining -= node.length
    }
    throw new Error(`Source offset ${offset} is outside the rendered text`)
  }
  const from = point(start), to = point(end)
  const range = document.createRange()
  range.setStart(from.node, from.offset)
  range.setEnd(to.node, to.offset)
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(range)
  if (capture) fireEvent.mouseUp(root)
}

it('clears collapsed, removed and outside source selections while toolbar clicks preserve the selected text', async () => {
  const rewrites: { text: string; start: number; end: number }[] = []
  render(<><SpaceSourceEditor {...props([])} text="alpha beta" selectionUnit="char" onRewrite={selection => rewrites.push(selection)} />
    <p>Outside source</p></>)
  await waitFor(() =>{  expect(screen.getByRole('textbox', { name: title }).querySelector('[data-gutter]')).not.toBeNull() })
  selectSource(0, 5)
  const button = screen.getByRole('button', { name: en['editor.rewrite'] })
  expect(fireEvent.mouseDown(button)).toBe(false)
  expect(document.getSelection()?.toString()).toBe('alpha')
  fireEvent.click(button)
  expect(rewrites).toEqual([{ text: 'alpha', start: 0, end: 5 }])
  selectSource(2, 2)
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  selectSource(0, 5)
  document.getSelection()?.removeAllRanges()
  fireEvent(document, new Event('selectionchange'))
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  selectSource(0, 5)
  const outside = document.createRange()
  outside.selectNodeContents(screen.getByText('Outside source'))
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(outside)
  fireEvent(document, new Event('selectionchange'))
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  expect(rewrites).toHaveLength(1)
})

it('invalidates selection after a clean revision, source changes, undo and page navigation', async () => {
  const input = { ...props([]), text: 'alpha beta', selectionUnit: 'char' as const, onRewrite: () => {} }
  const { rerender } = render(<SpaceSourceEditor {...input} />)
  await waitFor(() =>{  expect(screen.getByRole('textbox', { name: title }).querySelector('[data-gutter]')).not.toBeNull() })
  selectSource(0, 5)
  rerender(<SpaceSourceEditor {...input} text="remote value" revisionId="second" />)
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  selectSource(0, 6)
  await act(async () => { replace('local value') })
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  selectSource(0, 5, false)
  fireEvent(document, new Event('selectionchange'))
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  fireEvent.mouseUp(screen.getByRole('textbox', { name: title }))
  expect(screen.getByRole('button', { name: en['editor.rewrite'] })).toBeTruthy()
  await act(async () => { editor().dispatchCommand(UNDO_COMMAND, undefined) })
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
  selectSource(0, 6)
  rerender(<SpaceSourceEditor {...input} pageId="other" revisionId="other" text="other value" />)
  expect(screen.queryByRole('button', { name: en['editor.rewrite'] })).toBeNull()
})

describe('workbench source files', () => {
  // Lexical scrolls the caret into view after a keyboard edit; jsdom ranges have no layout.
  beforeAll(() => { Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() }) })
  afterAll(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  const caretAtEnd = () => {
    editor().update(() => { $getRoot().selectEnd() }, { discrete: true })
  }
  const press = (key: string, shiftKey = false): boolean =>
    fireEvent.keyDown(screen.getByRole('textbox', { name: title }), { key, shiftKey, code: key })

  it('indents with Tab and lets Escape release the next Tab to the page', async () => {
    const changes: { text: string; base: string }[] = []
    const view = render(<SpaceSourceEditor {...props(changes)} text="a" presentation="workbench" />)
    expect(screen.getByText(en['files.tabKeyHint'])).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { caretAtEnd() })
    let allowed = true
    await act(async () => { allowed = press('Tab') })
    expect(allowed).toBe(false)
    await waitFor(() => { expect(value()).toBe('a  ') })

    await act(async () => { press('Escape'); press('Shift', true) })
    await act(async () => { allowed = press('Tab') })
    expect(allowed).toBe(true)
    expect(value()).toBe('a  ')

    await act(async () => { caretAtEnd() })
    // Escape that leaves a candidate list does not release Tab.
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: title }), { key: 'Escape', keyCode: 229 }) })
    await act(async () => { press('Tab') })
    await waitFor(() => { expect(value()).toBe('a    ') })
    await act(async () => { press('Escape'); press('x') })
    await act(async () => { press('Tab') })
    await waitFor(() => { expect(value()).toBe('a      ') })
    await act(async () => { allowed = press('Tab', true) })
    expect(allowed).toBe(true)
    await act(async () => { editor().update(() => { $setSelection(null) }, { discrete: true }) })
    await act(async () => { press('Tab') })
    expect(value()).toBe('a      ')
    view.unmount()
  })

  it('leaves Tab to the page for a read-only file', () => {
    render(<SpaceSourceEditor {...props([])} locked presentation="workbench" />)
    expect(screen.queryByText(en['files.tabKeyHint'])).toBeNull()
    expect(press('Tab')).toBe(true)
  })

  it('shows the file toolbar only for its commands and the status only for a pending draft', () => {
    const run = vi.fn()
    const view = render(<SpaceSourceEditor {...props([])} presentation="workbench" onRun={run} />)
    fireEvent.click(screen.getByRole('button', { name: en['execution.command'] }))
    expect(run).toHaveBeenCalledTimes(1)
    view.rerender(<SpaceSourceEditor {...props([])} presentation="workbench"
      draft={{ status: 'saving', baseRevisionId: 'first', text: 'x', error: null } as SpaceSourceEditorProps['draft']} />)
    expect(screen.getByRole('status').textContent).toBe(en['editor.saving'])
    expect(screen.queryByRole('button', { name: en['execution.command'] })).toBeNull()
  })
})

it('leaves the reference list to the input method while composing, then moves, dismisses and opens it by key', async () => {
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(0, 0, 120, 20) })
  try {
    render(<SpaceSourceEditor {...props([])} text="" loadContentReferences={async (_query, parent) => ({ truncated: false,
      candidates: parent === undefined ? [{ label: 'First', url: 'first:', kind: 'page' }, { label: 'Second', url: 'second:', kind: 'page' }] : [] })} />)
    const press = async (command: typeof KEY_ENTER_COMMAND | typeof KEY_ESCAPE_COMMAND, init: KeyboardEventInit) => {
      await act(async () => { editor().dispatchCommand(command, new KeyboardEvent('keydown', init)) })
    }
    const selected = () => screen.getAllByRole('option').map(option => option.getAttribute('aria-selected'))
    await act(async () => { replace('see @') })
    await screen.findByRole('option', { name: 'First' })
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      await press(KEY_ARROW_DOWN_COMMAND, { key: 'ArrowDown', ...composing })
      await press(KEY_ESCAPE_COMMAND, { key: 'Escape', ...composing })
    }
    expect(selected()).toEqual(['true', 'false'])
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      await press(KEY_ENTER_COMMAND, { key: 'Enter', ...composing })
      await press(KEY_TAB_COMMAND, { key: 'Tab', ...composing })
    }
    expect(screen.queryByRole('menuitem', { name: en['reference.choose'] })).toBeNull()
    await act(async () => { replace('again @') })
    await screen.findByRole('option', { name: 'First' })
    await press(KEY_ARROW_DOWN_COMMAND, { key: 'ArrowDown' })
    expect(selected()).toEqual(['false', 'true'])
    await press(KEY_ESCAPE_COMMAND, { key: 'Escape' })
    expect(screen.queryByRole('option')).toBeNull()
    await act(async () => { replace('look @') })
    await screen.findByRole('option', { name: 'First' })
    await press(KEY_ENTER_COMMAND, { key: 'Enter' })
    expect(screen.queryByRole('option')).toBeNull()
    expect(await screen.findByRole('menuitem', { name: en['reference.choose'] })).toBeTruthy()
  } finally {
    cleanup()
    if (rangeRect === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    else Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
  }
})
