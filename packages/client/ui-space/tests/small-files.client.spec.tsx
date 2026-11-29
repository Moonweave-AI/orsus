// @vitest-environment jsdom
/** Markdown export, line diff tails, project links and the rename and delete dialogs under concurrent use. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { documentMarkdown } from '../src/client/document-markdown.ts'
import { diffLines } from '../src/client/project-diff.ts'
import { parseProjectLink, projectLink } from '../src/client/project.ts'
import { countAuthors, BlockAuthors, type SpaceDocsPort } from '../src/client/SpaceDocsAccess.tsx'
import { DeleteProjectEntry, RenameProjectEntry } from '../src/client/ProjectEntryDialogs.tsx'
import type { ProjectEntryOutcome } from '../src/client/project-store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import type { SpaceBlock } from '../src/client/store.ts'

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

describe('documentMarkdown', () => {
  it('serializes every block kind with escaped links, longer fences and nested containers', () => {
    const blocks: SpaceBlock[] = [
      { id: '1', type: 'code', language: null, text: 'a ```` b' },
      { id: '2', type: 'code', language: 'ts', text: 'x' },
      { id: '3', type: 'equation', text: 'E=mc^2' },
      { id: '4', type: 'divider' },
      { id: '5', type: 'quote', text: 'one\n\ntwo' },
      { id: '6', type: 'databaseView', databasePageId: 'db', viewId: null },
      { id: '7', type: 'callout', tone: 'info', text: '', children: [] },
      { id: '7b', type: 'callout', tone: 'warn', text: 'bare' },
      { id: '8', type: 'toggle', text: 'Title', children: [{ id: '8a', type: 'paragraph', text: 'inner' }] },
      { id: '9', type: 'toggle', text: '' },
      { id: '10', type: 'columns', left: 'L', right: 'R' },
      { id: '11', type: 'image', uri: 'https://x/a>b.png', title: 'a [b]' },
      { id: '12', type: 'file', uri: 'file:///f', title: 'F' },
      { id: '13', type: 'bookmark', uri: 'https://b', title: 'B' },
      { id: '14', type: 'linkedContent', url: '', label: 'Linked', display: 'card', width: 'full' },
      { id: '15', type: 'video', uri: 'https://v' },
      { id: '16', type: 'reference', pageId: 'p' },
      { id: '17', type: 'synced', sourcePageId: 's', blockId: 'b' },
      { id: '18', type: 'agentEmbed', agentId: 'a' },
      { id: '19', type: 'diagram', format: 'mermaid', source: 'graph TD', title: 'D', width: 'full' },
      { id: '20', type: 'button', label: 'Go', action: null },
      { id: '21', type: 'list', ordered: false, text: 'item' },
      { id: '22', type: 'todo', checked: false, text: 'todo' },
      { id: '23', type: 'heading', level: 1, text: 'H' },
    ]
    const markdown = documentMarkdown(blocks)
    expect(markdown).toContain('`````\na ```` b')
    expect(markdown).toContain('![a \\[b\\]](<https://x/a%3Eb.png>)')
    expect(markdown).toContain('$$\nE=mc^2\n$$')
    expect(markdown).toContain('> one\n>\n> two')
    expect(markdown).toContain('[[db]]')
    expect(markdown).toContain('Title\n\ninner')
    expect(markdown).toContain('[F](<file:///f>)')
    expect(markdown).toContain('[[s#b]]')
    expect(markdown).toContain('```mermaid\ngraph TD\n```')
    expect(markdown).toContain('- item\n- [ ] todo')
    expect(() => documentMarkdown([{ id: 'x', type: 'unknown' } as never])).toThrow('Unsupported document block')
  })
})

describe('diffLines tails', () => {
  it('keeps trailing lines that exist only on the right', () => {
    expect(diffLines('a', 'a\nb\nc')).toEqual([
      { kind: 'same', text: 'a' }, { kind: 'added', text: 'b' }, { kind: 'added', text: 'c' },
    ])
    expect(diffLines('b', 'a\nb')?.map(line => line.kind)).toEqual(['added', 'same'])
    expect(diffLines('x', 'y')?.map(line => line.kind).sort()).toEqual(['added', 'removed'])
    expect(diffLines('x\nz', 'y')?.map(line => line.kind)).toContain('added')
  })
})

describe('parseProjectLink', () => {
  it('rejects links without a Space, accepts a missing path, and keeps an explicit kind', () => {
    expect(parseProjectLink('#cantilune-project=mount=m')).toBeNull()
    expect(parseProjectLink('#cantilune-project=space=s')).toEqual({ spaceId: 's', mountId: null, path: '' })
    expect(parseProjectLink(projectLink('s', 'm', 'a/b', 'directory'))).toEqual({ spaceId: 's', mountId: 'm', path: 'a/b', kind: 'directory' })
    expect(parseProjectLink('#cantilune-project=space=s&kind=other')).toBeNull()
    expect(parseProjectLink('not a url')).toBeNull()
    expect(parseProjectLink('https://x/#cantilune-project=space=s&path=p')?.path).toBe('p')
  })
})

describe('countAuthors', () => {
  it('orders by count, then by name with the unknown author last', () => {
    const entry = (authorId: string | null) => ({ blockId: String(Math.random()), authorId, revisionId: 'r' })
    expect(countAuthors([entry('b'), entry('a'), entry(null), entry('a'), entry(null), entry('c')]))
      .toEqual([['a', 2], [null, 2], ['b', 1], ['c', 1]].sort(() => 0).map(pair => pair) as never)
    expect(countAuthors([entry(null), entry(null), entry('a'), entry('a')])).toEqual([['a', 2], [null, 2]])
    expect(countAuthors([entry('a'), entry(null)])).toEqual([['a', 1], [null, 1]])
    expect(countAuthors([entry(null), entry('a')])).toEqual([['a', 1], [null, 1]])
  })
})

describe('BlockAuthors failures', () => {
  it('reports a rejection that is not an Error', async () => {
    const port = { blockAuthors: vi.fn(async () => { throw 'plain refusal' }) } as unknown as SpaceDocsPort
    render(<BlockAuthors port={port} pageId="p" actorId="a" nameOf={id => id} t={t} />)
    fireEvent.click(screen.getByText(en['docs.authors.title']))
    expect((await screen.findByRole('alert')).textContent).toBe('plain refusal')
  })
})

const target = { mountId: 'm', relativePath: 'dir/file.txt', kind: 'file' } as const
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('RenameProjectEntry', () => {
  it('ignores empty, unchanged and concurrent submissions and cannot be dismissed while busy', async () => {
    const pending = deferred<ProjectEntryOutcome>()
    const rename = vi.fn(() => pending.promise)
    const onClose = vi.fn()
    const { container } = render(<RenameProjectEntry target={target} actions={{ renameProjectEntry: rename }} t={t} onClose={onClose} />)
    const form = container.ownerDocument.querySelector('form') as HTMLFormElement
    const input = screen.getByRole('textbox')
    fireEvent.submit(form)
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.submit(form)
    expect(rename).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'dir/other.txt' } })
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(rename).toHaveBeenCalledOnce()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    for (const close of screen.getAllByRole('button', { name: en['confirm.cancel'] })) fireEvent.click(close)
    expect(onClose).not.toHaveBeenCalled()
    pending.resolve({ status: 'exists' })
    expect((await screen.findByRole('alert')).textContent).toBe(en['files.entry.exists'])
  })

  it('closes after the Host reports done and renames a path without a folder', async () => {
    const onClose = vi.fn()
    const rename = vi.fn(async (): Promise<ProjectEntryOutcome> => ({ status: 'done' }))
    render(<RenameProjectEntry target={{ mountId: null, relativePath: 'file.txt', kind: 'file' }} actions={{ renameProjectEntry: rename }} t={t} onClose={onClose} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'moved.txt' } })
    fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement)
    await waitFor(() => { expect(onClose).toHaveBeenCalledOnce() })
    expect(rename).toHaveBeenCalledWith(null, 'file.txt', 'moved.txt')
  })

  it('closes from the close control while idle', () => {
    const onClose = vi.fn()
    render(<RenameProjectEntry target={target} actions={{ renameProjectEntry: vi.fn() }} t={t} onClose={onClose} />)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    fireEvent.click(screen.getAllByRole('button', { name: en['confirm.cancel'] })[0] as HTMLElement)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('DeleteProjectEntry', () => {
  it('shows a failure, blocks a second confirmation while busy, and then closes on done', async () => {
    const first = deferred<ProjectEntryOutcome>()
    const remove = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ status: 'done' })
    const onClose = vi.fn()
    render(<DeleteProjectEntry target={{ mountId: 'm', relativePath: 'dir', kind: 'directory' }} actions={{ deleteProjectEntry: remove }} t={t} onClose={onClose} />)
    expect(screen.getByText(en['files.deleteDirectory'])).toBeTruthy()
    const confirm = (): HTMLElement => screen.getByRole('button', { name: new RegExp(`${en['files.deleteConfirm']}|${en['files.deleting']}`) })
    fireEvent.click(confirm())
    fireEvent.click(confirm())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(remove).toHaveBeenCalledOnce()
    first.resolve({ status: 'missing' })
    expect((await screen.findByRole('alert')).textContent).toBe(en['files.entry.missing'])
    fireEvent.click(confirm())
    await waitFor(() => { expect(onClose).toHaveBeenCalledOnce() })
  })

  it('closes from cancel while idle and describes a file', () => {
    const onClose = vi.fn()
    render(<DeleteProjectEntry target={target} actions={{ deleteProjectEntry: vi.fn() }} t={t} onClose={onClose} />)
    expect(screen.getByText(en['files.deleteFile'])).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['confirm.cancel'] })[0] as HTMLElement)
    expect(onClose).toHaveBeenCalled()
  })
})
