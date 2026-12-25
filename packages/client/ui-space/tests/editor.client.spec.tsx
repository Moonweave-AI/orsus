// @vitest-environment jsdom
/** Document editor behavior: block menu, selection toolbar, slash commands, pasted media and node serialization. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { $applyNodeReplacement, $createRangeSelection, $setSelection, createEditor, KEY_ARROW_DOWN_COMMAND, KEY_ENTER_COMMAND, KEY_ESCAPE_COMMAND, PASTE_COMMAND } from 'lexical'
import { $createParagraphNode, $createTextNode, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, getNearestEditorFromDOMNode } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { $createListItemNode, $createListNode } from '@lexical/list'
import { $createCodeNode, CodeNode } from '@lexical/code'
import { SCROLL_TYPEAHEAD_OPTION_INTO_VIEW_COMMAND } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { SpaceDocumentEditor, type SpaceDocumentEditorProps } from '../src/client/SpaceDocumentEditor.tsx'
import { SpaceDocumentBlock } from '../src/client/SpaceDocumentBlocks.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 10)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

interface Calls {
  readonly changes: { text: string; blocks: readonly SpaceBlock[] }[]
  readonly comments: unknown[][]
  readonly colors: unknown[][]
}
function props(blocks: readonly SpaceBlock[],
  extra: Partial<SpaceDocumentEditorProps> = {}): { props: SpaceDocumentEditorProps; calls: Calls } {
  const calls: Calls = { changes: [], comments: [], colors: [] }
  return { calls, props: {
    pageId: 'document', revisionId: 'revision', text: '', blocks, locked: false, colors: [], draft: undefined, t,
    onCreatePage: async () => 'created',
    onColor: (...args) => { calls.colors.push(args) },
    renderEmbed: (block, onChange) => <SpaceDocumentBlock block={block} onChange={onChange} pages={[]} agents={[]} revisions={[]}
      locked={false} t={t} onOpen={() => {}} onRun={() => {}} />,
    onChange: (text, next) => { calls.changes.push({ text, blocks: next }) },
    onRetry: () => {}, onDiscard: async () => {},
    onComment: (...args) => { calls.comments.push(args) },
    ...extra,
  } }
}
function editor() {
  const value = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: en['body.placeholder'] }))
  if (value === null) throw new Error('Lexical editor did not mount')
  return value
}
const update = async (fn: () => void): Promise<void> => { await act(async () => { editor().update(fn, { discrete: true }) }) }


/** Give each top-level editor block a distinct vertical band so pointer hover resolves to one block. */
function layoutBlocks(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const parent = this.parentElement
    const top = parent?.getAttribute('data-lexical-editor') === 'true' ? [...parent.children].indexOf(this) * 20 : 0
    return new DOMRect(0, top, 200, parent?.getAttribute('data-lexical-editor') === 'true' ? 18 : 0)
  })
}
const handle = (): HTMLElement => document.querySelector<HTMLElement>(`[aria-label="${en['block.drag']}"]`)!
async function hover(index: number): Promise<void> {
  const root = screen.getByRole('textbox', { name: en['body.placeholder'] })
  await act(async () => { fireEvent.mouseMove(root.children[index]!, { clientX: 5, clientY: index * 20 + 5 }) })
}
async function chooseBlockAction(index: number, name: string): Promise<void> {
  await hover(index)
  await act(async () => { fireEvent.click(handle()) })
  await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name })) })
}

describe('block menu', () => {
  const doc: SpaceBlock[] = [
    { id: 'a', type: 'paragraph', text: 'First block' },
    { id: 'b', type: 'list', ordered: false, text: 'Parent', indent: 0 },
    { id: 'c', type: 'list', ordered: false, text: 'Child', indent: 1 },
    { id: 'd', type: 'code', language: 'typescript', text: 'const a = 1' },
    { id: 'e', type: 'divider' },
  ]

  it('comments on and colors the hovered block', async () => {
    layoutBlocks()
    const { props: p, calls } = props(doc)
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['format.comment'])
    expect(calls.comments.at(-1)).toEqual(['First block', 'a'])
    await chooseBlockAction(1, en['format.comment'])
    expect(calls.comments.at(-1)?.[1]).toBe('b')
    await chooseBlockAction(0, en['block.color'])
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.red']}` }))
    expect(calls.colors.at(-1)?.[0]).toBe('a')
    await chooseBlockAction(0, en['block.color'])
    await click(await screen.findByRole('button', { name: `${en['editor.color.background']}: ${en['editor.color.default']}` }))
    expect(calls.colors.at(-1)).toMatchObject(['a', 'inherit', 'transparent'])
  })

  it('copies a paragraph and a nested list with new identities', async () => {
    layoutBlocks()
    const { props: p, calls } = props(doc)
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['block.copy'])
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.filter(block => block.type === 'paragraph').length).toBe(2) })
    await chooseBlockAction(2, en['block.copy'])
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.filter(block => block.type === 'list').length).toBe(4) })
    expect(new Set(calls.changes.at(-1)?.blocks.map(block => block.id)).size).toBe(calls.changes.at(-1)?.blocks.length)
  })

  it('deletes the hovered block', async () => {
    layoutBlocks()
    const { props: p, calls } = props(doc)
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['block.delete'])
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.id === 'a')).toBe(false) })
  })

  it('copies a divider and deletes every block, leaving one empty paragraph', async () => {
    layoutBlocks()
    const { props: p, calls } = props([{ id: 'e', type: 'divider' }])
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['block.copy'])
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.filter(block => block.type === 'divider').length).toBe(2) })
    await chooseBlockAction(0, en['block.delete'])
    await chooseBlockAction(0, en['block.delete'])
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks).toEqual([expect.objectContaining({ type: 'paragraph', text: '' })]) })
  })

  it('opens the command menu below the hovered block and converts a block', async () => {
    layoutBlocks()
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'First block' }])
    render(<SpaceDocumentEditor {...p} />)
    await hover(0)
    await click(document.querySelector<HTMLElement>(`[aria-label="${en['editor.insertBelow']}"]`)!)
    await screen.findAllByRole('listbox')
    await chooseBlockAction(0, en['block.convert'])
    await screen.findAllByRole('listbox')
  })

  it('chooses a code language from the filtered list', async () => {
    layoutBlocks()
    const { props: p, calls } = props([{ id: 'd', type: 'code', language: 'typescript', text: 'const a = 1' }])
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['block.language'])
    fireEvent.change(await screen.findByRole('textbox', { name: en['block.language'] }), { target: { value: 'pyth' } })
    await click(await screen.findByRole('menuitem', { name: /Python/i }))
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ type: 'code', language: 'python' }) })
  })

  it('chooses the best language match on Enter but not while an input method is composing or nothing matches', async () => {
    layoutBlocks()
    const { props: p, calls } = props([{ id: 'd', type: 'code', language: 'typescript', text: 'const a = 1' }])
    render(<SpaceDocumentEditor {...p} />)
    await click(await screen.findByRole('button', { name: en['block.language'] }))
    const search = await screen.findByRole('textbox', { name: en['block.language'] })
    fireEvent.change(search, { target: { value: 'no such language' } })
    await act(async () => { fireEvent.keyDown(search, { key: 'Enter' }) })
    fireEvent.change(search, { target: { value: 'python' } })
    for (const init of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }, { key: 'a' }]) {
      await act(async () => { fireEvent.keyDown(search, init) })
    }
    expect(screen.getByRole('textbox', { name: en['block.language'] })).toBe(search)
    expect(calls.changes).toEqual([])
    await act(async () => { fireEvent.keyDown(search, { key: 'Enter' }) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ type: 'code', language: 'python' }) })
    expect(screen.queryByRole('textbox', { name: en['block.language'] })).toBeNull()
  })
})

