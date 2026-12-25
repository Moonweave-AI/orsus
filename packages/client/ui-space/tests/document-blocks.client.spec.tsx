// @vitest-environment jsdom
/** Every editable block kind: its fields, pickers, uploads, keyboard handling and synced source rendering. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { $createParagraphNode, $createTextNode, $getRoot, getNearestEditorFromDOMNode } from 'lexical'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpaceDocumentBlock, SpaceValuePicker } from '../src/client/SpaceDocumentBlocks.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

// Class names are absent so every optional stylesheet class falls back to its default.
vi.mock('../src/client/SpaceDocumentBlocks.module.css', () => ({ default: {} }))

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
const page = (id: string, title: string, extra: object = {}) => ({ id, title, headRevisionId: `${id}-head`, kind: 'content' as const, ...extra })
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

interface Mounted { readonly changes: SpaceBlock[]; readonly onOpen: ReturnType<typeof vi.fn>; readonly onRun: ReturnType<typeof vi.fn> }
function mount(initial: SpaceBlock, extra: Partial<Parameters<typeof SpaceDocumentBlock>[0]> = {}): Mounted {
  const changes: SpaceBlock[] = []
  const onOpen = vi.fn(), onRun = vi.fn()
  function Host() {
    const [block, setBlock] = useState<SpaceBlock>(initial)
    return <SpaceDocumentBlock block={block} pages={[]} revisions={[]} agents={[]} locked={false} t={t}
      onChange={(next) => { changes.push(next); setBlock(next) }} onOpen={onOpen} onRun={onRun} {...extra} />
  }
  render(<Host />)
  return { changes, onOpen, onRun }
}
async function typeInNested(index: number, text: string): Promise<void> {
  const editors = screen.getAllByRole('textbox').map(element => getNearestEditorFromDOMNode(element)).filter(value => value !== null)
  await act(async () => {
    editors[index]!.update(() => { $getRoot().clear().append($createParagraphNode().append($createTextNode(text))) }, { discrete: true })
  })
}

describe('text-only and structural blocks', () => {
  it.each([
    { id: 'p', type: 'paragraph', text: 'x' }, { id: 'h', type: 'heading', level: 1, text: 'x' }, { id: 'q', type: 'quote', text: 'x' },
    { id: 'l', type: 'list', ordered: false, text: 'x' }, { id: 't', type: 'todo', checked: false, text: 'x' }, { id: 'c', type: 'code', language: null, text: 'x' },
  ] as const)('leaves a $type block to the text editor', (block) => {
    mount(block)
    expect(document.body.textContent).toBe('')
  })

  it('draws a divider', () => {
    mount({ id: 'd', type: 'divider' })
    expect(document.querySelector('hr')).not.toBeNull()
  })

  it('draws a linked content block and a diagram block', () => {
    mount({ id: 'lc', type: 'linkedContent', url: '', label: 'Linked', display: 'card', width: 'full' })
    cleanup()
    mount({ id: 'dg', type: 'diagram', format: 'mermaid', source: 'graph TD;A-->B', title: 'Flow', width: 'full' })
  })
})

describe('reference-like blocks', () => {
  it('selects and opens a database', async () => {
    const pages = [page('db', 'Measurements', { organizationRole: 'database' }), page('other', 'Notes')]
    const m = mount({ id: 'b', type: 'databaseView', databasePageId: 'db', viewId: 'view' }, { pages })
    await click(screen.getByRole('button', { name: en['block.openDatabase'] }))
    expect(m.onOpen).toHaveBeenCalledWith('db')
    await click(screen.getByRole('button', { name: en['block.databasePage'] }))
    await click(await screen.findByRole('menuitem', { name: 'Measurements' }))
    expect(m.changes.at(-1)).toMatchObject({ databasePageId: 'db', viewId: null })
    cleanup()
    mount({ id: 'b', type: 'databaseView', databasePageId: 'gone', viewId: null }, { pages })
    expect(screen.getByRole('button', { name: en['block.openDatabase'] }).hasAttribute('disabled')).toBe(true)
  })

  it('selects and opens a referenced page', async () => {
    const m = mount({ id: 'r', type: 'reference', pageId: 'a' }, { pages: [page('a', 'Alpha'), page('b', 'Task', { kind: 'task' })] })
    await click(screen.getByRole('button', { name: en['nav.open'] }))
    expect(m.onOpen).toHaveBeenCalledWith('a')
    await click(screen.getByRole('button', { name: en['block.sourcePage'] }))
    await click(await screen.findByRole('menuitem', { name: 'Task' }))
    expect(m.changes.at(-1)).toMatchObject({ pageId: 'b' })
  })

  it('selects an agent and opens its chat, disabled for an unknown agent', async () => {
    const agents = [{ id: 'a1', name: 'Reviewer', pageId: 'agent-page' }]
    const m = mount({ id: 'e', type: 'agentEmbed', agentId: 'a1' }, { agents })
    await click(screen.getByRole('button', { name: en['agent.chat'] }))
    expect(m.onOpen).toHaveBeenCalledWith('agent-page')
    await click(screen.getByRole('button', { name: en['agent.recipient'] }))
    await click(await screen.findByRole('menuitem', { name: 'Reviewer' }))
    expect(m.changes.at(-1)).toMatchObject({ agentId: 'a1' })
    cleanup()
    mount({ id: 'e', type: 'agentEmbed', agentId: 'gone' }, { agents })
    expect(screen.getByRole('button', { name: en['agent.chat'] }).hasAttribute('disabled')).toBe(true)
  })
})

describe('button blocks', () => {
  it('runs a task, opens a page and is disabled without an action', async () => {
    const run = mount({ id: 'b', type: 'button', label: '', action: { kind: 'start-task', taskPageId: 'task' } })
    await click(screen.getByRole('button', { name: en['editor.block.button'] }))
    expect(run.onRun).toHaveBeenCalledWith('task')
    cleanup()
    const open = mount({ id: 'b', type: 'button', label: 'Go', action: { kind: 'open-page', pageId: 'p' } })
    await click(screen.getByRole('button', { name: 'Go' }))
    expect(open.onOpen).toHaveBeenCalledWith('p')
    cleanup()
    mount({ id: 'b', type: 'button', label: 'Go', action: null })
    expect(screen.getByRole('button', { name: 'Go' }).hasAttribute('disabled')).toBe(true)
  })

  it('edits the label and chooses, then clears, a destination for each action kind', async () => {
    const pages = [page('p', 'Alpha'), page('t', 'Task', { kind: 'task' })]
    const m = mount({ id: 'b', type: 'button', label: 'Go', action: null }, { pages })
    await click(screen.getByRole('button', { name: en['block.action'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['block.buttonLabel'] }), { target: { value: 'Run it' } })
    expect(m.changes.at(-1)).toMatchObject({ label: 'Run it' })
    const destination = () => screen.getAllByRole('button', { name: en['block.sourcePage'] }).at(-1)!
    await click(destination())
    await click(await screen.findByRole('menuitem', { name: 'Alpha' }))
    expect(m.changes.at(-1)).toMatchObject({ action: { kind: 'open-page', pageId: 'p' } })
    await click(screen.getAllByRole('button', { name: new RegExp(`^${en['block.action']}`) }).at(-1)!)
    await click(screen.getByRole('menuitem', { name: en['run.start'] }))
    await click(destination())
    expect(screen.queryByRole('menuitem', { name: 'Alpha' })).toBeNull()
    await click(await screen.findByRole('menuitem', { name: 'Task' }))
    expect(m.changes.at(-1)).toMatchObject({ action: { kind: 'start-task', taskPageId: 't' } })
  })

  it('hides the settings from a locked block', () => {
    mount({ id: 'b', type: 'button', label: 'Go', action: null }, { locked: true })
    expect(screen.queryByRole('button', { name: en['block.action'] })).toBeNull()
  })
})

describe('container and table blocks', () => {
  it('picks a callout icon', async () => {
    const m = mount({ id: 'c', type: 'callout', tone: 'info', text: '', icon: 'icon:IconInfoOutlineRegular' })
    await click(screen.getByRole('button', { name: en['page.icon'] }))
    await click(await screen.findByRole('button', { name: en['page.removeIcon'] }))
    expect(m.changes.at(-1)).toMatchObject({ icon: null })
  })

  it('folds a toggle and edits its heading', async () => {
    const m = mount({ id: 't', type: 'toggle', text: 'Summary', children: [] })
    const toggle = screen.getByRole('button', { name: en['editor.block.toggle'] })
    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    await typeInNested(0, 'New heading')
    expect(m.changes.at(-1)).toMatchObject({ type: 'toggle', text: 'New heading' })
  })

  it('edits both columns', async () => {
    const m = mount({ id: 'c', type: 'columns', left: 'a', right: 'b' })
    await typeInNested(0, 'left text')
    expect(m.changes.at(-1)).toMatchObject({ left: 'left text' })
    await typeInNested(1, 'right text')
    expect(m.changes.at(-1)).toMatchObject({ right: 'right text' })
  })

  it('edits a cell and grows a table, including one without rows', async () => {
    const m = mount({ id: 'tb', type: 'table', rows: [['a', 'b'], ['c', 'd']] })
    await typeInNested(3, 'edited')
    expect(m.changes.at(-1)).toMatchObject({ rows: [['a', 'b'], ['c', 'edited']] })
    await click(screen.getByRole('button', { name: en['editor.addRow'] }))
    expect((m.changes.at(-1) as { rows: string[][] }).rows.at(-1)).toEqual(['', ''])
    await click(screen.getByRole('button', { name: en['editor.addColumn'] }))
    expect((m.changes.at(-1) as { rows: string[][] }).rows[0]).toHaveLength(3)
    cleanup()
    const empty = mount({ id: 'tb', type: 'table', rows: [] })
    await click(screen.getByRole('button', { name: en['editor.addRow'] }))
    expect(empty.changes.at(-1)).toMatchObject({ rows: [['']] })
  })

  it('hides the table tools from a locked table', () => {
    mount({ id: 'tb', type: 'table', rows: [['a']] }, { locked: true })
    expect(screen.queryByRole('button', { name: en['editor.addRow'] })).toBeNull()
  })
})

describe('media blocks', () => {
  it('opens an image lightbox and shows its caption', async () => {
    mount({ id: 'i', type: 'image', uri: 'https://example.test/a.png', title: 'Caption' })
    await click(screen.getByRole('button', { name: en['editor.imageExpand'] }))
    expect(screen.getAllByRole('img', { name: 'Caption' }).length).toBeGreaterThan(1)
    expect(screen.getByText('Caption', { selector: 'figcaption' })).toBeTruthy()
  })

  it('plays a video, resolves a stored blob and withholds an unsafe address', () => {
    mount({ id: 'v', type: 'video', uri: 'https://example.test/v.mp4' })
    expect(document.querySelector('video')).not.toBeNull()
    cleanup()
    mount({ id: 'f', type: 'file', uri: 'space-blob:1', title: 'Report' }, { resources: { 'space-blob:1': 'blob:http://localhost/1' } })
    expect(screen.getAllByRole('link', { name: /Report|Download/u }).length).toBeGreaterThan(0)
    cleanup()
    mount({ id: 'f', type: 'file', uri: 'space-blob:2', title: 'Report' })
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    mount({ id: 'f', type: 'file', uri: 'javascript:alert(1)', title: 'Bad' })
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('draws a bookmark as a card, a mention, an embed and a plain link', () => {
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: '', description: 'About it', display: 'bookmark' })
    expect(screen.getByText('About it')).toBeTruthy()
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: 'Named', display: 'bookmark' })
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: 'Named', display: 'mention' })
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: 'Named', display: 'link' })
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: '', display: 'embed' })
    expect(document.querySelector('iframe')?.getAttribute('title')).toBe('https://example.test/a')
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: 'Embedded', display: 'embed' })
    expect(document.querySelector('iframe')?.getAttribute('title')).toBe('Embedded')
    cleanup()
    mount({ id: 'b', type: 'bookmark', uri: 'ftp://example.test/a', title: 'Plain' })
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('edits the caption of a media block and hides the editing controls when locked', () => {
    const m = mount({ id: 'i', type: 'image', uri: 'https://example.test/a.png', title: '' })
    fireEvent.click(screen.getByRole('button', { name: en['editor.link'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['editor.caption'] }), { target: { value: 'New caption' } })
    expect(m.changes.at(-1)).toMatchObject({ title: 'New caption' })
    fireEvent.click(screen.getByRole('button', { name: en['editor.link'] }))
    expect(screen.queryByRole('textbox', { name: en['external.uri'] })).toBeNull()
    cleanup()
    mount({ id: 'i', type: 'image', uri: '', title: '' }, { locked: true })
    expect(screen.queryByRole('button', { name: en['editor.link'] })).toBeNull()
  })

  describe('uploads', () => {
    const choose = (accept: string | null, files: File[] | null) => {
      const input = document.querySelector<HTMLInputElement>('input[type=file]') as HTMLInputElement
      expect(input.getAttribute('accept')).toBe(accept)
      Object.defineProperty(input, 'files', { configurable: true, value: files })
      fireEvent.change(input)
    }

    it('stores an uploaded file, naming an untitled block after it', async () => {
      const onUpload = vi.fn(async () => ({ uri: 'space-blob:9', title: 'photo.png', mediaType: 'image/png' }))
      const m = mount({ id: 'i', type: 'image', uri: '', title: '' }, { onUpload })
      choose('image/*', null)
      expect(onUpload).not.toHaveBeenCalled()
      choose('image/*', [new File(['x'], 'photo.png')])
      await waitFor(() => { expect(m.changes.at(-1)).toMatchObject({ uri: 'space-blob:9', title: 'photo.png' }) })
    })

    it('keeps a typed caption, uses the video and file pickers and opens the picker from its button', async () => {
      const onUpload = vi.fn(async () => ({ uri: 'space-blob:1', title: 'clip.mp4', mediaType: 'video/mp4' }))
      const m = mount({ id: 'v', type: 'video', uri: '' }, { onUpload })
      choose('video/*', [new File(['x'], 'clip.mp4')])
      await waitFor(() => { expect(m.changes.at(-1)).toMatchObject({ uri: 'space-blob:1' }) })
      cleanup()
      const file = mount({ id: 'f', type: 'file', uri: '', title: 'Mine' }, { onUpload })
      const click = vi.spyOn(document.querySelector('input[type=file]') as HTMLInputElement, 'click')
      fireEvent.click(screen.getByRole('button', { name: en['editor.mediaUpload'] }))
      expect(click).toHaveBeenCalledOnce()
      choose(null, [new File(['x'], 'a.pdf')])
      await waitFor(() => { expect(file.changes.at(-1)).toMatchObject({ uri: 'space-blob:1', title: 'Mine' }) })
    })

    it('reports a refused upload and an upload that throws', async () => {
      const onUpload = vi.fn<NonNullable<Parameters<typeof SpaceDocumentBlock>[0]['onUpload']>>().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'))
      mount({ id: 'f', type: 'file', uri: '', title: '' }, { onUpload })
      choose(null, [new File(['x'], 'a.pdf')])
      expect((await screen.findByRole('alert')).textContent).toBe(en['editor.mediaFailed'])
      choose(null, [new File(['x'], 'a.pdf')])
      await waitFor(() => { expect(onUpload).toHaveBeenCalledTimes(2) })
      expect((await screen.findByRole('alert')).textContent).toBe(en['editor.mediaFailed'])
    })

    it('offers no upload for a bookmark and shows a stored blob address as empty', () => {
      mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: 'B' }, { onUpload: vi.fn() })
      fireEvent.click(screen.getByRole('button', { name: en['editor.link'] }))
      expect(document.querySelector('input[type=file]')).toBeNull()
      cleanup()
      mount({ id: 'f', type: 'file', uri: 'space-blob:1', title: 'F' })
      fireEvent.click(screen.getByRole('button', { name: en['editor.link'] }))
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: en['external.uri'] }).value).toBe('')
    })
  })
})

describe('equation blocks', () => {
  it('edits the source and closes with Ctrl+Enter, Escape or blur but not plain Enter, other keys or composition', async () => {
    const m = mount({ id: 'e', type: 'equation', text: 'x^2' })
    const open = async () => { await click(screen.getByRole('button', { name: en['slash.formula'] })) }
    await open()
    const field = () => screen.getByRole('textbox', { name: en['slash.formula'] })
    fireEvent.change(field(), { target: { value: 'y^2' } })
    expect(m.changes.at(-1)).toMatchObject({ text: 'y^2' })
    fireEvent.keyDown(field(), { key: 'a' })
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    expect(field()).toBeTruthy()
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull()
    await open()
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true })
    await open()
    fireEvent.keyDown(field(), { key: 'Escape' })
    await open()
    fireEvent.blur(field())
    expect(screen.queryByRole('textbox', { name: en['slash.formula'] })).toBeNull()
  })

  it('cannot be edited when locked', () => {
    mount({ id: 'e', type: 'equation', text: 'x' }, { locked: true })
    expect(screen.getByRole('button', { name: en['slash.formula'] }).hasAttribute('disabled')).toBe(true)
  })
})

describe('SpaceValuePicker', () => {
  const options = [{ id: 'a', label: 'Alpha', icon: null }, { id: 'b', label: 'Beta', icon: null }]
  it('chooses the first match on Enter, closes on Escape and says when nothing matches', async () => {
    const onSelect = vi.fn()
    render(<SpaceValuePicker value="b" label="Pick" options={options} locked={false} t={t} onSelect={onSelect} />)
    await click(screen.getByRole('button', { name: 'Pick' }))
    const search = await screen.findByRole('textbox', { name: en['picker.search'] })
    fireEvent.keyDown(search, { key: 'x' })
    fireEvent.change(search, { target: { value: 'nothing' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.getByText(en['property.noOptions'])).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.change(search, { target: { value: 'alp' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('a')
    await click(screen.getByRole('button', { name: 'Pick' }))
    fireEvent.keyDown(await screen.findByRole('textbox', { name: en['picker.search'] }), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['picker.search'] })).toBeNull() })
  })

  it('shows the current value as text when locked and keeps embedded choices inline', async () => {
    const { rerender } = render(<SpaceValuePicker value="a" label="Pick" options={options} locked t={t} onSelect={() => {}} />)
    expect(screen.getByText('Alpha')).toBeTruthy()
    rerender(<SpaceValuePicker value="" label="Pick" options={options} locked t={t} onSelect={() => {}} />)
    expect(screen.getByText('Pick')).toBeTruthy()
    rerender(<SpaceValuePicker value="" label="Pick" options={options} locked={false} embedded t={t} onSelect={() => {}} />)
    await click(screen.getByRole('button', { name: 'Pick' }))
    expect(within(document.body).getByRole('textbox', { name: en['picker.search'] })).toBeTruthy()
  })
})

describe('synced blocks', () => {
  const pages = [page('src', 'Source')]
  const synced = (blocks: SpaceBlock[], blockId: string, extra: object = {}) =>
    mount({ id: 's', type: 'synced', sourcePageId: 'src', blockId }, { pages, revisions: [{ id: 'src-head', blocks }], ...extra })

  it.each([
    [{ id: 'x', type: 'paragraph', text: 'Plain words' }, 'Plain words'],
    [{ id: 'x', type: 'heading', level: 3, text: 'Big words' }, 'Big words'],
    [{ id: 'x', type: 'list', ordered: true, text: 'First item' }, 'First item'],
    [{ id: 'x', type: 'list', ordered: false, text: 'Bullet item' }, 'Bullet item'],
    [{ id: 'x', type: 'todo', checked: true, text: 'Done item' }, 'Done item'],
    [{ id: 'x', type: 'todo', checked: false, text: 'Open item' }, 'Open item'],
    [{ id: 'x', type: 'code', language: null, text: 'const a = 1' }, 'const a = 1'],
  ] as const)('shows a synced %#', (block, text) => {
    synced([block], 'x', { locked: true })
    expect(document.body.textContent).toContain(text)
  })

  it('names a source page that is missing and offers no block choices for it', async () => {
    mount({ id: 's', type: 'synced', sourcePageId: 'absent', blockId: 'x' }, { pages })
    expect(screen.getByRole('button', { name: en['block.openSource'] })).toBeTruthy()
    await click(screen.getByRole('button', { name: en['block.sourceBlock'] }))
    expect(await screen.findByText(en['property.noOptions'])).toBeTruthy()
  })

  it('shows an image from its source through the shared block renderer', () => {
    synced([{ id: 'x', type: 'image', uri: 'https://example.test/a.png', title: 'Shared image' }], 'x', { locked: true })
    expect(screen.getByRole('img', { name: 'Shared image' })).toBeTruthy()
  })

  it('labels source choices by text, title, label or type and opens the source', async () => {
    const m = synced([
      { id: 'a', type: 'paragraph', text: '' }, { id: 'b', type: 'image', uri: 'https://example.test/a.png', title: 'Pic' },
      { id: 'c', type: 'button', label: 'Press', action: null }, { id: 'd', type: 'divider' },
    ], 'a')
    await click(screen.getByRole('button', { name: en['block.sourceBlock'] }))
    for (const label of [en['block.text'], 'Pic', 'Press', en['editor.block.divider']]) expect(await screen.findByRole('menuitem', { name: label })).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Source' }))
    expect(m.onOpen).toHaveBeenCalledWith('src')
  })
})

describe('dismissal and nested content', () => {
  const dismiss = async (): Promise<void> => {
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); fireEvent.mouseDown(document.body); fireEvent.pointerDown(document.body) })
  }

  it('closes the callout icon menu and the button settings menu without a choice', async () => {
    mount({ id: 'c', type: 'callout', tone: 'info', text: '', icon: null })
    await click(screen.getByRole('button', { name: en['page.icon'] }))
    expect(screen.queryByRole('searchbox', { name: en['icon.searchIcons'] })).not.toBeNull()
    await dismiss()
    await waitFor(() => { expect(screen.queryByRole('searchbox', { name: en['icon.searchIcons'] })).toBeNull() })
    cleanup()
    mount({ id: 'b', type: 'button', label: 'Go', action: null })
    await click(screen.getByRole('button', { name: en['block.action'] }))
    expect(screen.queryByRole('textbox', { name: en['block.buttonLabel'] })).not.toBeNull()
    await dismiss()
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['block.buttonLabel'] })).toBeNull() })
  })

  it('closes an image lightbox from its close control', async () => {
    mount({ id: 'i', type: 'image', uri: 'https://example.test/a.png', title: 'Caption' })
    await click(screen.getByRole('button', { name: en['editor.imageExpand'] }))
    expect(screen.getAllByRole('img', { name: 'Caption' }).length).toBeGreaterThan(1)
    await click(screen.getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
    await waitFor(() => { expect(screen.getAllByRole('img', { name: 'Caption' }).length).toBe(1) })
  })

  it('offers the default link mode for a bookmark that never chose one', async () => {
    mount({ id: 'b', type: 'bookmark', uri: 'https://example.test/a', title: '' })
    await click(screen.getByRole('button', { name: en['editor.link'] }))
    expect(screen.getByRole('button', { name: en['editor.link'], expanded: false })).toBeTruthy()
  })

  it('draws an embedded block through a callout that contains one', () => {
    mount({ id: 'c', type: 'callout', tone: 'info', text: '', icon: null, children: [{ id: 'inner', type: 'divider' }] })
    expect(document.querySelector('hr')).not.toBeNull()
  })
})
