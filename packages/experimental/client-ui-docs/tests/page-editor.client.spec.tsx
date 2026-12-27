// @vitest-environment jsdom
/** What a page keeps across a reopen, a paste, an undo and an export. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { downloadDoc } from '../src/client/Dialogs.tsx'
import { mapTextOffset } from '../src/client/DocPage.tsx'
import { Docs } from '../src/client/Docs.tsx'
import { en } from '../src/client/locales.ts'
import { doc, fakeStore } from './store.support.client.ts'
import { normalizeEmbedUrl } from '../src/client/embed-providers.ts'
import { assetIds, embedAssets, packAssets, pageHtml, portableMarkdown, safeFileName } from '../src/client/export-page.ts'
import { findMatches } from '../src/client/find.tsx'
import { changedBlock, EditHistory } from '../src/client/history.ts'
import { parseBlocks, serializeBlocks, type Block } from '../src/client/markdown.ts'
import { markdownLink, pastedBlocks } from '../src/client/paste-blocks.ts'

const p = (id: string, text: string): Block => ({ id, type: 'p', text })
const clipboard = (plain: string, html = '') => ({ getData: (type: string) => (type === 'text/html' ? html : plain) })
const shape = (blocks: readonly Block[] | null) => blocks?.map(block => [block.type, block.text, block.indent ?? 0])

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(cleanup)

const t = makeTranslate(en)
const people = [{ id: 'ana', name: 'Ana', kind: 'human' as const, self: true }]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }

describe('undo on the page', () => {
  it('takes a deleted line back with the keyboard', async () => {
    const controller = new DocsController(fakeStore([doc('plan', { body: 'one\ntwo\n' })]).store as never, peopleSource)
    const edit = vi.spyOn(controller, 'edit')
    controller.select('plan')
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
    const grip = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>('[data-be-row] [draggable="true"]')
      if (found === null) throw new Error('page not shown')
      return found
    })
    fireEvent.click(grip)
    fireEvent.click(await view.findByRole('menuitem', { name: /^(Delete|删除)$/ }))
    expect(edit.mock.lastCall?.[1].map(block => block.text)).toEqual(['two'])
    fireEvent.keyDown(view.container.querySelector('[data-be-row] [data-be-text]') as HTMLElement, { key: 'z', ctrlKey: true })
    expect(edit.mock.lastCall?.[1].map(block => block.text)).toEqual(['one', 'two'])
  })
})

describe('naming a new page', () => {
  const open = (title: string, body: string) => {
    const controller = new DocsController(fakeStore([doc('plan', { title, body })]).store as never, peopleSource)
    controller.select('plan')
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    return render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
  }

  it('opens an empty unnamed page in its title and goes on in the text on Enter', async () => {
    const view = open(en['title.untitled'], '')
    const title = await view.findByLabelText(en['title.label'])
    await waitFor(() => { expect(document.activeElement).toBe(title) })
    fireEvent.keyDown(title, { key: 'Enter' })
    expect(document.activeElement).toBe(view.container.querySelector('[data-be-row] [data-be-text]'))
  })

  it('leaves a named or written page alone', async () => {
    const view = open('Plan', 'one\n')
    await view.findByLabelText(en['title.label'])
    expect(document.activeElement).toBe(document.body)
  })
})

describe('list depth', () => {
  it('survives a reopen and numbers each level on its own', () => {
    const text = '1. one\n  1. inner\n  2. inner two\n2. two\n  - [x] sub\n'
    const blocks = parseBlocks(text)
    expect(blocks.map(block => block.indent ?? 0)).toEqual([0, 1, 1, 0, 1])
    expect(serializeBlocks(blocks)).toBe(text)
  })
})

describe('undo history', () => {
  it('takes typing in one block back as one step and redoes it', () => {
    const history = new EditHistory()
    const start = [p('a', '')]
    history.record(start, [p('a', 'h')], 0)
    history.record([p('a', 'h')], [p('a', 'hi')], 100)
    history.record([p('a', 'hi')], [p('a', 'hi'), p('b', '')], 200)
    expect(history.step('undo', [p('a', 'hi'), p('b', '')])).toEqual([p('a', 'hi')])
    expect(history.step('undo', [p('a', 'hi')])).toEqual(start)
    expect(history.step('undo', start)).toBeUndefined()
    expect(history.step('redo', start)).toEqual([p('a', 'hi')])
    expect(changedBlock(start, [p('a', 'hi')])).toBe('a')
  })
})

describe('paste', () => {
  it('keeps headings, nested lists, marks and tables of a web page', () => {
    const html = '<h2>Title</h2><ul><li>one<ul><li><b>two</b></li></ul></li></ul><p>see <a href="https://example.com/a">this</a></p><table><tr><th>k</th></tr><tr><td>v</td></tr></table>'
    expect(shape(pastedBlocks(clipboard('Title one two', html)))).toEqual([
      ['h2', 'Title', 0], ['bullet', 'one', 0], ['bullet', '**two**', 1], ['p', 'see [this](https://example.com/a)', 0],
      ['table', '| k |\n| --- |\n| v |', 0],
    ])
  })

  it('reads Markdown from plain text and leaves plain words and single addresses to the editor', () => {
    expect(shape(pastedBlocks(clipboard('# A\n- b')))).toEqual([['h1', 'A', 0], ['bullet', 'b', 0]])
    expect(pastedBlocks(clipboard('just words'))).toBeNull()
    expect(pastedBlocks(clipboard('https://example.com/'))).toBeNull()
  })

  it('writes a link its own brackets cannot end early', () => {
    expect(markdownLink('a [b]', 'https://example.com/x_(y)')).toBe('[a  b](https://example.com/x_%28y%29)')
  })
})

describe('export', () => {
  const parsed = serializeBlocks([
    p('a', 'Text'), { id: 'b', type: 'callout', text: 'Note' }, { id: 'c', type: 'bullet', text: 'a' },
    { id: 'd', type: 'bullet', text: 'b', indent: 1 }, { id: 'e', type: 'bookmark', text: '{"url":"https://example.com/","title":"Site"}' },
  ])

  it('leaves no editor directive in Markdown or HTML', () => {
    const markdown = portableMarkdown(parsed, () => undefined)
    expect(markdown).toContain('> Note')
    expect(markdown).toContain('- a\n    - b')
    expect(markdown).toContain('[Site](https://example.com/)')
    expect(markdown).not.toContain(':::')
    const html = pageHtml('T', parsed, () => undefined)
    expect(html).toContain('<ul><li>a<ul><li>b</li></ul></li></ul>')
    expect(html).toContain('<a href="https://example.com/">Site</a>')
  })
})

function openPage(body: string) {
  const controller = new DocsController(fakeStore([doc('plan', { body })]).store as never, peopleSource)
  const edit = vi.spyOn(controller, 'edit')
  controller.select('plan')
  const useModel = <T,>(select: (model: DocsModel) => T): T =>
    select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
  const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
  return { view, edit }
}

describe('inside a block', () => {
  it('leaves undo in the field of a card to that field', async () => {
    const { view, edit } = openPage('one\ntwo\n:::embed {"url":"","caption":""}\n')
    const field = await waitFor(() => {
      const found = view.container.querySelector<HTMLInputElement>('[data-be-row] input[type="url"]')
      if (found === null) throw new Error('page not shown')
      return found
    })
    fireEvent.click(view.container.querySelector('[data-be-row] [draggable="true"]') as HTMLElement)
    fireEvent.click(await view.findByRole('menuitem', { name: /^(Delete|删除)$/ }))
    const writes = edit.mock.calls.length
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true })
    expect(edit.mock.calls).toHaveLength(writes)
  })

  it('keeps the content of a toggle in a column that is turned into text', async () => {
    const column = '<details open>\n<summary>Head</summary>\nhidden line\n</details>'
    const { view, edit } = openPage(`:::columns ${JSON.stringify({ cols: [column, 'x'] })}\n`)
    const grip = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>('[data-nested-editor] [draggable="true"]')
      if (found === null) throw new Error('column not shown')
      return found
    })
    fireEvent.click(grip)
    fireEvent.click(await view.findByRole('menuitem', { name: /Turn into/ }))
    fireEvent.click(await view.findByRole('menuitemradio', { name: /^Text$/ }))
    expect(edit.mock.lastCall?.[1][0]?.text).toContain('hidden line')
  })
})

describe('embedded pages', () => {
  it('refuses this computer, its network and the address Orsus is served from', () => {
    for (const url of [
      'http://localhost:3000/', 'http://127.1/', 'http://2130706433/a.pdf', 'https://192.168.1.1/', 'http://10.0.0.8/',
      'http://169.254.169.254/latest', 'http://[::1]/', 'http://[fd00::1]/', 'http://printer.local/', `${location.origin}/api`,
    ]) expect(normalizeEmbedUrl(url), url).toBeNull()
    expect(normalizeEmbedUrl('https://example.com/a')?.provider).toBe('generic')
    expect(normalizeEmbedUrl('https://10.example.com/')?.provider).toBe('generic')
  })
})

describe('nested blocks, export, find and fetched link data', () => {
  it('keeps a toggle inside a toggle through storing and reading again', () => {
    const inner = '<details>\n<summary>Inner</summary>\ndeep\n</details>'
    const text = serializeBlocks([{ id: 'a', type: 'toggle', text: 'Outer', body: `${inner}\nstill outer`, open: true }, p('b', 'after')])
    const read = parseBlocks(text)
    expect(read.map(block => [block.type, block.text])).toEqual([['toggle', 'Outer'], ['p', 'after']])
    expect(parseBlocks(read[0]?.body ?? '').map(block => [block.type, block.text])).toEqual([['toggle', 'Inner'], ['p', 'still outer']])
    expect(serializeBlocks(read)).toBe(text)
  })

  it('takes stored files into the export and leaves no internal address', () => {
    const ids = assetIds('![a](orsus://doc_asset/one)')
    expect(ids).toEqual(['one'])
    const packed = packAssets('![a](orsus://doc_asset/one)', [{ id: 'one', name: 'con', dataUrl: 'data:image/png;base64,eA==' }])
    expect(packed.body).not.toContain('orsus://')
    expect(packed.files.size).toBe(1)
    expect(embedAssets(pageHtml('T', packed.body, () => undefined), packed.files)).toContain('data:image/png;base64,eA==')
    expect(portableMarkdown('[Ana](orsus://person/ana)', () => undefined)).toContain('Ana')
    expect(portableMarkdown('[Ana](orsus://person/ana)', () => undefined)).not.toContain('orsus://')
    expect(safeFileName('a<b>:"c"/d?.')).not.toMatch(/[<>:"/\\|?*]|\.$/u)
  })

  it('finds text across formatting, in any case, and in fields', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div>Hel<strong>lo</strong> there</div><div>HELLO</div><input value="say hello">'
    expect(findMatches(root, 'hello')).toHaveLength(3)
    expect(findMatches(root, '')).toHaveLength(0)
  })

  it('takes fetched data back together with the paste', () => {
    const history = new EditHistory()
    history.record([p('a', '')], [p('a', 'link')], 0)
    history.record([p('a', 'link')], [p('a', 'link'), p('b', 'more')], 5_000)
    history.amend(block => (block.text === 'link' ? { ...block, text: 'Title' } : block))
    expect(history.step('undo', [p('a', 'Title'), p('b', 'more')])).toEqual([p('a', 'Title')])
    expect(history.step('undo', [p('a', 'Title')])).toEqual([p('a', '')])
  })
})

describe('text of another writer under the caret', () => {
  it('waits for a composition, then redraws only what changed and leaves the caret where it was', async () => {
    const world = fakeStore([doc('plan', { body: 'one\ntwo\n' })])
    const controller = new DocsController(world.store as never, peopleSource)
    controller.select('plan')
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
    const fields = () => [...view.container.querySelectorAll<HTMLElement>('[data-be-row] [data-be-text]')]
    await waitFor(() => { expect(fields()).toHaveLength(2) })
    const second = fields()[1] as HTMLElement
    second.focus()
    window.getSelection()?.collapse(second.firstChild, 2)
    fireEvent.compositionStart(second)
    world.store.read.mockResolvedValueOnce({ ok: true, value: { ...doc('plan', { rev: 2, headRevisionId: 'r2', body: 'ONE\nnew\ntwo\n' }), mayShare: true } })
    controller.sync('plan', 2)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fields().map(field => field.textContent)).toEqual(['one', 'two'])
    fireEvent.compositionEnd(second)
    await waitFor(() => { expect(fields().map(field => field.textContent)).toEqual(['ONE', 'new', 'two']) })
    expect(fields()[2]).toBe(second)
    expect(document.activeElement).toBe(second)
    expect(window.getSelection()?.focusOffset).toBe(2)
  })

  it('delivers waiting text and preserves composed characters when the field loses focus or the page is left without compositionend', async () => {
    const world = fakeStore([doc('plan', { body: 'one\ntwo\n' }), doc('other', { body: 'elsewhere\n' })])
    const controller = new DocsController(world.store as never, peopleSource)
    controller.select('plan')
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
    const fields = () => [...view.container.querySelectorAll<HTMLElement>('[data-be-row] [data-be-text]')]
    await waitFor(() => { expect(fields()).toHaveLength(2) })

    // 1. Continuous composition + blur (focusOut) while another writer's revision waits
    const second = fields()[1] as HTMLElement
    second.focus()
    fireEvent.compositionStart(second)
    second.textContent = 'two 拼音'
    controller.sync('plan', 2)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fields().map(field => field.textContent)).toEqual(['one', 'two 拼音'])

    world.store.act
      .mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
      .mockResolvedValueOnce({ ok: true, value: { headRevisionId: 'plan-r3' }, id: 'w', patches: [] })
    world.store.read.mockResolvedValue({
      ok: true,
      value: { ...doc('plan', { rev: 2, headRevisionId: 'plan-r2', body: 'ONE\ntwo\n' }), mayShare: true },
    })

    fireEvent.focusOut(second)
    await controller.flush()
    await waitFor(() => { expect(fields().map(field => field.textContent)).toEqual(['ONE', 'two 拼音']) })

    // 2. Continuous composition + leaving the page without compositionEnd or blur
    const first = fields()[0] as HTMLElement
    first.focus()
    fireEvent.compositionStart(first)
    first.textContent = 'ONE 离开保存'
    world.store.act.mockResolvedValueOnce({ ok: true, value: { headRevisionId: 'plan-r4' }, id: 'w2', patches: [] })
    controller.select('other')
    await waitFor(() => {
      const writes = world.store.act.mock.calls.filter(([act]) => act === 'writeDoc').map(([, args]) => args as { id: string; text: string })
      expect(writes.at(-1)).toMatchObject({ id: 'plan', text: 'ONE 离开保存\ntwo 拼音\n' })
    })
  })

  it('keeps the caret at its place in source mode when another writer changes text before it', async () => {
    expect(mapTextOffset('alpha\nbeta\ntarget line\n', 'ALPHA LONGER\ninserted\nbeta\ntarget line\n', 11)).toBe(27)
    expect(mapTextOffset('prefix target\n', 'pre target\n', 7)).toBe(4)
    expect(mapTextOffset('keep here\nafter\n', 'keep here\nAFTER LONGER\n', 4)).toBe(4)

    const initial = 'alpha\nbeta\ntarget line\n'
    const world = fakeStore([doc('plan', { body: initial })])
    const controller = new DocsController(world.store as never, peopleSource)
    controller.select('plan')
    controller.toggleSourceMode()
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
    const area = await waitFor(() => {
      const found = view.container.querySelector<HTMLTextAreaElement>('textarea')
      if (found === null || found.value !== initial) throw new Error('source textarea not ready')
      return found
    })
    const caretBefore = initial.indexOf('target')
    area.focus()
    area.setSelectionRange(caretBefore, caretBefore + 6)
    fireEvent.select(area)

    const updated = 'ALPHA LONGER\ninserted line\nbeta\ntarget line\n'
    world.store.read.mockResolvedValueOnce({
      ok: true,
      value: { ...doc('plan', { rev: 2, headRevisionId: 'plan-r2', body: updated }), mayShare: true },
    })
    controller.sync('plan', 2)
    await waitFor(() => { expect(area.value).toBe(updated) })
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('target')
  })

  it('clears the left-unsaved notice as soon as a background page saves on reconnect', async () => {
    const world = fakeStore([doc('a', { title: 'Page A', body: 'a\n' }), doc('b', { title: 'Page B', body: 'b\n' })])
    const controller = new DocsController(world.store as never, peopleSource)
    controller.select('a')
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
    const view = render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => 0} />)
    await waitFor(() => { expect(view.container.querySelector('[data-be-text]')).not.toBeNull() })

    world.link('reconnecting')
    world.store.act.mockResolvedValueOnce({ ok: false, status: 'unavailable', reason: { key: 'k' } })
    controller.editRaw('a', 'a offline\n')
    controller.select('b')
    await waitFor(() => { expect(view.container.textContent).toContain('Page A') })

    world.store.act.mockResolvedValueOnce({ ok: true, value: { headRevisionId: 'a-r2' }, id: 'w', patches: [] })
    world.link('live')
    await waitFor(() => { expect(controller.ui.getSnapshot().unsavedIds).toBeUndefined() })
    await waitFor(() => { expect(view.queryByText(/has not been saved yet/i)).toBeNull() })
  })
})

describe('callout, embed, undo attributes, and cross-platform paste/export', () => {
  it('accepts orsus://doc_asset URIs as PDF embeds', () => {
    expect(normalizeEmbedUrl('orsus://doc_asset/ast-42')).toEqual({
      provider: 'pdf',
      embedUrl: 'orsus://doc_asset/ast-42',
      originalUrl: 'orsus://doc_asset/ast-42',
      aspectRatio: '4 / 5',
      renderMode: 'pdf',
    })
  })

  it('stores callouts without trailing <br/>, splits multi-line callouts on Turn into, and tracks tone/lang in undo', async () => {
    const history = new EditHistory()
    const c1: Block = { id: 'c', type: 'callout', text: 'Note', tone: 'note', icon: '💡' }
    const c2: Block = { id: 'c', type: 'callout', text: 'Note', tone: 'warning', icon: '💡' }
    const code1: Block = { id: 'k', type: 'code', text: 'x = 1', lang: 'ts' }
    const code2: Block = { id: 'k', type: 'code', text: 'x = 1', lang: 'py' }
    history.record([c1, code1], [c2, code1], 100)
    history.record([c2, code1], [c2, code2], 200)
    expect(changedBlock([c2, code2], [c2, code1])).toBe('k')
    expect(changedBlock([c2, code1], [c1, code1])).toBe('c')
    expect(history.step('undo', [c2, code2])).toEqual([c2, code1])
    expect(history.step('undo', [c2, code1])).toEqual([c1, code1])

    const { view, edit } = openPage('> [!note|💡] Head<br/>detail\n')
    const grip = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>('[data-be-row] [draggable="true"]')
      if (found === null) throw new Error('callout grip not shown')
      return found
    })
    fireEvent.click(grip)
    fireEvent.click(await view.findByRole('menuitem', { name: /Turn into/ }))
    fireEvent.click(await view.findByRole('menuitemradio', { name: /^Heading 2$/ }))
    expect(edit.mock.lastCall?.[1].map(b => [b.type, b.text])).toEqual([['h2', 'Head'], ['p', 'detail']])
    expect(serializeBlocks(edit.mock.lastCall![1])).toBe('## Head\ndetail\n')
  })

  it('normalizes CRLF/CR in pasted and parsed Markdown, extracts Windows file names, and refuses Windows device names on export', async () => {
    expect(shape(pastedBlocks(clipboard('# Heading\r\n- item 1\r\n  - item 2\r\n')))).toEqual([
      ['h1', 'Heading', 0], ['bullet', 'item 1', 0], ['bullet', 'item 2', 1],
    ])
    expect(parseBlocks('first\rsecond\r\n| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n').map(b => b.type)).toEqual(['p', 'p', 'table'])

    for (const bad of ['CON', 'con.txt', 'COM¹.md', 'LPT9.csv', 'Q4: Goals?.csv', 'report . ']) {
      const safe = safeFileName(bad)
      expect(safe).not.toMatch(/[<>:"/\\|?*\u0000-\u001f]|[ .]$/u)
      expect(safe).not.toMatch(/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu)
    }

    // Verify downloadDoc sanitizes Windows-invalid filenames from every export path (including CSV)
    const clicked: string[] = []
    const originals = { createObjectURL: URL.createObjectURL.bind(URL), revokeObjectURL: URL.revokeObjectURL.bind(URL) }
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download)
    })
    try {
      downloadDoc('Q4: Goals?.csv', 'a,b\n', 'text/csv;charset=utf-8')
      downloadDoc('con.csv', 'a,b\n', 'text/csv;charset=utf-8')
      expect(clicked).toEqual(['Q4-Goals.csv', '_con.csv'])
    } finally {
      clickSpy.mockRestore()
      Object.assign(URL, originals)
    }

    // FileBlockCard extracts clean filename from Windows backslash path and query URL
    const { view, edit } = openPage(':::file {"name":"","url":"","size":"","mime":"","displayMode":"card"}\n')
    const urlInput = await waitFor(() => {
      const found = view.container.querySelector<HTMLInputElement>('input[type="url"]')
      if (found === null) throw new Error('file url input not shown')
      return found
    })
    fireEvent.change(urlInput, { target: { value: 'C:\\Users\\ana\\Docs\\spec.pdf?dl=1#page=2' } })
    fireEvent.keyDown(urlInput, { key: 'Enter' })
    expect(JSON.parse(edit.mock.lastCall?.[1][0]?.text ?? '{}')).toMatchObject({ name: 'spec.pdf' })
  })
})