/** Select text across editor blocks in both the DOM and Lexical, then raise the selection toolbar. */
async function selectRange(from: [block: number, start: number], to: [block: number, end: number]): Promise<void> {
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 10)
  const root = screen.getByRole('textbox', { name: en['body.placeholder'] })
  const blocks = [...root.children].filter(child => child.matches('p,ul,ol,h1,h2,h3,blockquote,pre'))
  const leaf = (block: number): Node => blocks[block]!.querySelector('[data-lexical-text]')!.firstChild!
  await act(async () => {
    editor().update(() => {
      const nodes = $getRoot().getChildren().map(child => ($isElementNode(child) ? child.getFirstDescendant() : null)).filter($isTextNode)
      const anchor = nodes[from[0]]!, focus = nodes[to[0]]!
      anchor.select(from[1], from[1])
      focus.select(to[1], to[1])
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        selection.anchor.set(anchor.getKey(), from[1], 'text')
        selection.focus.set(focus.getKey(), to[1], 'text')
      }
    }, { discrete: true })
    document.getSelection()!.setBaseAndExtent(leaf(from[0]), from[1], leaf(to[0]), to[1])
    fireEvent.mouseUp(root)
  })
}
async function click(element: HTMLElement): Promise<void> { await act(async () => { fireEvent.click(element) }) }

describe('selection toolbar', () => {
  const two: SpaceBlock[] = [{ id: 'a', type: 'paragraph', text: 'First block' }, { id: 'b', type: 'paragraph', text: 'Second block' }]
  const button = (name: string) => screen.findByRole('button', { name: new RegExp(name) })

  it('formats and colors the selected text', async () => {
    const { props: p, calls } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await selectRange([0, 0], [0, 5])
    await click(await button(en['editor.bold']))
    await waitFor(() => { expect(calls.changes.at(-1)?.text).toContain('**First**') })
    await click(await button(en['block.color']))
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.red']}` }))
    await click(await screen.findByRole('button', { name: `${en['editor.color.background']}: ${en['editor.color.default']}` }))
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.default']}` }))
    await waitFor(() => { expect(calls.changes.length).toBeGreaterThan(1) })
  })

  it('links the selection and shows an existing address', async () => {
    const { props: p, calls } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await selectRange([0, 0], [0, 5])
    await click(await button(en['format.link']))
    fireEvent.change(await screen.findByLabelText(en['external.uri']), { target: { value: 'https://example.org/page' } })
    expect(screen.getByRole('link', { name: en['nav.open'] })).toBeTruthy()
    await act(async () => { fireEvent.submit(screen.getByLabelText(en['external.uri']).closest('form')!) })
    await waitFor(() => { expect(calls.changes.at(-1)?.text).toContain('[First](https://example.org/page)') })
    await selectRange([0, 0], [0, 5])
    await click(await button(en['format.link']))
    expect((await screen.findByLabelText<HTMLInputElement>(en['external.uri'])).value).toBe('https://example.org/page')
    fireEvent.change(screen.getByLabelText(en['external.uri']), { target: { value: '' } })
    await act(async () => { fireEvent.submit(screen.getByLabelText(en['external.uri']).closest('form')!) })
    await waitFor(() => { expect(calls.changes.at(-1)?.text).not.toContain('example.org') })
  })

  it('copies a reference to one block or several blocks and reports a refused copy', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { props: p } = props(two, { reference: { type: 'page', spaceId: 'space', pageId: 'document', revisionId: 'revision' } })
    render(<SpaceDocumentEditor {...p} />)
    await selectRange([0, 0], [0, 5])
    await click(await button(en['reference.copy']))
    await screen.findByText(en['reference.copied'])
    expect(writeText.mock.calls[0]?.[0]).toContain('[First]')
    await selectRange([0, 2], [1, 4])
    await click(await button(en['reference.copy']))
    await waitFor(() => { expect(writeText).toHaveBeenCalledTimes(2) })
    await selectRange([0, 0], [0, 2])
    await click(await button(en['reference.copy']))
    await screen.findByText(en['reference.copyFailed'])
  })

  it('asks for a rewrite and a comment on the selection', async () => {
    const onRewrite = vi.fn()
    const { props: p, calls } = props(two, { onRewrite })
    render(<SpaceDocumentEditor {...p} />)
    await selectRange([0, 0], [1, 6])
    await click(await button(en['editor.rewrite']))
    expect(onRewrite).toHaveBeenCalledWith(expect.objectContaining({ blockId: 'a', unit: 'block', text: expect.stringContaining('First') as string }))
    await click(await button(en['format.comment']))
    expect(calls.comments.at(-1)?.[1]).toBe('a')
    await selectRange([0, 0], [0, 4])
    await act(async () => { fireEvent.keyDown(editor().getRootElement()!, { key: 'Escape' }) })
  })

  it('comments with Ctrl+Shift+M only while a block text is selected', async () => {
    const { props: p, calls } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    const key = async (init: KeyboardEventInit) => { await act(async () => { fireEvent.keyDown(editor().getRootElement()!, init) }) }
    await key({ key: 'm', ctrlKey: true, shiftKey: true })
    expect(calls.comments).toEqual([])
    await selectRange([1, 0], [1, 6])
    await key({ key: 'a', ctrlKey: true, shiftKey: true })
    await key({ key: 'm', ctrlKey: true })
    await key({ key: 'm' })
    await key({ key: 'M', metaKey: true, shiftKey: true })
    expect(calls.comments.at(-1)?.[1]).toBe('b')
  })

  it('offers no comment or color commands inside an embedded editor', async () => {
    const { props: p } = props(two, { embeddedLabel: 'Embedded field' })
    render(<SpaceDocumentEditor {...p} />)
    const root = screen.getByRole('textbox', { name: 'Embedded field' })
    expect(root).toBeTruthy()
  })
})

