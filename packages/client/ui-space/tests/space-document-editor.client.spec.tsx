// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  getNearestEditorFromDOMNode,
  UNDO_COMMAND,
  REDO_COMMAND,
} from 'lexical'
import { SpaceDocumentEditor } from '../src/client/SpaceDocumentEditor.tsx'
import { SpaceDocumentBlock } from '../src/client/SpaceDocumentBlocks.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const t = (key: SpaceKey, values?: Record<string, string | number>): string => {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {}))
    value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}
afterEach(cleanup)

function documentProps(
  blocks: readonly SpaceBlock[],
  changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[],
) {
  return {
    pageId: 'document',
    revisionId: 'revision-one',
    text: '',
    blocks,
    locked: false,
    colors: [],
    onCreatePage: async () => { throw new Error('No page creation expected') },
    onColor: () => {
      throw new Error('No block color command expected')
    },
    draft: undefined,
    t,
    renderEmbed: (block: SpaceBlock, onChange: (block: SpaceBlock) => void) => (
      <SpaceDocumentBlock
        block={block}
        onChange={onChange}
        pages={[]}
        agents={[]}
        revisions={[]}
        locked={false}
        t={t}
        onOpen={() => {
          throw new Error('No navigation expected')
        }}
        onRun={() => {
          throw new Error('No task execution expected')
        }}
      />
    ),
    onChange: (text: string, next: readonly SpaceBlock[], base: string) => {
      changes.push({ text, blocks: next, base })
    },
    onRetry: () => {
      throw new Error('No retry expected')
    },
    onDiscard: async () => {},
    onComment: () => {},
  }
}
function editor() {
  const value = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: en['body.placeholder'] }))
  if (value === null) throw new Error('Lexical editor did not mount')
  return value
}

