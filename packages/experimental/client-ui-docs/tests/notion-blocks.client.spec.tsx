// @vitest-environment jsdom
/** Special blocks of a page: what each user action stores, and what the block then shows. */
import { useState, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { parseBlocks, serializeBlocks, type Block } from '../src/client/markdown.ts'
import { NotionSpecialBlock, getSyncedBlockText, type NotionSpecialBlockProps } from '../src/client/NotionBlocks.tsx'
import { setCustomTemplates } from '../src/client/templates.ts'
import type { SyncedBlockEntity } from '../src/client/types.ts'
import { doc } from './store.support.client.ts'

/** A stored synced block; the card reads only these fields. */
function syncedRecord(id: string, content: string): SyncedBlockEntity {
  const stored: Partial<SyncedBlockEntity> = { id: id as SyncedBlockEntity['id'], rev: 1, content, sourceDocId: 'plan', referencedBy: ['plan'] }
  return stored as SyncedBlockEntity
}

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

const t = makeTranslate(en)
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

/** One block on a page that keeps what the block writes, as the editor does. */
type PageProps = { readonly initial: Block; readonly spy: (next: Block) => void } & Partial<NotionSpecialBlockProps>

function Page({ initial, spy, ...over }: PageProps): ReactNode {
  const [block, setBlock] = useState(initial)
  const patch = (next: Partial<Block>): void => {
    const merged = { ...block, ...next }
    spy(merged)
    setBlock(merged)
  }
  return (
    <NotionSpecialBlock
      block={block} blocks={[block]} doc={doc('plan')} docs={[]} people={[]} t={t} lang="en" now={NOW}
      commands={{} as never} onOpen={vi.fn()} onInsertAfter={vi.fn()}
      onUpdateBlock={(_id, text) => { patch({ text }) }} onUpdateBlockFields={(_id, fields) => { patch(fields) }}
      {...over}
    />
  )
}

/** Mount a block and return a reader of what it last stored. */
function mount(type: string, payload: object | string, over: Partial<NotionSpecialBlockProps> = {}, extra: Partial<Block> = {}) {
  const spy = vi.fn<(next: Block) => void>()
  const block = {
    id: 'b1', type: type as Block['type'], text: typeof payload === 'string' ? payload : JSON.stringify(payload), ...extra,
  }
  const view = render(<Page initial={block} spy={spy} {...over} />)
  const stored = (): Record<string, unknown> => JSON.parse(spy.mock.lastCall![0].text) as Record<string, unknown>
  return { view, spy, stored }
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string | RegExp): void => { fireEvent.click(button(name)) }
const tab = (name: string): void => { fireEvent.click(screen.getByRole('tab', { name })) }
const type = (label: string, value: string): HTMLElement => {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value } })
  return field
}
const enter = (field: HTMLElement): void => { fireEvent.keyDown(field, { key: 'Enter' }) }
/** The Enter that confirms an input method candidate. */
const composingEnter = (field: HTMLElement): void => { fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 }) }
const hrefs = (): (string | null)[] => [...document.querySelectorAll('a')].map(a => a.getAttribute('href'))

/** A Host that stores one upload and serves no bytes for it. */
function uploads() {
  return {
    uploadDocAsset: vi.fn(async (_input: { readonly mediaType: string; readonly name: string }) => (
      { id: 'as1', uri: 'orsus://doc_asset/as1' })),
  }
}
const dropzone = () => screen.getByRole('button', { name: en['block.media.dropHint'] })
const drop = (file: File): void => { fireEvent.drop(dropzone(), { dataTransfer: { files: [file] } }) }
const choose = (files: File[]): void => {
  fireEvent.change(dropzone().querySelector('input')!, { target: { files } })
}

describe('upload area', () => {
  it('opens the file chooser from the keyboard and accepts a chosen file that names no type', async () => {
    const commands = uploads()
    const { stored } = mount('audio', { url: '', title: 'Kept' }, { commands: commands as never })
    tab(en['block.media.tabUpload'])
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)
    fireEvent.keyDown(dropzone(), { key: 'a' })
    expect(opened).not.toHaveBeenCalled()
    fireEvent.keyDown(dropzone(), { key: 'Enter' })
    fireEvent.keyDown(dropzone(), { key: ' ' })
    expect(opened).toHaveBeenCalledTimes(2)
    opened.mockRestore()
    expect(fireEvent.dragOver(dropzone())).toBe(false)
    choose([])
    expect(commands.uploadDocAsset).not.toHaveBeenCalled()
    choose([new File(['abc'], 'take.bin')])
    await waitFor(() => { expect(stored()).toEqual({ url: 'orsus://doc_asset/as1', title: 'Kept', assetId: 'as1' }) })
    expect(commands.uploadDocAsset).toHaveBeenCalledWith({
      docId: 'plan', name: 'take.bin', mediaType: 'audio/mpeg', dataBase64: 'YWJj',
    })
  })

  it.each([
    ['image', { url: '', caption: '' }, 'a.png', { url: 'orsus://doc_asset/as1', caption: 'a.png', assetId: 'as1' }],
    ['video', { url: '', caption: 'Demo' }, 'a.mp4', { url: 'orsus://doc_asset/as1', caption: 'Demo', assetId: 'as1' }],
  ])('stores an uploaded %s with its asset', async (kind, payload, name, expected) => {
    const { stored } = mount(kind, payload, { commands: uploads() as never })
    tab(en['block.media.tabUpload'])
    drop(new File(['a'], name))
    await waitFor(() => { expect(stored()).toEqual(expected) })
  })
})