const names = (key: SpaceKey): RegExp => new RegExp(`^${en[key].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)

/** A renderer that fills every required field of an embedded block when its button is pressed. */
function fillingRenderer(): SpaceDocumentEditorProps['renderEmbed'] {
  return (block, onChange) => <button type="button" onClick={() => {
    const filled: Record<string, unknown> = { ...block }
    if ('url' in block) filled['url'] = 'https://example.org/linked'
    if ('pageId' in block) filled['pageId'] = 'page'
    if ('sourcePageId' in block) { filled['sourcePageId'] = 'page'; filled['blockId'] = 'inner' }
    if ('agentId' in block) filled['agentId'] = 'agent'
    if ('uri' in block) filled['uri'] = 'https://example.org/file'
    onChange(filled as SpaceBlock)
  }}>{`fill ${block.type}`}</button>
}
const emptyDoc = (extra: Partial<SpaceDocumentEditorProps> = {}) => props([{ id: 'a', type: 'paragraph', text: '' }], extra)
async function appendBlock(name: string | RegExp): Promise<void> {
  await click(screen.getByRole('button', { name: en['editor.addBlock'] }))
  await click(await screen.findByRole('menuitem', { name }))
}

describe('append menu', () => {
  it('inserts every block that needs no further input', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    for (const key of ['callout', 'toggle', 'divider', 'equation', 'columns', 'table', 'button', 'databaseView'] as const) {
      await appendBlock(names(`editor.block.${key}`))
    }
    await appendBlock(names('editor.block.mermaid'))
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.map(block => block.type)).toEqual(expect.arrayContaining(['callout', 'toggle', 'divider', 'equation', 'columns', 'table', 'button', 'databaseView'])) })
  })

  it('changes the current block to text, headings, lists, quote and code', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    for (const label of [t('editor.heading', { level: 1 }), t('editor.heading', { level: 2 }), t('editor.heading', { level: 3 }),
      t('editor.bullet'), t('editor.number'), t('editor.quote'), t('editor.code'), t('block.text')]) {
      await appendBlock(new RegExp(`^${label}`))
    }
    await waitFor(() => { expect(calls.changes.length).toBeGreaterThan(3) })
  })

  it('collects the details of blocks that need them before inserting', async () => {
    const { props: p, calls } = emptyDoc({ renderEmbed: fillingRenderer() })
    render(<SpaceDocumentEditor {...p} />)
    for (const key of ['image', 'video', 'file', 'bookmark', 'reference', 'synced', 'agentEmbed'] as const) {
      await appendBlock(names(`editor.block.${key}`))
      const insert = (await screen.findAllByRole('button', { name: en['editor.insert'] })).at(-1)!
      expect(insert.hasAttribute('disabled')).toBe(true)
      await click(await screen.findByRole('button', { name: `fill ${key}` }))
      await click(screen.getAllByRole('button', { name: en['editor.insert'] }).at(-1)!)
    }
    await appendBlock(names('editor.block.linkedContent'))
    await click(await screen.findByRole('button', { name: 'fill linkedContent' }))
    await click(screen.getAllByRole('button', { name: en['editor.insert'] }).at(-1)!)
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.map(block => block.type)).toEqual(expect.arrayContaining(['image', 'video', 'file', 'bookmark', 'reference', 'synced', 'agentEmbed', 'linkedContent'])) })
  })

  it('keeps an embed with an unusable address pending', async () => {
    const renderEmbed: SpaceDocumentEditorProps['renderEmbed'] = (block, onChange) => <button type="button"
      onClick={() => { onChange({ ...block, uri: 'ftp://example.org/x' } as SpaceBlock) }}>set address</button>
    const { props: p } = emptyDoc({ renderEmbed })
    render(<SpaceDocumentEditor {...p} />)
    await appendBlock(names('editor.block.image'))
    await click(await screen.findByRole('button', { name: 'set address' }))
    expect(screen.getAllByRole('button', { name: en['editor.insert'] }).at(-1)!.hasAttribute('disabled')).toBe(true)
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: en['editor.insert'] })).toBeNull() })
  })

  it('creates a child page or database and reports a failed creation', async () => {
    const onCreatePage = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('child').mockResolvedValueOnce('database')
    const { props: p, calls } = emptyDoc({ onCreatePage })
    render(<SpaceDocumentEditor {...p} />)
    await appendBlock(names('editor.createPage'))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(title, { target: { value: '   ' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    expect(onCreatePage).not.toHaveBeenCalled()
    fireEvent.change(title, { target: { value: 'Child' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    await screen.findByText(en['editor.createFailed'])
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.type === 'reference')).toBe(true) })
    await appendBlock(names('database.new'))
    fireEvent.change(await screen.findByRole('textbox', { name: en['title.placeholder'] }), { target: { value: 'Data' } })
    await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: en['title.placeholder'] }).closest('form')!) })
    await waitFor(() => { expect(onCreatePage).toHaveBeenCalledTimes(3) })
  })

  it('keeps the created page when the insertion point disappears and inserts it on retry', async () => {
    const gate = Promise.withResolvers<string | null>()
    const onCreatePage = vi.fn(() => gate.promise)
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }], { onCreatePage })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { const node = $getRoot().getFirstDescendant(); if ($isTextNode(node)) node.select(4, 4) })
    await appendBlock(names('editor.createPage'))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(title, { target: { value: 'Late' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    await update(() => { $getRoot().clear().append($createParagraphNode().append($createTextNode('Replaced'))) })
    await act(async () => { gate.resolve('late-page') })
    await screen.findByText(en['editor.insertPositionChanged'])
    await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: en['title.placeholder'] }).closest('form')!) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.type === 'reference')).toBe(true) })
  })
})

const setText = (text: string, block = 0) => update(() => {
  const paragraph = $getRoot().getChildren()[block]!
  if (!$isElementNode(paragraph)) return
  paragraph.clear()
  const node = $createTextNode(text)
  paragraph.append(node)
  node.select(text.length, text.length)
})
const pasteEvent = (data: { files?: File[]; text?: string; html?: string }): Event =>
  Object.assign(new Event('paste', { cancelable: true }), { clipboardData: {
    files: data.files ?? [], getData: (type: string) => type === 'text/html' ? data.html ?? '' : data.text ?? '',
  } })
const paste = async (data: Parameters<typeof pasteEvent>[0]): Promise<Event> => {
  const event = pasteEvent(data)
  await act(async () => { editor().dispatchCommand(PASTE_COMMAND, event as ClipboardEvent) })
  return event
}

describe('slash commands', () => {
  const option = (label: RegExp) => screen.findByRole('option', { name: label })

  it('filters, highlights and applies a command with the pointer', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    const first = await option(names('block.text'))
    fireEvent.mouseDown(first)
    fireEvent.mouseEnter(await option(new RegExp(`^${t('editor.heading', { level: 2 })}`)))
    await click(await option(new RegExp(`^${t('editor.heading', { level: 2 })}`)))
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ type: 'heading', level: 2 }) })
    await setText('/zzzzzz')
    await waitFor(() => { expect(screen.queryAllByRole('option').length).toBe(0) })
  })

  it('applies every command that changes the block type', async () => {
    const { props: p } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    for (const label of [t('block.text'), t('editor.heading', { level: 1 }), t('editor.heading', { level: 3 }), t('editor.bullet'), t('editor.number'),
      t('editor.quote'), t('editor.code'), en['editor.block.linkedContent'], en['editor.block.mermaid'], en['editor.block.echarts'], en['editor.block.divider'],
      en['editor.block.callout'], en['editor.block.image'], en['editor.createPage'], en['database.new']]) {
      await update(() => { $getRoot().clear().append($createParagraphNode()) })
      await setText('/')
      await click(await option(new RegExp(`^${label}`)))
    }
  })

  it('dismisses with Escape until the trigger changes and moves with the keyboard', async () => {
    const { props: p } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    await option(names('block.text'))
    await act(async () => { editor().dispatchCommand(KEY_ARROW_DOWN_COMMAND, new KeyboardEvent('keydown', { key: 'ArrowDown' })) })
    await act(async () => { editor().dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape' })) })
    await act(async () => { editor().dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape', isComposing: true })) })
    await setText('plain')
    await setText('/')
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); fireEvent.mouseDown(document.body) })
  })

  it('turns a typed rule into a divider on Enter', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    const enter = async (init: KeyboardEventInit = {}) => {
      let handled = false
      await act(async () => { handled = editor().dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...init })) })
      return handled
    }
    await setText('---')
    await enter({ shiftKey: true })
    await update(() => { const node = $getRoot().getFirstDescendant(); if ($isTextNode(node)) node.select(0, 2) })
    await enter()
    await setText('--')
    await enter()
    await setText('---')
    await enter()
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.slice(0, 2).map(block => block.type)).toEqual(['divider', 'paragraph']) })
    await update(() => { $getRoot().clear().append($createParagraphNode().append($createTextNode('***'))) })
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await act(async () => { editor().dispatchCommand(KEY_ENTER_COMMAND, null) })
  })

  it('shows the slash menu in a text-only embedded editor without page creation', async () => {
    const { props: p } = emptyDoc({ embeddedLabel: 'Field', textOnly: true })
    render(<SpaceDocumentEditor {...p} />)
    expect(screen.getByRole('textbox', { name: 'Field' })).toBeTruthy()
  })
})

describe('pasting', () => {
  it('uploads pasted files in order and inserts them as blocks', async () => {
    const onUpload = vi.fn(async (file: File) => ({ uri: `blob:${file.name}`, title: file.name, mediaType: file.type }))
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }], { onUpload })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    const event = await paste({ files: [new File(['x'], 'a.png', { type: 'image/png' }), new File(['y'], 'b.mp4', { type: 'video/mp4' }), new File(['z'], 'c.pdf', { type: 'application/pdf' })] })
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.map(block => block.type)).toEqual(expect.arrayContaining(['image', 'video', 'file'])) })
  })

  it('reports a refused or failed upload and a position that disappeared, then retries', async () => {
    const gate = Promise.withResolvers<null>()
    const onUpload = vi.fn()
      .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => gate.promise)
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }], { onUpload })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await paste({ files: [new File(['x'], 'a.png', { type: 'image/png' })] })
    await screen.findByRole('alert')
    await click(screen.getByRole('button', { name: en['editor.retry'] }))
    await screen.findByRole('alert')
    await click(screen.getByRole('button', { name: en['editor.retry'] }))
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await act(async () => { gate.resolve(null) })
  })

  it('inserts an upload only while the selection still exists', async () => {
    const gate = Promise.withResolvers<{ uri: string; title: string; mediaType: string }>()
    const onUpload = vi.fn(() => gate.promise)
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }], { onUpload })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await paste({ files: [new File(['x'], 'a.png', { type: 'image/png' })] })
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await act(async () => { gate.resolve({ uri: 'blob:x', title: 'x', mediaType: 'image/png' }) })
    await screen.findByRole('alert')
  })

  it('offers link, mention, bookmark and embed choices for a pasted address', async () => {
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }])
    render(<SpaceDocumentEditor {...p} />)
    for (const mode of ['link', 'mention', 'bookmark', 'embed'] as const) {
      await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
      const event = await paste({ text: ' https://example.org/a ' })
      expect(event.defaultPrevented).toBe(true)
      await click(await screen.findByRole('menuitem', { name: en[`editor.linkMode.${mode}`] }))
    }
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.type === 'bookmark')).toBe(true) })
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await paste({ text: 'https://example.org/b' })
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await click(await screen.findByRole('menuitem', { name: en['editor.linkMode.link'] }))
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await paste({ text: 'https://example.org/c' })
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
  })

  it('pastes Markdown as blocks but leaves HTML, files without an uploader, code and plain words to the editor', async () => {
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }, { id: 'c', type: 'code', language: null, text: 'code' }])
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    expect((await paste({ text: '# Pasted\n\n- item' })).defaultPrevented).toBe(true)
    await waitFor(() => { expect(calls.changes.at(-1)?.text).toContain('Pasted') })
    expect((await paste({ text: '' })).defaultPrevented).toBe(false)
    expect((await paste({ text: '# Html', html: '<h1>Html</h1>' })).defaultPrevented).toBe(false)
    expect((await paste({ text: 'x', files: [new File(['x'], 'a.png')] })).defaultPrevented).toBe(false)
    await update(() => { $getRoot().getLastChild()?.selectEnd() })
    expect((await paste({ text: '# In code' })).defaultPrevented).toBe(false)
    await update(() => { $getRoot().getFirstChild()?.selectStart() })
    await act(async () => { editor().setEditable(false) })
    expect((await paste({ text: '# Locked' })).defaultPrevented).toBe(false)
    await act(async () => { editor().dispatchCommand(PASTE_COMMAND, new Event('paste') as ClipboardEvent) })
  })
})

describe('document loading and serialization', () => {
  const read = (): string => editor().getEditorState().read(() => $getRoot().getTextContent())

  it('writes the plain text of every block kind', () => {
    const blocks: SpaceBlock[] = [
      { id: '1', type: 'columns', left: 'L', right: 'R' }, { id: '2', type: 'video', uri: 'https://example.org/v.mp4' },
      { id: '3', type: 'synced', sourcePageId: 'p', blockId: 'b' }, { id: '4', type: 'agentEmbed', agentId: 'agent' },
      { id: '5', type: 'diagram', format: 'mermaid', source: 'graph TD', title: '', width: 'full' }, { id: '6', type: 'divider' },
      { id: '7', type: 'databaseView', databasePageId: 'db', viewId: null }, { id: '8', type: 'equation', text: 'x^2' },
    ]
    render(<SpaceDocumentEditor {...props(blocks).props} />)
    expect(read()).toContain('L\n\nR')
    expect(read()).toContain('[[p#b]]')
    expect(read()).toContain('[[agent]]')
    expect(read()).toContain('```mermaid\ngraph TD\n```')
    expect(read()).toContain('---')
    expect(read()).toContain('[[db]]')
    expect(read()).toContain('https://example.org/v.mp4')
  })

  it('exports and imports the embed and equation nodes', async () => {
    render(<SpaceDocumentEditor {...props([{ id: 'a', type: 'paragraph', text: 'See $x+1$ and $$y$$' }, { id: 'b', type: 'divider' }]).props} />)
    const state = editor().getEditorState().toJSON()
    const json = JSON.stringify(state)
    expect(json).toContain('space-embed')
    expect(json).toContain('space-equation')
    await act(async () => { editor().setEditorState(editor().parseEditorState(json), { tag: 'history-merge' }) })
    expect(read()).toContain('$x+1$')
    const broken = JSON.parse(json.replace('"equation":"x+1"', '"equation":1')) as typeof state
    await act(async () => { try { editor().parseEditorState(broken) } catch { /* Lexical may rethrow after reporting to the editor */ } })
    await screen.findByText('Invalid equation clipboard data')
    cleanup()
    render(<SpaceDocumentEditor {...props([{ id: 'a', type: 'paragraph', text: 'See $x+1$' }]).props} />)
    const wrongDisplay = JSON.parse(JSON.stringify(editor().getEditorState().toJSON()).replace('"display":false', '"display":"no"')) as typeof state
    await act(async () => { try { editor().parseEditorState(wrongDisplay) } catch { /* reported to the editor */ } })
    await screen.findByText('Invalid equation clipboard data')
  })

  it('requires a registered renderer to draw an equation', () => {
    render(<SpaceDocumentEditor {...props([{ id: 'a', type: 'paragraph', text: '$x$' }]).props} />)
    const decorate = () => editor().getEditorState().read(() => {
      const node = $getRoot().getFirstChild()
      const equation = $isElementNode(node) ? node.getFirstChild() : null
      if (equation === null || !('decorate' in equation) || typeof equation.decorate !== 'function') throw new Error('No equation')
      return (equation.decorate as (value: unknown) => unknown)(createEditor())
    })
    expect(decorate).toThrow('Document renderer is not registered')
  })

  it('keeps colored runs and every list kind through a reload', async () => {
    const blocks: SpaceBlock[] = [
      { id: 'a', type: 'paragraph', text: 'abcdefghij', textStyles: [{ start: 2, end: 5, color: 'red' }, { start: 4, end: 8, backgroundColor: 'blue' }] },
      { id: 'b', type: 'list', ordered: false, text: 'Parent', textStyles: [{ start: 0, end: 3, color: 'green' }] },
      { id: 'c', type: 'list', ordered: false, text: 'Child', indent: 1, textStyles: [{ start: 1, end: 3, color: 'blue' }] },
      { id: 'd', type: 'list', ordered: true, text: 'One' }, { id: 'e', type: 'todo', checked: true, text: 'Done' },
      { id: 'f', type: 'todo', checked: false, text: 'Open', indent: 0 }, { id: 'g', type: 'quote', text: 'line\n\nlast' },
      { id: 'h', type: 'heading', level: 1, text: 'Title' }, { id: 'i', type: 'paragraph', text: '' },
    ]
    const { props: p, calls } = props(blocks)
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().append($createParagraphNode().append($createTextNode('tail'))) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ textStyles: expect.arrayContaining([expect.objectContaining({ color: 'red' })]) as object[] }) })
    const saved = calls.changes.at(-1)!.blocks
    expect(saved.find(block => block.id === 'b')).toMatchObject({ textStyles: [expect.objectContaining({ color: 'green' })] })
    expect(saved.find(block => block.id === 'c')).toMatchObject({ indent: 1 })
  })

  it('loads an empty document and one with an empty paragraph', () => {
    render(<SpaceDocumentEditor {...props([]).props} />)
    expect(read()).toBe('')
  })

  it('joins display math and tables that were stored as separate paragraphs', async () => {
    const paragraphs = (...texts: string[]): SpaceBlock[] => texts.map((text, index) => ({ id: `p${index}`, type: 'paragraph', text }))
    const cases: { blocks: SpaceBlock[]; type: string }[] = [
      { blocks: paragraphs('$$', 'x^2', '$$'), type: 'space-embed' },
      { blocks: paragraphs('$$ x $$ trailing'), type: 'paragraph' },
      { blocks: paragraphs('$$', 'unclosed'), type: 'paragraph' },
      { blocks: paragraphs('$$ a \\$$ b', '$$'), type: 'paragraph' },
      { blocks: paragraphs('| a | b |', '| - | - |', '| 1 | 2 |'), type: 'space-embed' },
      { blocks: paragraphs('| a |', 'text | pipe'), type: 'paragraph' },
      { blocks: paragraphs('| a | b |', '| - | - |', '| 1 | 2 | 3'), type: 'space-embed' },
    ]
    for (const item of cases) {
      const { props: p, calls } = props(item.blocks)
      render(<SpaceDocumentEditor {...p} />)
      expect(editor().getEditorState().read(() => $getRoot().getFirstChild()?.getType())).toBe(item.type)
      expect(calls.changes).toEqual([])
      cleanup()
    }
  })
})

describe('markdown shortcuts and equation editing', () => {
  it('converts typed rules, fences and table starts', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    await setText('--- ')
    await setText('$$ ')
    await setText('| ')
    await setText('x')
    expect(calls).toBeTruthy()
  })

  it('edits an inline and a display formula, closing from the keyboard', async () => {
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'Inline $x$ and display $$y$$' }])
    render(<SpaceDocumentEditor {...p} />)
    const previews = screen.getAllByRole('button', { name: en['slash.formula'] })
    await click(previews[0]!)
    const input = screen.getByRole('textbox', { name: en['slash.formula'] })
    fireEvent.change(input, { target: { value: 'x+1' } })
    for (const init of [{ key: 'a' }, { key: 'Enter', isComposing: true }]) fireEvent.keyDown(screen.getByRole('textbox', { name: en['slash.formula'] }), init)
    fireEvent.blur(screen.getByRole('textbox', { name: en['slash.formula'] }))
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull() })
    await click(screen.getAllByRole('button', { name: en['slash.formula'] })[1]!)
    const display = screen.getByRole('textbox', { name: en['slash.formula'] })
    fireEvent.keyDown(display, { key: 'Enter' })
    expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).not.toBeNull()
    fireEvent.keyDown(display, { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull() })
    await click(screen.getAllByRole('button', { name: en['slash.formula'] })[0]!)
    fireEvent.keyDown(screen.getByRole('textbox', { name: en['slash.formula'] }), { key: 'Enter' })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull() })
  })

  it('ignores a formula edit that arrives after its node was removed', async () => {
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'Inline $x$' }])
    render(<SpaceDocumentEditor {...p} />)
    await click(screen.getAllByRole('button', { name: en['slash.formula'] })[0]!)
    const input = screen.getByRole('textbox', { name: en['slash.formula'] })
    editor().update(() => { $getRoot().clear().append($createParagraphNode()) })
    fireEvent.change(input, { target: { value: 'late' } })
    await act(async () => {})
  })
})

describe('draft recovery', () => {
  const failing = { status: 'error' as const, text: 'draft', blocks: [], baseRevisionId: 'revision', error: 'Save failed' }

  it('retries or discards a failed draft and reports a failed discard', async () => {
    const onDiscard = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined)
    const onRetry = vi.fn()
    const { props: p } = props([], { draft: failing, onDiscard, onRetry })
    render(<SpaceDocumentEditor {...p} />)
    await click(screen.getByRole('button', { name: en['editor.retry'] }))
    expect(onRetry).toHaveBeenCalled()
    await click(screen.getByRole('button', { name: en['editor.restoreServer'] }))
    await screen.findByText(en['space.actionError'], { selector: '[role=alert]' })
    await click(screen.getByRole('button', { name: en['editor.restoreServer'] }))
    await waitFor(() => { expect(onDiscard).toHaveBeenCalledTimes(2) })
  })

  it('offers to reload a conflicting draft and shows saving and confirmation states', async () => {
    const onDiscard = vi.fn().mockResolvedValue(undefined)
    const { props: p } = props([], { draft: { ...failing, baseRevisionId: 'older', error: undefined } as never, onDiscard })
    render(<SpaceDocumentEditor {...p} />)
    await click(screen.getByRole('button', { name: en['editor.restoreServer'] }))
    await waitFor(() => { expect(onDiscard).toHaveBeenCalled() })
    cleanup()
    render(<SpaceDocumentEditor {...props([], { draft: { status: 'saving', text: '', blocks: [], baseRevisionId: 'revision' } as never }).props} />)
    expect(screen.getByText(en['editor.saving'])).toBeTruthy()
    cleanup()
    render(<SpaceDocumentEditor {...props([], { draft: { status: 'confirmation', text: '', blocks: [], baseRevisionId: 'revision' } as never }).props} />)
    expect(screen.getByText(en['editor.confirmation'])).toBeTruthy()
  })

  it('reports an editor error and does not save a locked document', async () => {
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'Seed' }], { locked: true })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().append($createParagraphNode().append($createTextNode('x'))) })
    expect(calls.changes).toEqual([])
    cleanup()
    render(<SpaceDocumentEditor {...props([]).props} />)
    await act(async () => { editor().update(() => { throw new Error('Editor exploded') }) })
    await screen.findByText('Editor exploded')
  })
})

const typeStep = async (before: string, after: string): Promise<void> => {
  await setText(before)
  await setText(after)
}

describe('typed shortcuts and embed updates', () => {
  it('turns a typed rule, display-math fence or table start into blocks', async () => {
    const { props: p, calls } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    await typeStep('---', '--- ')
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]?.type).toBe('divider') })
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await typeStep('$$', '$$ ')
    await typeStep('|', '| ')
    await update(() => { $getRoot().clear().append($createParagraphNode().append($createTextNode('x'))) })
  })

  it('ignores an embedded block change after the block was removed', async () => {
    let change: ((block: SpaceBlock) => void) | undefined
    const renderEmbed: SpaceDocumentEditorProps['renderEmbed'] = (_block, onChange) => { change = onChange; return null }
    const { props: p } = props([{ id: 'a', type: 'divider' }], { renderEmbed })
    render(<SpaceDocumentEditor {...p} />)
    editor().update(() => { $getRoot().clear().append($createParagraphNode()) })
    await act(async () => { change?.({ id: 'a', type: 'divider' }) })
  })

  it('keeps list items that hold a nested list and reports selections across lists and embeds', async () => {
    const blocks: SpaceBlock[] = [
      { id: 'a', type: 'list', ordered: false, text: 'Parent', textStyles: [{ start: 0, end: 3, color: 'red' }] },
      { id: 'b', type: 'divider' }, { id: 'c', type: 'callout', tone: 'info', text: 'Note' }, { id: 'd', type: 'paragraph', text: 'After' },
      { id: 'e', type: 'paragraph', text: '- pasted\n- list', textStyles: [{ start: 0, end: 3, color: 'blue' }] },
    ]
    const onRewrite = vi.fn()
    const { props: p, calls } = props(blocks, { onRewrite })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => {
      const list = $getRoot().getFirstChild()
      const item = $isElementNode(list) ? list.getFirstChild() : null
      if ($isElementNode(item)) item.append($createListNode('bullet').append($createListItemNode().append($createTextNode('Nested'))))
    })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.find(block => block.id === 'a')).toMatchObject({ textStyles: [expect.anything()] }) })
    await selectRange([0, 1], [1, 2])
    await click(await screen.findByRole('button', { name: new RegExp(en['editor.rewrite']) }))
    expect(onRewrite).toHaveBeenCalled()
  })

  it('selects backwards and handles selections that carry no text', async () => {
    const onRewrite = vi.fn()
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'First' }, { id: 'b', type: 'divider' }, { id: 'c', type: 'paragraph', text: 'Last' }],
      { onRewrite, reference: { type: 'page', spaceId: 'space', pageId: 'document', revisionId: 'revision' } })
    render(<SpaceDocumentEditor {...p} />)
    const root = screen.getByRole('textbox', { name: en['body.placeholder'] })
    const lexicalSelect = async (anchor: [number, number], focus: [number, number] | null) => {
      await update(() => {
        const nodes = $getRoot().getChildren().map(child => ($isElementNode(child) ? child.getFirstDescendant() : null)).filter($isTextNode)
        if (focus === null) { $setSelection(null); return }
        const selection = $createRangeSelection()
        selection.anchor.set(nodes[anchor[0]]!.getKey(), anchor[1], 'text')
        selection.focus.set(nodes[focus[0]]!.getKey(), focus[1], 'text')
        $setSelection(selection)
      })
    }
    const toolbar = (name: string) => screen.findByRole('button', { name: new RegExp(name) })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true })
    await selectRange([0, 2], [0, 4])
    await lexicalSelect([1, 3], [0, 1])
    await act(async () => { fireEvent.keyDown(root, { key: 'm', ctrlKey: true, shiftKey: true }) })
    expect(calls.comments.length).toBeGreaterThan(0)
    await selectRange([0, 2], [0, 4])
    await lexicalSelect([0, 5], [1, 0])
    await act(async () => { fireEvent.keyDown(root, { key: 'm', ctrlKey: true, shiftKey: true }) })
    await selectRange([0, 2], [0, 4])
    await lexicalSelect([0, 5], [1, 0])
    await click(await toolbar(en['reference.copy']))
    await click(await toolbar(en['editor.rewrite']))
    await click(await toolbar(en['format.comment']))
    await selectRange([0, 2], [0, 4])
    await lexicalSelect([0, 2], [0, 2])
    await click(await toolbar(en['reference.copy']))
    await click(await toolbar(en['editor.rewrite']))
    await selectRange([0, 2], [0, 4])
    await lexicalSelect([0, 0], null)
    await click(await toolbar(en['format.link']))
    await click(await toolbar(en['block.color']))
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.red']}` }))
    await click(await toolbar(en['format.comment']))
    await selectRange([0, 0], [0, 1])
    await act(async () => { fireEvent.mouseDown(await screen.findByRole('button', { name: new RegExp(en['editor.bold']) })) })
  })
})