describe('inline space document editing', () => {
  it('keeps unlabeled code literal and excludes its language controls from saved source', async () => {
    const block: SpaceBlock = { id: 'plain-code', type: 'code', language: null, text: 'const value = "literal"\n---' }
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    render(<SpaceDocumentEditor {...documentProps([block], changes)} />)
    expect(changes).toEqual([])
    expect(editor().getEditorState().read(() => $getRoot().getTextContent())).toBe(block.text)
    await act(async () => {
      editor().update(() => {
        $getRoot().append($createParagraphNode().append($createTextNode('Following paragraph')))
      }, { discrete: true })
    })
    expect(changes.at(-1)?.blocks[0]).toEqual(block)
    expect(changes.at(-1)?.text).toContain('```\nconst value = "literal"\n---\n```')
  })

  it('retains formatted text, nested list identities, code newlines and complete embed payloads across edits', async () => {
    const blocks: SpaceBlock[] = [
      { id: 'heading', type: 'heading', level: 2, text: 'A **formatted** heading' },
      { id: 'parent', type: 'list', ordered: false, text: 'Parent', indent: 0 },
      { id: 'child', type: 'list', ordered: false, text: '[Child](https://example.org)', indent: 1 },
      { id: 'code', type: 'code', language: 'typescript', text: 'const a = 1\nconst b = 2' },
      { id: 'image', type: 'image', uri: 'https://example.org/image.png', title: 'Diagram' },
      { id: 'button', type: 'button', label: 'Open source', action: { kind: 'open-page', pageId: 'source' } },
    ]
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    render(<SpaceDocumentEditor {...documentProps(blocks, changes)} />)
    expect(changes).toEqual([])
    await act(async () => {
      editor().update(
        () => {
          $getRoot().append($createParagraphNode().append($createTextNode('New paragraph')))
        },
        { discrete: true },
      )
    })
    await waitFor(() => {
      expect(changes.length).toBeGreaterThan(0)
    })
    const saved = changes.at(-1)!
    expect(saved.base).toBe('revision-one')
    for (const block of blocks) expect(saved.blocks).toContainEqual(block)
    expect(saved.text).toMatchInlineSnapshot(`
      "## A **formatted** heading
      - Parent
          - [Child](https://example.org)
      \`\`\`typescript
      const a = 1
      const b = 2
      \`\`\`
      [Diagram](https://example.org/image.png)
      Open source
      New paragraph"
    `)
    expect(saved.text).toContain('const a = 1\nconst b = 2')
    expect(saved.text).toContain('[Diagram](https://example.org/image.png)')
    expect(new Set(saved.blocks.map(block => block.id)).size).toBe(saved.blocks.length)
  })

  it('loads clean remote revisions without saving, preserves dirty text and updates locking', async () => {
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    const original: SpaceBlock[] = [{ id: 'p', type: 'paragraph', text: 'Original' }]
    const props = documentProps(original, changes)
    const view = render(<SpaceDocumentEditor {...props} />)
    const remote: SpaceBlock[] = [{ id: 'p', type: 'paragraph', text: 'Remote update' }]
    view.rerender(
      <SpaceDocumentEditor {...props} revisionId="revision-two" text="Remote update" blocks={remote} />,
    )
    await screen.findByText('Remote update')
    expect(changes).toEqual([])
    await act(async () => {
      editor().update(
        () => {
          $getRoot().selectEnd().insertText(' local')
        },
        { discrete: true },
      )
    })
    await waitFor(() => {
      expect(changes.at(-1)?.base).toBe('revision-two')
    })
    const local = changes.at(-1)!
    view.rerender(
      <SpaceDocumentEditor
        {...props}
        revisionId="revision-three"
        text="Other writer"
        blocks={[{ id: 'p', type: 'paragraph', text: 'Other writer' }]}
        draft={{ ...local, baseRevisionId: 'revision-two', status: 'error', error: 'Conflict' }}
        locked
      />,
    )
    expect(screen.getByRole('textbox', { name: en['body.placeholder'] }).textContent).toBe('Remote update local')
    expect(editor().isEditable()).toBe(false)
    expect(screen.getByText('Conflict')).toBeDefined()
  })

  it('uses the editor history to undo and redo block insertion without flattening its contents', async () => {
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    render(<SpaceDocumentEditor {...documentProps([{ id: 'p', type: 'paragraph', text: 'First' }], changes)} />)
    await act(async () => {
      editor().update(
        () => {
          $getRoot().append($createParagraphNode().append($createTextNode('Second')))
        },
        { discrete: true, tag: 'history-push' },
      )
    })
    await waitFor(() => {
      expect(changes.at(-1)?.blocks).toHaveLength(2)
    })
    await act(async () => {
      editor().dispatchCommand(UNDO_COMMAND, undefined)
    })
    await waitFor(() => {
      expect(changes.at(-1)?.blocks).toHaveLength(1)
    })
    await act(async () => {
      editor().dispatchCommand(REDO_COMMAND, undefined)
    })
    await waitFor(() => {
      expect(changes.at(-1)?.blocks).toHaveLength(2)
    })
    editor()
      .getEditorState()
      .read(() => {
        const first = $getRoot().getFirstChild()
        expect($isElementNode(first) && first.getTextContent()).toBe('First')
      })
  })
})

