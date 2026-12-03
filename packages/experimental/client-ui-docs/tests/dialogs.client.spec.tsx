// @vitest-environment jsdom
/** Share link copy, version history, import and export dialogs, and database CSV export. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { Outcome } from '../src/client/controller.ts'
import { DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import { HistoryDialog, ImportExportDialog, ShareDialog, downloadDoc } from '../src/client/Dialogs.tsx'
import { en } from '../src/client/locales.ts'
import type { DocRevision, Person } from '../src/client/types.ts'
import { doc } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.stubGlobal('CSS', { highlights: new Map() })
})

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const NOW = 1_000_000_000
const ok = (value: unknown = null): Outcome => ({ ok: true, value } as Outcome)

function fakeCommands(run: (action: string, args: unknown) => Promise<Outcome>) {
  const commands = { run: vi.fn(run), reloadBody: vi.fn() }
  return commands
}

function dialogProps(commands: ReturnType<typeof fakeCommands>) {
  return {
    t, lang: 'en', now: NOW, commands: commands as never, docs: [], people, report: vi.fn(), onClose: vi.fn(),
  }
}

/** Replaces download plumbing that jsdom lacks and records each download. */
function stubDownloads() {
  const create = vi.fn((blob: Blob) => `blob:${blob.type}`)
  const revoke = vi.fn()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
  const names: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { names.push(this.download) })
  return { create, revoke, names }
}

describe('ShareDialog copy link', () => {
  it('reports the copied link even when the clipboard write is rejected or the clipboard is absent', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const props = dialogProps(fakeCommands(async () => ok()))
    render(<ShareDialog {...props} doc={doc('plan')} />)
    fireEvent.click(screen.getByRole('button', { name: en['share.copyLink'] }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#/docs/plan')) })
    expect(props.report).toHaveBeenCalledWith({ ok: true, value: null }, en['share.copied'])
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    fireEvent.click(screen.getByRole('button', { name: en['share.copyLink'] }))
    expect(props.report).toHaveBeenCalledTimes(2)
  })
})

describe('HistoryDialog', () => {
  const revisions: DocRevision[] = [
    { id: 'r2', sequence: 2, text: 'new\nline', authorId: 'agent-scout', createdAt: NOW - 60_000, current: true },
    { id: 'r1', sequence: 1, text: 'new', authorId: 'ana', createdAt: NOW - 3_600_000, current: false },
  ]

  it('lists revisions, filters them by author, and restores an older version', async () => {
    const commands = fakeCommands(async action => action === 'listDocRevisions' ? ok({ revisions }) : ok())
    const props = dialogProps(commands)
    render(<HistoryDialog {...props} doc={doc('plan')} />)
    const list = await screen.findByRole('listbox', { name: en['menu.history'] })
    expect(within(list).getAllByRole('option')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: en['history.agents'] }))
    expect(within(list).getAllByRole('option')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en['history.named'] }))
    fireEvent.click(screen.getByRole('button', { name: en['history.all'] }))
    fireEvent.click(within(list).getAllByRole('option')[1]!)
    fireEvent.click(screen.getByRole('button', { name: en['history.restore'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('restoreDocRevision', { id: 'plan', revisionId: 'r1' }) })
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.reloadBody).toHaveBeenCalled()
    expect(props.report).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), en['history.restored'])
  })

  it('shows the empty state when the list is empty, unreadable or refused', async () => {
    for (const outcome of [ok(null), ok({}), { ok: false, status: 'invalid' } as Outcome]) {
      const props = dialogProps(fakeCommands(async () => outcome))
      render(<HistoryDialog {...props} doc={doc('plan')} />)
      expect(await screen.findByText(en['history.emptyTitle'])).toBeTruthy()
      cleanup()
    }
  })

  it('keeps the dialog open when a restore is refused', async () => {
    const commands = fakeCommands(async action => action === 'listDocRevisions' ? ok({ revisions }) : { ok: false, status: 'invalid' } as Outcome)
    const props = dialogProps(commands)
    render(<HistoryDialog {...props} doc={doc('plan')} />)
    const list = await screen.findByRole('listbox', { name: en['menu.history'] })
    fireEvent.click(within(list).getAllByRole('option')[1]!)
    fireEvent.click(screen.getByRole('button', { name: en['history.restore'] }))
    await waitFor(() => { expect(props.report).toHaveBeenCalled() })
    expect(props.onClose).not.toHaveBeenCalled()
    expect(commands.reloadBody).not.toHaveBeenCalled()
  })
})