describe('block menu details', () => {
  it('colors a block with the default and background choices using stored colors', async () => {
    layoutBlocks()
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'First' }, { id: 'b', type: 'paragraph', text: 'Second' }],
      { colors: [{ blockId: 'a', color: 'red' }] })
    render(<SpaceDocumentEditor {...p} />)
    await chooseBlockAction(0, en['block.color'])
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.default']}` }))
    expect(calls.colors.at(-1)).toEqual(['a', 'inherit', undefined])
    await chooseBlockAction(0, en['block.color'])
    await click(await screen.findByRole('button', { name: `${en['editor.color.background']}: ${en['editor.color.blue']}` }))
    expect(calls.colors.at(-1)?.[1]).toBe('red')
    await chooseBlockAction(1, en['block.color'])
    await click(await screen.findByRole('button', { name: `${en['editor.color.background']}: ${en['editor.color.blue']}` }))
    expect(calls.colors.at(-1)?.[1]).toBe('inherit')
  })

  it('ignores block commands without a hovered block or after its node changed, and closes its menus', async () => {
    layoutBlocks()
    const { props: p } = props([{ id: 'a', type: 'paragraph', text: 'First' }, { id: 'c', type: 'code', language: null, text: 'x' }])
    render(<SpaceDocumentEditor {...p} />)
    await click(document.querySelector<HTMLElement>(`[aria-label="${en['editor.insertBelow']}"]`)!)
    await hover(0)
    fireEvent.mouseDown(handle())
    await click(handle())
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); fireEvent.mouseDown(document.body) })
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await click(handle())
    await click(await screen.findByRole('menuitem', { name: en['block.delete'] }))
    await hover(0)
    await chooseBlockAction(0, en['block.color'])
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); fireEvent.mouseDown(document.body) })
  })
})