describe('file block', () => {
  it('links a typed address by Apply or Enter and ignores an empty one', () => {
    const { spy, stored } = mount('file', {})
    click(en['block.apply'])
    const field = type(en['block.file.urlPh'], ' https://a.test/docs/report.pdf ')
    composingEnter(field)
    fireEvent.keyDown(field, { key: 'a' })
    expect(spy).not.toHaveBeenCalled()
    enter(field)
    expect(stored()).toEqual({
      name: 'report.pdf', url: 'https://a.test/docs/report.pdf', size: '', mime: 'LINK', displayMode: 'card',
    })
    expect(screen.getByText(en['block.file.linked'])).toBeTruthy()
    expect(screen.getByRole('link', { name: en['block.download'] }).getAttribute('href')).toBe('https://a.test/docs/report.pdf')
    cleanup()
    const slash = mount('file', {})
    type(en['block.file.urlPh'], 'https://a.test/folder/')
    click(en['block.apply'])
    expect(slash.stored()['name']).toBe('folder')
    cleanup()
    const bare = mount('file', {})
    type(en['block.file.urlPh'], 'https://a.test')
    click(en['block.apply'])
    expect(bare.stored()['name']).toBe('a.test')
  })

  it.each([
    ['notes.md', 'text/markdown', 'text/markdown'],
    ['data.xyz', '', 'XYZ'],
  ])('stores an uploaded file %s with its size and kind', async (name, mediaType, mime) => {
    const { stored } = mount('file', {}, { commands: uploads() as never })
    tab(en['block.media.tabUpload'])
    tab(en['block.media.tabLink'])
    tab(en['block.media.tabUpload'])
    drop(new File(['abc'], name, { type: mediaType }))
    await waitFor(() => { expect(stored()).toEqual({
      name, url: 'orsus://doc_asset/as1', assetId: 'as1', size: '3 B', mime, displayMode: 'card',
    }) })
  })

  it('switches between card, mention, link and preview, then clears', () => {
    const file = { name: 'a.zip', url: 'https://a.test/a.zip', size: '2 KB', mime: 'ZIP' }
    const { stored } = mount('file', file)
    click(en['block.file.mode.mention'])
    expect(screen.getByRole('link', { name: /a\.zip.*2 KB/ }).getAttribute('download')).toBe('a.zip')
    click(en['block.file.mode.url'])
    expect(screen.getByRole('link', { name: file.url }).getAttribute('href')).toBe(file.url)
    click(en['block.file.mode.card'])
    expect(stored()).toEqual({ ...file, displayMode: 'card' })
    click(en['block.clear'])
    expect(stored()).toEqual({ name: '', url: '', size: '', mime: '', displayMode: 'card' })
    expect(screen.getByLabelText<HTMLInputElement>(en['block.file.urlPh']).value).toBe('')
  })

  it('names a file without an address or name by what it has', () => {
    mount('file', { name: 'lost.txt', displayMode: 'url' })
    expect(screen.getByRole('link', { name: 'lost.txt' }).getAttribute('href')).toBe('#')
    cleanup()
    mount('file', { name: 'lost.txt', displayMode: 'mention' })
    expect(screen.getByRole('link', { name: 'lost.txt' }).getAttribute('href')).toBe('#')
    cleanup()
    mount('file', { url: 'https://a.test/x', displayMode: 'mention' })
    expect(screen.getByRole('link', { name: en['slash.fileBlock'] })).toBeTruthy()
    cleanup()
    mount('file', { url: 'https://a.test/x' })
    expect(screen.getByText(en['slash.fileBlock'])).toBeTruthy()
  })

  it.each([
    ['p.png', 'image/png', 'img'],
    ['v.mp4', 'video/mp4', 'video'],
    ['s.mp3', 'audio/mpeg', 'audio'],
  ])('previews %s in place, with controls only for an editor', (name, mime, tag) => {
    const payload = { name, url: `https://a.test/${name}`, size: '', mime, displayMode: 'embed' }
    mount('file', payload)
    expect(document.querySelector(tag)?.getAttribute('src')).toBe(payload.url)
    expect(screen.getByRole('group', { name: en['block.file.displayMode'] })).toBeTruthy()
    cleanup()
    mount('file', payload, { readOnly: true })
    expect(document.querySelector(tag)).toBeTruthy()
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('waits for a stored asset before previewing it', async () => {
    let serve: (asset: object) => void = () => undefined
    const commands = { getDocAsset: vi.fn(() => new Promise((resolve) => { serve = resolve })) }
    mount('file', { name: 'p.png', url: 'orsus://doc_asset/as1', mime: 'image/png', displayMode: 'embed' },
      { commands: commands as never })
    expect(screen.getByText(en.loading)).toBeTruthy()
    await act(async () => { serve({ id: 'as1', dataUrl: 'data:image/png;base64,AA==' }) })
    expect(document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
  })

  it('stores the size a document preview is dragged to', () => {
    const payload = { name: 'a.pdf', url: 'https://a.test/a.pdf', size: '', mime: 'PDF', displayMode: 'embed' }
    const { stored } = mount('file', { ...payload, height: 400, widthPct: 80 })
    fireEvent.pointerDown(screen.getByRole('separator', { name: en['block.viewer.resizeHeight'] }), { clientY: 0 })
    fireEvent(window, new MouseEvent('pointermove', { clientY: 100 }))
    fireEvent(window, new MouseEvent('pointerup'))
    expect(stored()).toEqual({ ...payload, height: 500, widthPct: 80 })
  })
})

describe('bookmark block', () => {
  const site = { url: 'https://a.test/x', title: 'A', description: 'About' }

  it.each(['mention', 'preview', 'bookmark'])('previews a pasted %s without writing while rendering', async (displayMode) => {
    const unfurlUrl = vi.fn(async () => ({ title: 'Report', description: 'Overview', favicon: 'https://a.test/icon.png' }))
    const { spy } = mount('bookmark', { url: site.url, title: '', description: '', displayMode }, { commands: { unfurlUrl } as never })
    expect(await screen.findByText('Report')).toBeTruthy()
    expect(document.querySelector('img')?.src).toBe('https://a.test/icon.png')
    if (displayMode !== 'mention') expect(screen.getByText('Overview')).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it('takes an address by Enter, reads its preview, and can be cancelled while editing', async () => {
    const commands = { unfurlUrl: vi.fn(async () => ({
      url: 'https://a.test/x', title: '', description: 'D', image: 'https://a.test/i.png', favicon: 'https://a.test/f.ico', siteName: 'A Site',
    })) }
    const { spy, stored } = mount('bookmark', {}, { commands: commands as never })
    click(en['block.apply'])
    const field = type(en['block.bookmark.urlPh'], 'a.test/x')
    composingEnter(field)
    fireEvent.keyDown(field, { key: 'a' })
    expect(spy).not.toHaveBeenCalled()
    enter(field)
    await waitFor(() => { expect(stored()).toEqual({
      url: 'https://a.test/x', title: 'a.test', description: 'D', image: 'https://a.test/i.png',
      favicon: 'https://a.test/f.ico', siteName: 'A Site', displayMode: 'bookmark',
    }) })
    expect(screen.getByText('A Site')).toBeTruthy()
    click(en['block.configure'])
    click(en['cancel'])
    expect(screen.queryByLabelText(en['block.bookmark.urlPh'])).toBeNull()
  })

  it('keeps the stored title when the same address is applied again', () => {
    const { stored } = mount('bookmark', site)
    click(en['block.configure'])
    click(en['block.apply'])
    expect(stored()).toEqual({ ...site, displayMode: 'bookmark' })
  })

  it.each([
    ['https://a.test/x', 'https://a.test/x'],
    ['/relative/page', '/relative/page'],
  ])('links %s in every display mode', (url, target) => {
    mount('bookmark', { url, title: '', description: '' })
    for (const mode of ['url', 'mention', 'preview', 'bookmark'] as const) {
      click(en[`block.link.mode.${mode}`])
      expect(hrefs()).toEqual([target])
    }
  })

  it('ignores a preview that arrives after the block points elsewhere or a newer one started', async () => {
    const pending: ((meta: object | null) => void)[] = []
    const commands = { unfurlUrl: vi.fn(() => new Promise<object | null>((resolve) => { pending.push(resolve) })) }
    const { spy, stored } = mount('bookmark', site, { commands: commands as never })
    click(en['block.bookmark.refresh'])
    click(en['block.configure'])
    const field = type(en['block.bookmark.urlPh'], 'https://b.test/y')
    enter(field)
    spy.mockClear()
    await act(async () => { pending[0]!({ title: 'Old', description: '' }) })
    expect(spy).not.toHaveBeenCalled()
    await act(async () => { pending[1]!(null) })
    expect(spy).not.toHaveBeenCalled()
    expect(button(en['block.bookmark.refresh'])).toBeTruthy()
    click(en['block.bookmark.refresh'])
    await act(async () => { pending[2]!({ title: 'New', description: '' }) })
    expect(stored()['title']).toBe('New')
  })

  it('does not overwrite an address changed elsewhere while its preview loads', async () => {
    let serve: (meta: object) => void = () => undefined
    const commands = { unfurlUrl: vi.fn(() => new Promise<object>((resolve) => { serve = resolve })) } as never
    const onUpdateBlock = vi.fn()
    const block = (url: string): Block => ({ id: 'b1', type: 'bookmark', text: JSON.stringify({ ...site, url }) })
    const card = (url: string) => (
      <NotionSpecialBlock block={block(url)} blocks={[]} doc={doc('plan')} docs={[]} people={[]} t={t} lang="en" now={NOW}
        commands={commands} onOpen={vi.fn()} onUpdateBlock={onUpdateBlock} onInsertAfter={vi.fn()} />
    )
    const view = render(card('https://a.test/x'))
    click(en['block.bookmark.refresh'])
    view.rerender(card('https://c.test/z'))
    await act(async () => { serve({ title: 'Old', description: '' }) })
    expect(onUpdateBlock).not.toHaveBeenCalled()
  })
})

describe('embed block', () => {
  const url = 'https://youtu.be/abcdef123'

  it.each([true, false])('retains a source card when framing is restricted (%s)', async (frameBlocked) => {
    const unfurlUrl = vi.fn(async () => ({ title: 'Competition', description: 'Rules', frameBlocked, ok: true }))
    mount('embed', { url: 'https://www.example.org/competition' }, { commands: { unfurlUrl } as never })
    expect(await screen.findByText('Competition')).toBeTruthy()
    expect(screen.getByText('Rules').closest('a')?.href).toBe('https://www.example.org/competition')
    expect(document.querySelector('iframe') === null).toBe(frameBlocked)
  })

  it('takes a supported address by Enter, explains an unsupported one, and cancels an edit', () => {
    const { spy, stored } = mount('embed', {})
    click(en['block.apply'])
    const field = type(en['block.embed.urlPh'], 'nonsense')
    composingEnter(field)
    fireEvent.keyDown(field, { key: 'a' })
    expect(screen.queryByRole('alert')).toBeNull()
    enter(field)
    expect(screen.getByRole('alert').textContent).toBe(en['block.embed.invalidUrl'])
    expect(spy).not.toHaveBeenCalled()
    type(en['block.embed.urlPh'], url)
    expect(screen.queryByRole('alert')).toBeNull()
    click(en['block.apply'])
    expect(stored()['url']).toBe(url)
    click(en['block.configure'])
    click(en['cancel'])
    expect(screen.queryByLabelText(en['block.embed.urlPh'])).toBeNull()
  })

  it('shows the address as a mention or a link, then clears it', () => {
    const { stored } = mount('embed', { url })
    click(en['block.link.mode.mention'])
    expect(hrefs()).toEqual([url])
    expect(screen.getByRole('link').textContent).toContain('youtu.be')
    click(en['block.link.mode.url'])
    expect(screen.getByRole('link').textContent).toBe(url)
    click(en['block.link.mode.preview'])
    click(en['block.clear'])
    expect(stored()).toEqual({ url: '', caption: '' })
  })

  it.each(['mention', 'url'])('offers a viewer of a %s embed the link and no mode buttons', (displayMode) => {
    mount('embed', { url, displayMode }, { readOnly: true })
    expect(hrefs()).toEqual([url])
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('gives a viewer a plain link for an address that cannot be embedded, and nothing for an unsafe one', () => {
    mount('embed', { url: 'ftp.example' }, { readOnly: true })
    const embedded = document.querySelectorAll('a, iframe').length
    cleanup()
    mount('embed', { url: 'javascript:alert(1)' }, { readOnly: true })
    expect(document.body.textContent).toBe('')
    expect(embedded).toBeGreaterThan(0)
  })
})

describe('video and audio addresses', () => {
  it('takes an audio address by Enter or Apply and edits its title', () => {
    const { spy, stored } = mount('audio', {})
    const field = type(en['block.audio.urlPh'], ' https://a.test/a.mp3 ')
    composingEnter(field)
    expect(spy).not.toHaveBeenCalled()
    tab(en['block.media.tabUpload'])
    tab(en['block.media.tabLink'])
    enter(screen.getByLabelText(en['block.audio.urlPh']))
    expect(stored()).toEqual({ url: 'https://a.test/a.mp3', title: '' })
    type(en['block.audio.titlePh'], 'Song')
    expect(stored()['title']).toBe('Song')
  })

  it('switches a video to a mention or a link, and drops the mode again for the player', () => {
    const { stored } = mount('video', { url: 'https://youtu.be/abcdef123', caption: '' })
    click(en['block.link.mode.mention'])
    expect(screen.getByRole('link', { name: 'youtu.be' })).toBeTruthy()
    click(en['block.link.mode.url'])
    expect(stored()['displayMode']).toBe('url')
    click(en['block.link.mode.preview'])
    expect(stored()).toEqual({ url: 'https://youtu.be/abcdef123', caption: '' })
  })
})

describe('link to a page', () => {
  const docs = [doc('plan'), doc('other', { title: 'Other' }), doc('notes', { title: 'Notes' })]

  it('searches the pages, links one, and switches between card and mention', () => {
    const onOpen = vi.fn()
    const { stored } = mount('page_link', {}, { docs, onOpen })
    type(en['block.pageLink.searchPh'], 'zzz')
    expect(screen.getByText(en['picker.empty'])).toBeTruthy()
    type(en['block.pageLink.searchPh'], 'oth')
    click(/Other/)
    expect(stored()).toEqual({ pageId: 'other', title: 'Other' })
    click(/^Other/)
    click(en['block.link.mode.mention'])
    expect(stored()['displayMode']).toBe('mention')
    click(/^Other/)
    expect(onOpen.mock.calls).toEqual([['other'], ['other']])
    click(en['block.file.mode.card'])
    expect(stored()['displayMode']).toBe('card')
    click(en['block.clear'])
    expect(stored()).toEqual({ pageId: '', title: '' })
  })
})

describe('database blocks', () => {
  const tracker = doc('db', {
    kind: 'db', title: 'Tracker',
    db: {
      views: [{ id: 'v1', name: 'Table', kind: 'table' }, { id: 'v2', name: 'Board', kind: 'board' }],
      schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }], rows: [],
    },
  })
  const commands = {
    mayWrite: async () => true,
    source: { getSnapshot: () => ({ templates: [] }), subscribe: () => () => undefined },
  }

  it('creates an inline database and shows nothing to a viewer before one exists', async () => {
    const run = vi.fn(async () => ({ ok: true, value: { id: 'fresh' } }))
    const { stored } = mount('inline_db', {}, { commands: { run } as never })
    click(en['block.db.createInline'])
    await waitFor(() => { expect(stored()).toEqual({ dbId: 'fresh', viewKind: 'table' }) })
    expect(run).toHaveBeenCalledWith('createDoc', { title: `plan · ${en['starter.db']}`, parent: 'plan', kind: 'db' })
    for (const kind of ['inline_db', 'linked_db', 'page_link', 'subpage', 'image', 'audio', 'file', 'bookmark']) {
      cleanup()
      mount(kind, {}, { readOnly: true, commands: { run } as never })
      expect(document.body.textContent).toBe('')
    }
  })

  it.each(['inline_db', 'linked_db'])('stores the view a %s block shows', (kind) => {
    const { stored } = mount(kind, { dbId: 'db', viewKind: 'table' }, { docs: [tracker], commands: commands as never })
    fireEvent.click(screen.getByRole('tab', { name: /Board/ }))
    expect(stored()['viewKind']).toBe('board')
  })
})

describe('math, code and callout', () => {
  it('opens the formula editor on click and closes it by Escape, the keyboard shortcut, or Done', () => {
    const { stored } = mount('math', { tex: 'x' })
    const open = (): void => { fireEvent.click(document.querySelector('[data-katex-block] > div')!) }
    const field = () => screen.queryByLabelText(en['slash.math'])
    open()
    type(en['slash.math'], 'y')
    expect(stored()).toEqual({ tex: 'y' })
    fireEvent.keyDown(field()!, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(field()!, { key: 'Enter' })
    expect(field()).toBeTruthy()
    fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true })
    expect(field()).toBeNull()
    open()
    fireEvent.keyDown(field()!, { key: 'Enter', ctrlKey: true })
    expect(field()).toBeNull()
    open()
    fireEvent.keyDown(field()!, { key: 'Escape' })
    open()
    click(en.done)
    expect(field()).toBeNull()
    cleanup()
    mount('math', { tex: ' ' }, { readOnly: true })
    expect(document.body.textContent).toBe('')
  })

  it('indents with Tab while editing code and leaves the editor with Escape', () => {
    const { spy } = mount('code', 'ab', {}, { lang: 'ts' })
    fireEvent.doubleClick(document.querySelector('[data-wrap], pre')!.closest('div')!)
    const field = (screen.queryByLabelText<HTMLTextAreaElement>(en['block.code.editor'])
      ?? (click(en['block.code.edit']), screen.getByLabelText<HTMLTextAreaElement>(en['block.code.editor'])))
    fireEvent.keyDown(field, { key: 'Tab', isComposing: true })
    expect(spy).not.toHaveBeenCalled()
    field.setSelectionRange(1, 1)
    fireEvent.keyDown(field, { key: 'Tab' })
    expect(spy.mock.lastCall![0].text).toBe('a  b')
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByLabelText(en['block.code.editor'])).toBeNull()
  })

  it.each(['tip', 'warning', 'danger', 'neutral', 'info', 'unknown'])('shows the %s callout icon to a viewer', (tone) => {
    mount('callout', 'Read', { readOnly: true }, { tone })
    expect(document.querySelector('[data-callout-tone] svg')).toBeTruthy()
    cleanup()
    mount('callout', 'Read', { readOnly: true }, { tone, icon: '' })
    expect(document.querySelector('[data-callout-tone] svg')).toBeTruthy()
  })
})

describe('callout rows', () => {
  it('carry the tone of their callout on the editor row', () => {
    const block = { id: 'b1', type: 'callout' as Block['type'], text: 'Read', tone: 'tip' }
    const view = render(<div data-be-row="" data-type="rich_callout"><Page initial={block} spy={vi.fn()} readOnly /></div>)
    const row = view.container.firstElementChild as HTMLElement
    expect(row.getAttribute('data-callout-row-tone')).toBe('tip')
    view.unmount()
    expect(row.hasAttribute('data-callout-row-tone')).toBe(false)
  })
})

describe('toggles', () => {
  it('opens and closes for a viewer without writing', () => {
    for (const [kind, payload] of [['toggle', 'Sum'], ['toggle_h1', { title: 'Sum', body: '', open: false }]] as const) {
      const { spy } = mount(kind, payload, { readOnly: true })
      const toggle = button(en['block.toggle.expand'])
      const before = toggle.getAttribute('aria-expanded')
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).not.toBe(before)
      expect(spy).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it.each([
    ['toggle', 'Sum', { body: '[spec](dsh-file:a.md) and [CAN-1](task:t1)' }],
    ['toggle_h1', { title: 'Sum', body: '[spec](dsh-file:a.md) and [CAN-1](task:t1)', open: true }, {}],
  ] as const)('opens files and tasks named in the body of a %s and stores an edit of it', (kind, payload, extra) => {
    const onOpenFile = vi.fn()
    const onOpenTask = vi.fn()
    const { spy } = mount(kind, payload, { onOpenFile, onOpenTask }, extra)
    click('spec')
    expect(onOpenFile).toHaveBeenCalledWith('a.md')
    click('CAN-1')
    expect(onOpenTask).toHaveBeenCalledWith('t1')
    const editable = document.querySelector<HTMLElement>('[data-be-text]')!
    fireEvent.focus(editable)
    editable.textContent = 'rewritten'
    fireEvent.input(editable)
    expect(JSON.stringify(spy.mock.lastCall![0])).toContain('rewritten')
  })

  it('stores the open state and edits the title, which Enter confirms', () => {
    const { spy } = mount('toggle', 'Sum [ref](https://a.test)')
    click(en['block.toggle.expand'])
    expect(spy.mock.lastCall![0].open).toBe(false)
    click(en['block.toggle.expand'])
    expect(spy.mock.lastCall![0].open).toBe(true)
    spy.mockClear()
    const link = screen.getByRole('link', { name: 'ref' })
    const title = link.closest<HTMLElement>('[tabindex="0"]')!
    fireEvent.keyDown(title, { key: 'a' })
    fireEvent.keyDown(link, { key: 'Enter' })
    fireEvent.click(link)
    expect(screen.queryByLabelText(en['block.toggle.summaryPh'])).toBeNull()
    fireEvent.click(title)
    const field = screen.getByLabelText(en['block.toggle.summaryPh'])
    fireEvent.focus(field)
    type(en['block.toggle.summaryPh'], 'Total')
    fireEvent.keyDown(field, { key: 'a' })
    enter(field)
    expect(spy.mock.lastCall![0]).toMatchObject({ text: 'Total', open: true })
    expect(screen.queryByLabelText(en['block.toggle.summaryPh'])).toBeNull()
    fireEvent.click(screen.getByText('Total'))
    fireEvent.blur(screen.getByLabelText(en['block.toggle.summaryPh']))
    expect(screen.queryByLabelText(en['block.toggle.summaryPh'])).toBeNull()
  })
})

describe('tabs', () => {
  const tabs = [{ id: 't1', title: 'One', body: '' }, { id: 't2', title: 'Two', body: '' }, { id: 't3', title: 'Three', body: '' }]

  it('selects a tab by click or Enter and keeps the selection when an earlier tab goes', () => {
    const { spy, stored } = mount('tabs', { active: 2, tabs })
    const second = screen.getByLabelText('Two')
    composingEnter(second)
    fireEvent.keyDown(second, { key: 'a' })
    expect(spy).not.toHaveBeenCalled()
    enter(second)
    expect(stored()['active']).toBe(1)
    fireEvent.click(screen.getByLabelText('Three'))
    expect(stored()['active']).toBe(2)
    fireEvent.click(screen.getAllByRole('button', { name: en['block.tabs.remove'] })[0]!)
    expect(stored()).toEqual({ active: 1, tabs: tabs.slice(1) })
  })

  it('keeps the text inside a toggle and the icon of a callout when another line is edited', () => {
    const body = serializeBlocks([
      { id: 'p', type: 'p', text: 'Intro' }, { id: 't', type: 'toggle', text: 'Notes', body: 'important text' },
      { id: 'c', type: 'callout', text: 'Mind this', tone: 'tip', icon: '🔥' },
    ])
    const { spy, stored } = mount('tabs', { active: 0, tabs: [{ id: 't1', title: 'One', body }] })
    const line = screen.getByText('Intro')
    fireEvent.focus(line)
    line.textContent = 'Intro!'
    fireEvent.input(line)
    fireEvent.blur(line)
    expect(spy).toHaveBeenCalled()
    const [first] = stored()['tabs'] as { body: string }[]
    expect(parseBlocks(first!.body)).toMatchObject([
      { text: 'Intro!' }, { type: 'toggle', body: 'important text' }, { type: 'callout', icon: '🔥' },
    ])
  })
})

describe('synced block', () => {
  const record = (content: string): SyncedBlockEntity => syncedRecord('seen', content)

  it('shows the Host record and seeds the text while there is none', async () => {
    mount('synced', { syncId: 'seed-1', text: 'seeded' }, { commands: { getSyncedBlock: vi.fn(async () => ({ content: 'from host' })) } as never })
    expect(await screen.findByText('from host')).toBeTruthy()
    expect(getSyncedBlockText('seed-1')).toBe('from host')
    cleanup()
    mount('synced', { syncId: 'seen', text: 'old' }, { syncedBlocks: [record('newer')] })
    expect(screen.getByText('newer')).toBeTruthy()
  })
})

describe('automation button', () => {
  const rows = [{ id: 'r1', title: 'A', status: 'todo', owner: '', date: '', area: [], risk: 'low' }]
  const docs = [doc('db', { kind: 'db', title: 'Tracker', db: { views: [], schema: [], rows } as never }), doc('page', { title: 'Page' })]
  const commands = () => ({
    run: vi.fn(async () => ({ ok: true, value: null })), source: { getSnapshot: () => ({ templates: [] }) },
  })

  it.each(['add_db_row', 'update_db_prop', 'open_page'])('stops at a %s step without a target', async (action) => {
    const host = commands()
    const onOpen = vi.fn()
    const steps = [{ action, targetId: '', payload: '' }, { action: 'open_page', targetId: 'page', payload: '' }]
    mount('button', { label: 'Go', steps }, { docs, commands: host as never, onOpen })
    click('Go')
    expect((await screen.findByRole('alert')).textContent).toContain(en['block.button.missingTarget'])
    expect(host.run).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('runs every step: database rows, properties, a template and opening a page', async () => {
    setCustomTemplates([{ id: 'mine', title: 'Mine', scope: 'mine', body: 'From mine', isDefault: false, used: 0 }])
    const host = commands()
    const onOpen = vi.fn()
    const onInsertAfter = vi.fn()
    const step = (action: string, targetId: string, payload = '', propKey?: string) => (
      { action, targetId, payload, ...propKey === undefined ? {} : { propKey } })
    mount('button', { label: 'Go', steps: [
      step('add_db_row', 'db'), step('update_db_prop', 'db'), step('update_db_prop', 'db', 'x', 'area2'),
      step('insert_template', 'mine'), step('open_page', 'page'),
    ] }, { docs, commands: host as never, onOpen, onInsertAfter })
    click('Go')
    await waitFor(() => { expect(onOpen).toHaveBeenCalledWith('page') })
    expect(host.run.mock.calls).toEqual([
      ['createDbRow', { docId: 'db', title: en['block.button.newItem'], status: 'todo' }],
      ['updateDbRow', { docId: 'db', rowId: 'r1', patch: { status: 'done' } }],
      ['updateDbRow', { docId: 'db', rowId: 'r1', patch: { values: { area2: 'x' } } }],
    ])
    const inserted = onInsertAfter.mock.calls[0]![1] as Block[]
    expect(inserted[0]!.text).toBe('From mine')
    expect(inserted).toHaveLength(1)
    setCustomTemplates([])
  })
})

describe('AI block', () => {
  it('stores nothing from a run that was stopped', async () => {
    let finish: () => void = () => undefined
    let chunk: (text: string) => void = () => undefined
    const askAi = vi.fn((request: { onChunk: (text: string) => void }) => {
      chunk = request.onChunk
      return new Promise((resolve) => { finish = () => { resolve({ ok: true, text: 'late' }) } })
    })
    const { spy } = mount('ai_block', { prompt: 'p', output: '' }, { commands: { askAi } as never })
    const field = screen.getByLabelText(en['block.ai.promptPh'])
    fireEvent.keyDown(field, { key: 'a' })
    enter(field)
    await act(async () => { chunk('partial') })
    expect(screen.getByText('partial')).toBeTruthy()
    enter(field)
    expect(askAi).toHaveBeenCalledTimes(1)
    click(en['block.ai.stop'])
    await act(async () => { chunk('more'); finish() })
    expect(screen.queryByText('more')).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('a block that left the page', () => {
  it('writes and inserts nothing when its work finishes later', async () => {
    let created: () => void = () => undefined
    const run = vi.fn(() => new Promise((resolve) => { created = () => { resolve({ ok: true, value: { id: 'x' } }) } }))
    const onOpen = vi.fn()
    const { view, spy } = mount('subpage', { pageId: '', title: 'Child' }, { commands: { run } as never, onOpen })
    click(/Child/)
    view.unmount()
    await act(async () => { created() })
    expect(spy).not.toHaveBeenCalled()
  })
})

/** Type into the first editable paragraph of a nested editor. */
const write = (value: string): void => {
  const editable = document.querySelector<HTMLElement>('[data-be-text]')!
  editable.textContent = value
  fireEvent.input(editable)
}

describe('a viewer\'s block', () => {
  it('writes nothing from a to-do, a title or a formula that was clicked', () => {
    const toggle = mount('toggle', 'Sum', { readOnly: true }, { body: '- [ ] step' })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByText('Sum'))
    expect(toggle.spy).not.toHaveBeenCalled()
    expect(screen.queryByLabelText(en['block.toggle.summaryPh'])).toBeNull()
    cleanup()
    const math = mount('math', { tex: 'x' }, { readOnly: true })
    fireEvent.click(document.querySelector('[data-katex-block] > div')!)
    expect(screen.queryByLabelText(en['slash.math'])).toBeNull()
    expect(math.spy).not.toHaveBeenCalled()
    cleanup()
    mount('callout', 'Read', { readOnly: true }, { icon: '!' })
    expect(screen.getByText('!')).toBeTruthy()
  })

  it('links a video it cannot play by caption or address, and never an unsafe one', () => {
    mount('video', { url: 'www.example.test/talk', caption: 'Talk' }, { readOnly: true })
    expect(screen.getByRole('link', { name: 'Talk' }).getAttribute('href')).toBe('https://www.example.test/talk')
    cleanup()
    mount('video', { url: 'www.example.test/talk', caption: '' }, { readOnly: true })
    expect(screen.getByRole('link').textContent).toBe('www.example.test/talk')
    cleanup()
    mount('video', { url: 'javascript:alert(1)', caption: '' }, { readOnly: true })
    expect(document.body.textContent).toBe('')
  })

  it('links an address that cannot be embedded', () => {
    mount('embed', { url: 'https://[broken' }, { readOnly: true })
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://[broken')
  })

  it('previews a document without resize handles, and never loads a script address', () => {
    mount('file', { name: 'a.pdf', url: 'javascript:alert(1)', mime: 'PDF', displayMode: 'embed' }, { readOnly: true })
    expect(screen.queryByRole('separator')).toBeNull()
    expect(document.body.innerHTML).not.toContain('javascript:')
  })

  it.each(['inline_db', 'linked_db'])('shows a %s database without storing a view', (kind) => {
    const tracker = doc('db', { kind: 'db', title: 'Tracker', db: {
      views: [{ id: 'v1', name: 'Table', kind: 'table' }, { id: 'v2', name: 'Board', kind: 'board' }], schema: [], rows: [],
    } })
    const commands = { mayWrite: async () => true, source: { getSnapshot: () => ({ templates: [] }), subscribe: () => () => undefined } }
    const { spy } = mount(kind, { dbId: 'db', viewKind: 'table' }, { docs: [tracker], readOnly: true, commands: commands as never })
    fireEvent.click(screen.getByRole('tab', { name: /Board/ }))
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('editor keys and mode choices', () => {
  it.each(['image', 'video'])('keeps the %s address field open while an input method composes', (kind) => {
    const { spy } = mount(kind, { url: '', caption: '' })
    composingEnter(type(en[kind === 'image' ? 'block.image.urlPh' : 'block.video.urlPh'], 'https://a.test/x'))
    expect(spy).not.toHaveBeenCalled()
  })

  it('switches an audio file to a mention and a link', () => {
    mount('audio', { url: 'https://a.test/a.mp3', title: '' })
    click(en['block.link.mode.mention'])
    expect(screen.getByRole('link', { name: 'a.test' })).toBeTruthy()
    click(en['block.link.mode.url'])
    expect(screen.getByRole('link', { name: 'https://a.test/a.mp3' })).toBeTruthy()
  })

  it('collapses a toggle heading for good', () => {
    const { stored } = mount('toggle_h2', { title: 'H', body: '', open: true })
    click(en['block.toggle.expand'])
    expect(stored()['open']).toBe(false)
  })

  it('names an uploaded file without an extension by its whole name', async () => {
    const { stored } = mount('file', {}, { commands: uploads() as never })
    tab(en['block.media.tabUpload'])
    drop(new File(['abc'], 'LICENSE'))
    await waitFor(() => { expect(stored()['mime']).toBe('LICENSE') })
  })

  it('uses the chosen mode for a preview of a stored block whose mode is empty', async () => {
    const commands = { unfurlUrl: vi.fn(async () => ({ title: 'T', description: '' })) }
    const { stored } = mount('bookmark', { url: 'https://a.test/x', title: 'A', description: '', displayMode: null },
      { commands: commands as never })
    click(en['block.bookmark.refresh'])
    await waitFor(() => { expect(stored()).toMatchObject({ title: 'T', displayMode: 'bookmark' }) })
  })

  it('opens and closes the settings of an automation button', () => {
    mount('button', { label: 'Go' }, { commands: { source: { getSnapshot: () => ({ templates: [] }) } } as never })
    click(en['block.configure'])
    expect(screen.getByLabelText(en['block.button.labelPh'])).toBeTruthy()
    click(en['block.configure'])
    expect(screen.queryByLabelText(en['block.button.labelPh'])).toBeNull()
  })

  it.each(['inline_db', 'linked_db'])('stores a sort added to a list view in a %s block', async (kind) => {
    const tracker = doc('db', { kind: 'db', title: 'Tracker', db: {
      views: [{ id: 'v1', name: 'Table', kind: 'list' }],
      schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }], rows: [{ id: 'r1', title: 'A', status: 'todo', owner: '', date: '', area: [], risk: 'low' }],
    } })
    const commands = { mayWrite: async () => true, source: { getSnapshot: () => ({ templates: [] }), subscribe: () => () => undefined } }
    const { stored } = mount(kind, { dbId: 'db', viewKind: 'list' }, { docs: [tracker], commands: commands as never })
    fireEvent.click(await screen.findByRole('button', { name: en['db.sort'] }))
    click(en['db.addSort'])
    expect(stored()['viewConfig']).toMatchObject({ sorts: [{ property: 'name' }] })
  })
})

describe('synced block edits', () => {
  it('takes the next record once the only save has been echoed', async () => {
    vi.useFakeTimers()
    const commands = { upsertSyncedBlock: vi.fn(async () => null) } as never
    const record = (content: string): SyncedBlockEntity => syncedRecord('echoed', content)
    const block: Block = { id: 'b1', type: 'synced', text: JSON.stringify({ syncId: 'echoed', text: 'start' }) }
    const card = (content: string) => (
      <NotionSpecialBlock block={block} blocks={[block]} doc={doc('plan')} docs={[]} people={[]} t={t} lang="en" now={NOW}
        syncedBlocks={[record(content)]} commands={commands} onOpen={vi.fn()} onUpdateBlock={vi.fn()} onInsertAfter={vi.fn()} />
    )
    const view = render(card('start'))
    write('mine')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    view.rerender(card('mine\n'))
    view.rerender(card('theirs'))
    expect(getSyncedBlockText('echoed')).toBe('theirs')
  })

  it('saves typed text shortly after and ignores records that are older than what was typed', async () => {
    vi.useFakeTimers()
    const upsertSyncedBlock = vi.fn(async () => null)
    const commands = { upsertSyncedBlock } as never
    const record = (content: string): SyncedBlockEntity => syncedRecord('typed', content)
    const block: Block = { id: 'b1', type: 'synced', text: JSON.stringify({ syncId: 'typed', text: 'start' }) }
    const card = (content: string) => (
      <NotionSpecialBlock block={block} blocks={[block]} doc={doc('plan')} docs={[]} people={[]} t={t} lang="en" now={NOW}
        syncedBlocks={[record(content)]} commands={commands} onOpen={vi.fn()} onUpdateBlock={vi.fn()} onInsertAfter={vi.fn()} />
    )
    const view = render(card('start'))
    write('one')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(upsertSyncedBlock).toHaveBeenLastCalledWith({ id: 'typed', content: 'one\n', sourceDocId: 'plan', referencedBy: ['plan'] })
    write('two')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    write('three')
    // The Host echoes the first save while a later one is on its way, then an unrelated record while typing is unsaved.
    view.rerender(card('one\n'))
    view.rerender(card('elsewhere'))
    expect(getSyncedBlockText('typed')).toBe('three\n')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    view.rerender(card('newest'))
    expect(getSyncedBlockText('typed')).toBe('newest')
  })
})

describe('a button on a page that was left', () => {
  it('inserts nothing when its database step finishes later', async () => {
    let finish: () => void = () => undefined
    const run = vi.fn(() => new Promise((resolve) => { finish = () => { resolve({ ok: true, value: null }) } }))
    const onInsertAfter = vi.fn()
    const commands = { run, source: { getSnapshot: () => ({ templates: [] }) } }
    const { view } = mount('button', { label: 'Go', steps: [
      { action: 'add_block', targetId: '', payload: 'x' }, { action: 'add_db_row', targetId: 'db', payload: '' },
    ] }, { commands: commands as never, onInsertAfter })
    click('Go')
    view.unmount()
    await act(async () => { finish() })
    expect(onInsertAfter).not.toHaveBeenCalled()
  })
})

describe('a video uploaded without a caption', () => {
  it('takes the file name as its caption', async () => {
    const { stored } = mount('video', { url: '', caption: '' }, { commands: uploads() as never })
    tab(en['block.media.tabUpload'])
    drop(new File(['x'], 'demo.mp4'))
    await waitFor(() => { expect(stored()).toMatchObject({ caption: 'demo.mp4', assetId: 'as1' }) })
  })
})