describe('inline TeX editing', () => {
  it('renders imported inline/display TeX and saves clicked edits as Markdown with surrounding text intact', async () => {
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    const blocks: SpaceBlock[] = [
      { id: 'inline', type: 'paragraph', text: 'Value $12 \\alpha$ and **units**.' },
      { id: 'display', type: 'paragraph', text: '$$x^2 + y^2$$' },
    ]
    const { container } = render(<SpaceDocumentEditor {...documentProps(blocks, changes)} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(2)
    expect(changes).toEqual([])
    fireEvent.click(screen.getAllByRole('button', { name: en['slash.formula'] })[0]!)
    const field = screen.getByRole('textbox', { name: en['slash.formula'] })
    expect((field as HTMLTextAreaElement).value).toBe('12 \\alpha')
    fireEvent.change(field, { target: { value: '13 \\beta' } })
    await waitFor(() => {
      expect(changes.at(-1)?.blocks).toContainEqual({
        id: 'inline',
        type: 'paragraph',
        text: 'Value $13 \\beta$ and **units**.',
      })
    })
    expect(changes.at(-1)?.blocks).toContainEqual(blocks[1])
    expect(container.querySelector('.katex annotation')?.textContent).toBe('13 \\beta')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull()
    await act(async () => {
      editor().dispatchCommand(UNDO_COMMAND, undefined)
    })
    expect(container.querySelector('.katex annotation')?.textContent).toBe('12 \\alpha')
  })

  it('converts a closing dollar while typing and leaves inline code literal', async () => {
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    const blocks: SpaceBlock[] = [{ id: 'typed', type: 'paragraph', text: 'Before ' }]
    const { container } = render(<SpaceDocumentEditor {...documentProps(blocks, changes)} />)
    for (const character of '$x^2$') {
      await act(async () => {
        editor().update(
          () => {
            const paragraph = $getRoot().getFirstChildOrThrow()
            if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
            paragraph.selectEnd().insertText(character)
          },
          { discrete: true },
        )
      })
    }
    await waitFor(() => {
      expect(container.querySelectorAll('.katex')).toHaveLength(1)
    })
    expect(changes.at(-1)?.blocks).toContainEqual({ id: 'typed', type: 'paragraph', text: 'Before $x^2$' })
    cleanup()
    render(
      <SpaceDocumentEditor {...documentProps([{ id: 'literal', type: 'paragraph', text: '`$literal$`' }], [])} />,
    )
    expect(document.querySelector('.katex')).toBeNull()
  })
})

it('keeps a double-dollar formula literal until its full closing delimiter and renders a display formula', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  const { container } = render(
    <SpaceDocumentEditor {...documentProps([{ id: 'display', type: 'paragraph', text: '' }], changes)} />,
  )
  for (const character of '$$x^2$') {
    await act(async () => {
      editor().update(
        () => {
          const paragraph = $getRoot().getFirstChildOrThrow()
          if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
          paragraph.selectEnd().insertText(character)
        },
        { discrete: true },
      )
    })
  }
  expect(container.querySelector('.katex')).toBeNull()
  await act(async () => {
    editor().update(
      () => {
        const paragraph = $getRoot().getFirstChildOrThrow()
        if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
        paragraph.selectEnd().insertText('$')
      },
      { discrete: true },
    )
  })
  await waitFor(() => {
    expect(container.querySelector('.katex-display')).not.toBeNull()
  })
  expect(changes.at(-1)?.blocks).toContainEqual({ id: 'display', type: 'paragraph', text: '$$x^2$$' })
})

it('edits equation blocks through a compact formula field without changing their identity', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  const { container } = render(
    <SpaceDocumentEditor {...documentProps([{ id: 'math', type: 'equation', text: 'x^2' }], changes)} />,
  )
  expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['slash.formula'] }))
  const field = screen.getByRole('textbox', { name: en['slash.formula'] })
  expect(field.tagName).toBe('TEXTAREA')
  fireEvent.change(field, { target: { value: 'y^3' } })
  await waitFor(() => {
    expect(changes.at(-1)?.blocks).toContainEqual({ id: 'math', type: 'equation', text: 'y^3' })
  })
  expect(container.querySelector('.katex annotation')?.textContent).toBe('y^3')
  fireEvent.blur(field)
  expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull()
})