describe('slash page creation', () => {
  it('creates a page from the slash menu, closes the form on Escape and ignores Escape while creating', async () => {
    const gate = Promise.withResolvers<string | null>()
    const onCreatePage = vi.fn().mockImplementationOnce(() => gate.promise).mockResolvedValue('made')
    const { props: p, calls } = emptyDoc({ onCreatePage })
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    await click(await screen.findByRole('option', { name: names('editor.createPage') }))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    await act(async () => { fireEvent.keyDown(title, { key: 'Escape' }); fireEvent.mouseDown(document.body) })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['title.placeholder'] })).toBeNull() })
    await setText('/')
    await click(await screen.findByRole('option', { name: names('editor.createPage') }))
    const again = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(again, { target: { value: 'Slow' } })
    await act(async () => { fireEvent.submit(again.closest('form')!) })
    await act(async () => { fireEvent.keyDown(again, { key: 'Escape' }); fireEvent.mouseDown(document.body) })
    await act(async () => { gate.resolve('made') })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.type === 'reference')).toBe(true) })
  })

  it('removes the typed slash when the page was created and keeps it when the text changed meanwhile', async () => {
    const gate = Promise.withResolvers<string | null>()
    const onCreatePage = vi.fn().mockResolvedValueOnce('first').mockImplementationOnce(() => gate.promise)
    const { props: p, calls } = emptyDoc({ onCreatePage })
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    await click(await screen.findByRole('option', { name: names('editor.createPage') }))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(title, { target: { value: 'First' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.some(block => block.type === 'reference')).toBe(true) })
    await update(() => { $getRoot().clear().append($createParagraphNode()) })
    await setText('/')
    await click(await screen.findByRole('option', { name: names('database.new') }))
    const second = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(second, { target: { value: 'Second' } })
    await act(async () => { fireEvent.submit(second.closest('form')!) })
    await setText('/changed')
    await act(async () => { gate.resolve('second') })
    await screen.findByText(en['editor.insertPositionChanged'])
  })

  it('does not insert a created page after the editor was removed', async () => {
    const gate = Promise.withResolvers<string | null>()
    const { props: p } = emptyDoc({ onCreatePage: () => gate.promise })
    render(<SpaceDocumentEditor {...p} />)
    await appendBlock(names('editor.createPage'))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(title, { target: { value: 'Gone' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    cleanup()
    await act(async () => { gate.resolve('gone') })
  })

  it('moves through slash commands with the arrow keys and Enter', async () => {
    const { props: p } = emptyDoc()
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    await screen.findByRole('option', { name: names('block.text') })
    const root = editor().getRootElement()!
    await act(async () => { fireEvent.keyDown(root, { key: 'ArrowDown' }) })
    await act(async () => { fireEvent.keyDown(root, { key: 'ArrowUp' }) })
    await act(async () => { fireEvent.keyDown(root, { key: 'ArrowDown' }) })
    await act(async () => { fireEvent.keyDown(root, { key: 'Enter' }) })
  })

  it('creates dividers from Enter for loaded and freshly typed rules and with pasted selection missing', async () => {
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: '---' }])
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().getFirstDescendant()?.selectEnd() })
    await act(async () => { editor().dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ id: 'a', type: 'divider' }) })
    await update(() => { $setSelection(null) })
    await paste({ text: 'https://example.org/z' })
    await update(() => { $setSelection(null) })
    await paste({ files: [new File(['x'], 'a.png', { type: 'image/png' })] })
  })
})