describe('downloadDoc', () => {
  it('downloads a text payload through a temporary object URL', () => {
    const { create, revoke, names } = stubDownloads()
    downloadDoc('notes.md', '# hi', 'text/markdown;charset=utf-8')
    expect(names).toEqual(['notes.md'])
    expect(create).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:text/markdown;charset=utf-8')
  })

  it('does nothing when the browser cannot create object URLs', () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: undefined }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    downloadDoc('notes.md', '# hi', 'text/markdown')
    expect(click).not.toHaveBeenCalled()
  })
})

describe('ImportExportDialog', () => {
  const baseDoc = doc('plan', { title: 'My Plan' })
  const render_ = (commands: ReturnType<typeof fakeCommands>) => {
    const props = { ...dialogProps(commands), onOpen: vi.fn() }
    render(<ImportExportDialog {...props} doc={baseDoc} bodyText="a < b & c" />)
    return props
  }
  const choose = (file: File): void => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, { target: { files: [file] } })
  }

  it('imports a CSV file as a new database with its rows', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'new-db' }) : ok())
    const props = render_(commands)
    choose(new File(['Name,Status,Owner,Date,Area,Risk,Note\n"Row A",x,ana,2026-12-01,Core; Edge,low,hello\n,x\n'], 'tasks.csv'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-db') })
    expect(commands.run).toHaveBeenCalledWith('createDoc', { title: 'tasks', parent: null, kind: 'db' })
    expect(commands.run).toHaveBeenCalledWith('importDbCsv', {
      docId: 'new-db',
      rows: [
        { title: 'Row A', status: 'todo', owner: 'ana', date: '2026-12-01', area: ['Core', 'Edge'], risk: 'low', note: 'hello' },
        { title: en['title.untitled'], status: 'todo', owner: '', date: '', area: [], risk: 'low' },
      ],
    })
    expect(props.onClose).toHaveBeenCalled()
  })

  it('imports a header-only CSV without rows and ignores a refused import', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'empty-db' }) : ok())
    const props = render_(commands)
    choose(new File(['Name,Status\n'], 'empty.csv'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('empty-db') })
    expect(commands.run).not.toHaveBeenCalledWith('importDbCsv', expect.anything())
    cleanup()
    const refused = fakeCommands(async () => ({ ok: false, status: 'invalid' }) as Outcome)
    const refusedProps = render_(refused)
    choose(new File(['Name\nx\n'], 'x.csv'))
    await waitFor(() => { expect(refusedProps.report).toHaveBeenCalled() })
    expect(refusedProps.onOpen).not.toHaveBeenCalled()
  })

  it('imports Markdown as a page and exports Markdown or HTML', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'new-page' }) : ok())
    const props = render_(commands)
    choose(new File(['# Body'], 'readme.md'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-page') })
    expect(commands.run).toHaveBeenCalledWith('writeDoc', { id: 'new-page', text: '# Body' })
    cleanup()

    const { names, create } = stubDownloads()
    const exporting = render_(fakeCommands(async () => ok()))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.export'] }))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.exportAction'] }))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.export'] }))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.format.html'] }))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.exportAction'] }))
    expect(names).toEqual(['my-plan.md', 'my-plan.html'])
    expect(create).toHaveBeenCalledTimes(2)
    expect(exporting.onClose).toHaveBeenCalled()
  })
})

describe('DatabaseSurface CSV export', () => {
  it('names the file after the database, or "database" when the title is empty', () => {
    const { names } = stubDownloads()
    for (const title of ['Product Roadmap', '']) {
      const db = doc('db', { kind: 'db', title, db: { views: [], schema: [], rows: [] } })
      const report = vi.fn()
      render(<DatabaseSurface t={t} lang="en" now={NOW} commands={fakeCommands(async () => ok()) as never} doc={db} docs={[db]} people={people} report={report} />)
      fireEvent.click(screen.getByRole('button', { name: en['db.more'] }))
      fireEvent.click(screen.getByText(en['db.exportCsv']))
      expect(report).toHaveBeenCalledWith({ ok: true, value: null }, 'Exported 0 rows as CSV')
      cleanup()
    }
    expect(names).toEqual(['product-roadmap.csv', 'database.csv'])
  })
})