it('ignores an older published revision after a draft clears until the exact edit is acknowledged', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  const initial: SpaceBlock[] = [{ id: 'paragraph', type: 'paragraph', text: 'Initial' }]
  const props = documentProps(initial, changes)
  const { rerender } = render(<SpaceDocumentEditor {...props} />)
  await act(async () => {
    editor().update(
      () => {
        const paragraph = $getRoot().getFirstChildOrThrow()
        if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
        paragraph.selectEnd().insertText(' latest input')
      },
      { discrete: true },
    )
  })
  const saved = changes.at(-1)!
  rerender(
    <SpaceDocumentEditor
      {...props}
      revisionId="older-published"
      text="Initial intermediate"
      blocks={[{ id: 'paragraph', type: 'paragraph', text: 'Initial intermediate' }]}
    />,
  )
  expect(
    editor()
      .getEditorState()
      .read(() => $getRoot().getTextContent()),
  ).toBe('Initial latest input')
  rerender(<SpaceDocumentEditor {...props} revisionId="acknowledged" text={saved.text} blocks={saved.blocks} />)
  await act(async () => {
    editor().update(
      () => {
        const paragraph = $getRoot().getFirstChildOrThrow()
        if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
        paragraph.selectEnd().insertText(' after acknowledgement')
      },
      { discrete: true },
    )
  })
  expect(changes.at(-1)?.base).toBe('acknowledged')
})

it('imports GFM tables and multiline TeX into editable structured blocks', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  render(<SpaceDocumentEditor {...documentProps([], changes)} text={'| Name | Value |\n| --- | --- |\n| **Alpha** | $x$ |\n\n$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$'} />)
  expect(screen.getByRole('table')).toBeTruthy()
  expect(screen.getByRole('textbox', { name: t('editor.cell', { row: 2, column: 1 }) }).querySelector('strong')).not.toBeNull()
  expect(screen.getAllByRole('button', { name: t('slash.formula') })).toHaveLength(2)
  await act(async () =>{  editor().update(() => { $getRoot().append($createParagraphNode().append($createTextNode('After'))) }, { discrete: true }) })
  const blocks = changes.at(-1)?.blocks
  expect(blocks?.find(block => block.type === 'table')).toMatchObject({ rows: [['Name', 'Value'], ['**Alpha**', '$x$']] })
  expect(blocks?.find(block => block.type === 'equation')).toMatchObject({ text: '\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}' })
})

it('keeps nested rich text and block identities when editing a callout', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  const block: SpaceBlock = { id: 'callout', type: 'callout', text: 'Older text', tone: 'info', icon: '💡', children: [
    { id: 'nested-heading', type: 'heading', level: 2, text: '**Note**' },
    { id: 'nested-paragraph', type: 'paragraph', text: 'Editable body' },
  ] }
  render(<SpaceDocumentEditor {...documentProps([block], changes)} />)
  const nested = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: t('block.text') }))
  if (nested === null) throw new Error('Nested editor is missing')
  await act(async () =>{  nested.update(() => {
    const last = $getRoot().getLastChild()
    if ($isElementNode(last)) last.append($createTextNode(' with continuation'))
  }, { discrete: true }) })
  await waitFor(() =>{  expect(changes.at(-1)?.blocks[0]).toMatchObject({ id: 'callout', icon: '💡', children: [
    { id: 'nested-heading', type: 'heading', text: '**Note**' },
    { id: 'nested-paragraph', type: 'paragraph', text: 'Editable body with continuation' },
  ] }) })
})

it('round trips selected text colors without changing Markdown formatting or block identity', async () => {
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  render(<SpaceDocumentEditor {...documentProps([{ id: 'styled', type: 'paragraph', text: '**Alpha** beta', textStyles: [{ start: 0, end: 5, color: 'accent' }] }], changes)} />)
  expect(screen.getByRole('textbox', { name: t('body.placeholder') }).querySelector('strong')?.getAttribute('style')).toContain('var(--dsw-alias-brand-accent)')
  await act(async () =>{  editor().update(() => { $getRoot().append($createParagraphNode().append($createTextNode('Another'))) }, { discrete: true }) })
  expect(changes.at(-1)?.blocks[0]).toEqual({ id: 'styled', type: 'paragraph', text: '**Alpha** beta', textStyles: [{ start: 0, end: 5, color: 'accent' }] })
})