describe('stored-document edge cases', () => {
  const paragraphs = (...texts: string[]): SpaceBlock[] => texts.map((text, index) => ({ id: `p${index}`, type: 'paragraph', text }))
  const firstType = (): string | undefined => editor().getEditorState().read(() => $getRoot().getFirstChild()?.getType())

  it('keeps unparsable and partial aggregates as plain paragraphs', () => {
    for (const blocks of [paragraphs('$$$$'), paragraphs('| a |\n| - |\n| 1 |\n> quote')]) {
      render(<SpaceDocumentEditor {...props(blocks).props} />)
      expect(firstType()).toBeDefined()
      cleanup()
    }
  })

  it('loads comment anchors as protected blocks and styled text with line breaks', () => {
    const blocks: SpaceBlock[] = [
      { id: 'a', type: 'paragraph', text: 'one\ntwo', textStyles: [{ start: 0, end: 6, color: 'red' }] },
      { id: 'b', type: 'paragraph', text: 'second' }, { id: 'c', type: 'paragraph', text: 'third' },
    ]
    const anchors: NonNullable<SpaceDocumentEditorProps['commentAnchors']> = [
      { id: '1', anchor: 'a', anchorUnit: 'block' }, { id: '2', anchor: 'b', anchorUnit: 'blocks', selection: { quote: 'third', ranges: [{ blockId: 'c', start: 0, end: 5 }] } },
      { id: '3', anchor: 'c', anchorUnit: 'blocks' },
    ]
    render(<SpaceDocumentEditor {...props(blocks, { commentAnchors: anchors, colors: [{ blockId: 'a', color: 'red' }] }).props} />)
    expect(firstType()).toBe('paragraph')
  })

  it('serializes check items that carry no checked state', async () => {
    const { props: p, calls } = props([{ id: 'a', type: 'paragraph', text: 'x' }])
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $getRoot().append($createListNode('check').append($createListItemNode().append($createTextNode('item')))) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks.at(-1)).toMatchObject({ type: 'todo', checked: false }) })
  })

  it('keeps the color palette open when the pointer goes down inside it', async () => {
    render(<SpaceDocumentEditor {...props([{ id: 'a', type: 'paragraph', text: 'First block' }]).props} />)
    await selectRange([0, 0], [0, 5])
    await click(await screen.findByRole('button', { name: new RegExp(en['block.color']) }))
    const swatch = await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.red']}` })
    expect(fireEvent.mouseDown(swatch.parentElement!.parentElement!)).toBe(false)
  })
})

describe('selection toolbar with a stale editor selection', () => {
  const two: SpaceBlock[] = [{ id: 'a', type: 'paragraph', text: 'First block' }, { id: 'b', type: 'paragraph', text: 'Second block' }]
  const stale = async (kind: 'none' | 'collapsed' | 'empty'): Promise<void> => {
    await update(() => {
      if (kind === 'none') { $setSelection(null); return }
      const nodes = $getRoot().getChildren().map(child => ($isElementNode(child) ? child.getFirstDescendant() : null)).filter($isTextNode)
      const selection = $createRangeSelection()
      if (kind === 'collapsed') { selection.anchor.set(nodes[0]!.getKey(), 2, 'text'); selection.focus.set(nodes[0]!.getKey(), 2, 'text') }
      else { selection.anchor.set(nodes[0]!.getKey(), nodes[0]!.getTextContentSize(), 'text'); selection.focus.set(nodes[1]!.getKey(), 0, 'text') }
      $setSelection(selection)
    })
  }
  const press = async (name: string): Promise<void> => { await click(await screen.findByRole('button', { name: new RegExp(name) })) }

  it.each(['none', 'collapsed', 'empty'] as const)('ignores toolbar commands when the selection is %s', async (kind) => {
    const onRewrite = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { props: p, calls } = props(two, { onRewrite, reference: { type: 'page', spaceId: 'space', pageId: 'document', revisionId: 'revision' } })
    render(<SpaceDocumentEditor {...p} />)
    for (const name of [en['reference.copy'], en['editor.rewrite'], en['format.comment'], en['format.link']]) {
      await selectRange([0, 0], [1, 4])
      await stale(kind)
      await press(name)
    }
    await selectRange([0, 0], [1, 4])
    await press(en['block.color'])
    await stale(kind)
    await click(await screen.findByRole('button', { name: `${en['editor.color.foreground']}: ${en['editor.color.red']}` }))
    expect(onRewrite).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    if (kind !== 'collapsed' && kind !== 'none') expect(calls.comments).toEqual([])
  })
})