it('dereferences persisted media only for presentation and opens an image in its lightbox', async () => {
  const blocks: SpaceBlock[] = []
  const uri = 'space-blob:resource'
  render(<SpaceDocumentBlock block={{ id: 'image', type: 'image', uri, title: 'Diagram' }} pages={[]} agents={[]} revisions={[]} locked={false} t={t}
    resources={{ [uri]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' }} onChange={block => blocks.push(block)} onOpen={() => {}} onRun={() => {}} />)
  expect(screen.getByAltText('Diagram').getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==')
  fireEvent.click(screen.getByRole('button', { name: t('editor.imageExpand') }))
  expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==')
  expect(blocks).toEqual([])
})

it('preserves independent text and background colors through persistence and clears either without erasing the other', async () => {
  const { $patchStyleText } = await import('@lexical/selection')
  const { $getSelection, $isRangeSelection, $isTextNode } = await import('lexical')
  const { proseBlock } = await import('@moonweaveai/dsh-space/types')
  const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
  const source = proseBlock.parse({ id: 'colored', type: 'paragraph', text: '**Alpha** beta',
    textStyles: [{ start: 0, end: 5, color: 'blue', backgroundColor: 'pink' }] })
  render(<SpaceDocumentEditor {...documentProps([source], changes)} />)
  const clear = async (property: 'color' | 'background-color'): Promise<void> => {
    await act(async () => { editor().update(() => {
      const first = $getRoot().getFirstDescendant()
      if (!$isTextNode(first)) throw new Error('Expected formatted text')
      first.select(0, 5)
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) throw new Error('Expected text selection')
      $patchStyleText(selection, { [property]: null })
    }, { discrete: true }) })
  }
  await clear('color')
  expect(changes.at(-1)?.blocks[0]).toEqual({ id: 'colored', type: 'paragraph', text: '**Alpha** beta',
    textStyles: [{ start: 0, end: 5, backgroundColor: 'pink' }] })
  const persisted = proseBlock.parse(changes.at(-1)?.blocks[0])
  cleanup()
  render(<SpaceDocumentEditor {...documentProps([persisted], changes)} />)
  await clear('background-color')
  expect(changes.at(-1)?.blocks[0]).toEqual({ id: 'colored', type: 'paragraph', text: '**Alpha** beta' })
})

it('stores block foreground and background separately on SQLite and restores them after refreshing the page', async () => {
  const { api } = await import('./space-api.ts')
  const { SpaceScreenStore } = await import('../src/client/store.ts')
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Colored documents')
    await store.createPage('content', 'Colors')
    const pageId = store.getSnapshot().pageId!
    const blocks: SpaceBlock[] = [{ id: 'block', type: 'paragraph', text: 'Persistent colors',
      textStyles: [{ start: 0, end: 10, color: 'orange', backgroundColor: 'blue' }] }]
    expect(await store.saveDocument(pageId, 'Persistent colors', blocks)).toBe(true)
    const foreground = 'var(--dsw-alias-state-error-primary)'
    const background = 'color-mix(in srgb, var(--dsw-alias-brand-accent) 16%, transparent)'
    await store.colorBlock('block', foreground, background)
    await store.createPage('content', 'Other page')
    await store.selectPage(pageId)
    const snapshot = store.getSnapshot().snapshot
    const headId = snapshot?.pages.find(page => page.id === pageId)?.headRevisionId
    expect(snapshot?.revisions.find(revision => revision.id === headId)).toMatchObject({ blocks })
    expect(store.getSnapshot().snapshot?.blockStyles).toEqual([expect.objectContaining({ pageId, blockId: 'block', color: foreground, backgroundColor: background })])
    await store.colorBlock('block', 'inherit')
    expect(store.getSnapshot().snapshot?.blockStyles[0]).toMatchObject({ color: 'inherit', backgroundColor: background })
    await store.colorBlock('block', 'inherit', 'transparent')
    await store.refresh()
    expect(store.getSnapshot().snapshot?.blockStyles[0]).toMatchObject({ color: 'inherit', backgroundColor: 'transparent' })
  } finally { await host.dispose() }
})


describe('stored Markdown paragraph display', () => {
  it('renders closed math and GFM rows without saving or rewriting untouched source blocks', async () => {
    const blocks: SpaceBlock[] = [
      { id: 'heading', type: 'heading', level: 2, text: 'Original heading' },
      { id: 'math-first', type: 'paragraph', text: '$$a+b' },
      { id: 'math-last', type: 'paragraph', text: '=c$$' },
      { id: 'fence-first', type: 'paragraph', text: '$$' },
      { id: 'fence-body', type: 'paragraph', text: 'x+y' },
      { id: 'fence-last', type: 'paragraph', text: '$$' },
      { id: 'table-first', type: 'paragraph', text: '| Name | Value |' },
      { id: 'table-divider', type: 'paragraph', text: '| --- | --- |' },
      { id: 'table-row', type: 'paragraph', text: '| **Alpha** | 42 |' },
      { id: 'tail', type: 'paragraph', text: 'Outside table' },
    ]
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    const props = documentProps(blocks, changes)
    const view = render(<SpaceDocumentEditor {...props} />)
    expect(view.container.querySelectorAll('.katex-display')).toHaveLength(2)
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText('Outside table')).toBeTruthy()
    expect(changes).toEqual([])
    view.rerender(<SpaceDocumentEditor {...props} revisionId="revision-two" />)
    expect(changes).toEqual([])
    await act(async () => {
      editor().update(() => { $getRoot().append($createParagraphNode().append($createTextNode('New text'))) }, { discrete: true })
    })
    await waitFor(() => { expect(changes.length).toBeGreaterThan(0) })
    expect(changes.at(-1)?.blocks.slice(0, blocks.length)).toEqual(blocks)
    expect(changes.at(-1)?.base).toBe('revision-two')
    fireEvent.click(screen.getAllByRole('button', { name: en['slash.formula'] })[0]!)
    fireEvent.change(screen.getByRole('textbox', { name: en['slash.formula'] }), { target: { value: 'a+b=d' } })
    await waitFor(() => { expect(changes.at(-1)?.blocks).toContainEqual({ id: 'math-first', type: 'equation', text: 'a+b=d' }) })
    expect(changes.at(-1)?.blocks.some(block => block.id === 'math-last')).toBe(false)
  })

  it('keeps unmatched syntax, structural boundaries, colors and existing discussion identities', async () => {
    const blocks: SpaceBlock[] = [
      { id: 'unclosed', type: 'paragraph', text: '$$not closed' },
      { id: 'code', type: 'code', text: 'code stays code', language: 'typescript' },
      { id: 'anchored-first', type: 'paragraph', text: '$$selected' },
      { id: 'anchored-last', type: 'paragraph', text: 'text$$' },
      { id: 'colored-first', type: 'paragraph', text: '| Name | Value |' },
      { id: 'colored-divider', type: 'paragraph', text: '| --- | --- |' },
      { id: 'colored-row', type: 'paragraph', text: '| A | B |' },
      { id: 'styled', type: 'paragraph', text: 'Styled', textStyles: [{ start: 0, end: 6, color: 'red' }] },
    ]
    const changes: { text: string; blocks: readonly SpaceBlock[]; base: string }[] = []
    const view = render(<SpaceDocumentEditor {...documentProps(blocks, changes)}
      colors={[{ blockId: 'colored-first', color: 'red' }]}
      commentAnchors={[{ id: 'discussion', anchor: 'anchored-first', anchorUnit: 'block',
        selection: { quote: 'text', ranges: [{ blockId: 'anchored-last', start: 0, end: 4 }] } }]} />)
    expect(view.container.querySelectorAll('.katex-display')).toHaveLength(0)
    expect(screen.queryByRole('table')).toBeNull()
    expect(changes).toEqual([])
    await act(async () => {
      editor().update(() => { $getRoot().append($createParagraphNode().append($createTextNode('Other edit'))) }, { discrete: true })
    })
    await waitFor(() => { expect(changes.length).toBeGreaterThan(0) })
    expect(changes.at(-1)?.blocks.slice(0, blocks.length)).toEqual(blocks)
  })
})