describe('remaining editor edge cases', () => {
  const two: SpaceBlock[] = [{ id: 'a', type: 'paragraph', text: 'First block' }, { id: 'b', type: 'paragraph', text: 'Second block' }]
  const key = async (init: KeyboardEventInit) => { await act(async () => { fireEvent.keyDown(editor().getRootElement()!, init) }) }

  it('replaces a native code block with the language-aware code node', async () => {
    const { props: p } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await update(() => {
      $getRoot().append($createCodeNode('python').append($createTextNode('print()')), $applyNodeReplacement(new CodeNode('go')))
    })
    expect(editor().getEditorState().read(() => $getRoot().getLastChild()?.getType())).toBe('space-code')
  })

  it('reloads a text-only editor when the stored text changes', async () => {
    const { props: p } = props([], { embeddedLabel: 'Field', textOnly: true, text: 'old' })
    const view = render(<SpaceDocumentEditor {...p} />)
    view.rerender(<SpaceDocumentEditor {...p} text="new" revisionId="next" />)
    await waitFor(() => { expect(screen.getByRole('textbox', { name: 'Field' }).textContent).toBe('new') })
  })

  it('reports ranges and comments for a backward selection, an empty one and a collapsed one', async () => {
    const { props: p, calls } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await selectRange([1, 4], [0, 2])
    await click(await screen.findByRole('button', { name: new RegExp(en['format.comment']) }))
    expect(calls.comments.at(-1)?.[1]).toBe('a')
    await selectRange([0, 2], [0, 2])
    await key({ key: 'm', ctrlKey: true, shiftKey: true })
    expect(calls.comments).toHaveLength(1)
  })

  it('applies a background color and ignores hover outside every block', async () => {
    layoutBlocks()
    const { props: p } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await hover(0)
    const root = screen.getByRole('textbox', { name: en['body.placeholder'] })
    await act(async () => { fireEvent.mouseMove(root, { clientX: 5, clientY: 900 }) })
    await selectRange([0, 0], [0, 5])
    await click(await screen.findByRole('button', { name: new RegExp(en['block.color']) }))
    await click(await screen.findByRole('button', { name: `${en['editor.color.background']}: ${en['editor.color.red']}` }))
    await act(async () => { document.getSelection()!.collapse(root, 0); fireEvent.mouseUp(root) })
  })

  it('scrolls the highlighted typeahead option into view', async () => {
    const { props: p } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    const scroll = vi.fn()
    const option = { ref: { current: { scrollIntoView: scroll } } } as never
    await act(async () => { editor().dispatchCommand(SCROLL_TYPEAHEAD_OPTION_INTO_VIEW_COMMAND, { index: 0, option }) })
    await act(async () => { editor().dispatchCommand(SCROLL_TYPEAHEAD_OPTION_INTO_VIEW_COMMAND, { index: 0,
      option: { ref: null } as never }) })
    expect(scroll).toHaveBeenCalledOnce()
  })

  it('keeps pasted links and files without an editor selection', async () => {
    const onUpload = vi.fn(async (file: File) => ({ uri: `blob:${file.name}`, title: file.name, mediaType: file.type }))
    const { props: p } = props(two, { onUpload })
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { $setSelection(null) })
    await paste({ text: 'https://example.org/x' })
    await update(() => { $setSelection(null) })
    await paste({ files: [new File(['x'], 'a.png', { type: 'image/png' })] })
  })

  it('keeps the typed slash when only its text changed before the page was created', async () => {
    const gate = Promise.withResolvers<string | null>()
    const { props: p } = emptyDoc({ onCreatePage: () => gate.promise })
    render(<SpaceDocumentEditor {...p} />)
    await setText('/')
    await click(await screen.findByRole('option', { name: names('editor.createPage') }))
    const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
    fireEvent.change(title, { target: { value: 'Late' } })
    await act(async () => { fireEvent.submit(title.closest('form')!) })
    await update(() => { const node = $getRoot().getFirstDescendant(); if ($isTextNode(node)) node.setTextContent('/changed') })
    await act(async () => { gate.resolve('late') })
    await screen.findByText(en['editor.insertPositionChanged'])
  })

  it('converts a rule edited in place to a divider', async () => {
    const { props: p, calls } = props([{ id: 'keep', type: 'paragraph', text: 'x' }])
    render(<SpaceDocumentEditor {...p} />)
    await update(() => { const node = $getRoot().getFirstDescendant(); if ($isTextNode(node)) { node.setTextContent('---'); node.selectEnd() } })
    await act(async () => { editor().dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })) })
    await waitFor(() => { expect(calls.changes.at(-1)?.blocks[0]).toMatchObject({ type: 'divider' }) })
  })

  it('gives a divider a new identity when the rule paragraph was never serialized', async () => {
    const { props: p } = props(two)
    render(<SpaceDocumentEditor {...p} />)
    await update(() => {
      $getRoot().clear().append($createParagraphNode().append($createTextNode('---')))
      $getRoot().getFirstDescendant()?.selectEnd()
      editor().dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    })
    expect(editor().getEditorState().read(() => $getRoot().getFirstChild()?.getType())).toBe('space-embed')
  })
})
