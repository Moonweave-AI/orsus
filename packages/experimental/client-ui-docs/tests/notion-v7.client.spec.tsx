// @vitest-environment jsdom
/**
 * Integration tests for Notion-grade Space Docs v7:
 * 1. Multi-word slash menu matching (`/heading 1`, `/linked database`, `/toggle heading 1`) & Escape clean close.
 * 2. Rich inline formatting (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``) & live `@` avatar mention chips.
 * 3. Linked database embedding + DB row -> full Space page creation/opening + Synced block cross-instance sync.
 * 4. All 12 Database views rendering cleanly without crashing + Form view submitting a real row.
 * 5. Full 3-tab DocIconPicker (Emoji, Colored Lucide Icons, Upload/URL).
 */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { ALL_DB_VIEW_KINDS, DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import { Docs } from '../src/client/Docs.tsx'
import { en } from '../src/client/locales.ts'
import type { DbRowEntity, DocEntity, Person } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
vi.stubGlobal('Highlight', class { readonly ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
afterEach(cleanup)

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana Chen', kind: 'human', self: true },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

function makeModelHook(controller: DocsController) {
  if (controller.ui.getSnapshot().docId === null) controller.select('plan')
  return <T,>(select: (model: DocsModel) => T): T =>
    select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
}

function setCaretAtEnd(el: HTMLElement): void {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const sel = getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

describe('Notion v7 editor, slash menu, inline formatting, and avatar chips', () => {
  it('supports multi-word slash queries (/heading 1, /linked database, /toggle heading 1) and clean Escape on pickerKind without stray @', async () => {
    const trackerDb = doc('db-1', {
      kind: 'db',
      title: 'Sprint Tracker',
      db: {
        views: [{ id: 'v1', name: 'Table', kind: 'table' }],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'status', name: 'Status', type: 'select', show: true },
        ],
        rows: [{ id: 'r1', title: 'Build v7', status: 'progress', owner: 'ana', date: '2026-12-05', area: ['Core'], risk: 'low' }],
      },
    })
    const fake = fakeStore([doc('plan', { body: '\n' }), trackerDb])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')

    const editable = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!

    // 1. Multi-word query "/heading 1" matches Heading 1
    editable.textContent = '/heading 1'
    setCaretAtEnd(editable)
    fireEvent.input(editable)
    const portal1 = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-popover-portal]')
      if (!el) throw new Error('no slash portal')
      return el
    })
    expect(within(portal1).getByRole('option', { name: /^Heading 1/i })).toBeTruthy()

    // 2. Multi-word query "/toggle heading 1" matches Toggle heading 1
    editable.textContent = '/toggle heading 1'
    setCaretAtEnd(editable)
    fireEvent.input(editable)
    expect(await within(document.querySelector<HTMLElement>('[data-popover-portal]')!).findByRole('option', { name: /Toggle heading 1/i })).toBeTruthy()

    // 3. Multi-word query "/linked database" inserts a linked_db block and binds to Sprint Tracker
    editable.textContent = '/linked database'
    setCaretAtEnd(editable)
    fireEvent.input(editable)
    const linkedOpt = await within(document.querySelector<HTMLElement>('[data-popover-portal]')!).findByRole('option', { name: new RegExp(en['slash.linked_db']) })
    fireEvent.mouseDown(linkedOpt)

    // Pick Sprint Tracker in the linked database picker
    const pickBtn = await screen.findByRole('button', { name: /Sprint Tracker/ })
    fireEvent.click(pickBtn)
    expect(await screen.findByText('Build v7')).toBeTruthy()

    // 4. Choosing a pickerKind slash item (/page) then pressing Escape cleans up the injected '@' cleanly!
    const tailEditable = document.querySelectorAll<HTMLElement>('[data-be-text]')[0]!
    tailEditable.textContent = 'Hello /page'
    setCaretAtEnd(tailEditable)
    fireEvent.input(tailEditable)
    const pageOpt = await within(document.querySelector<HTMLElement>('[data-popover-portal]')!).findByRole('option', { name: new RegExp(`^${en['slash.page']}`) })
    fireEvent.mouseDown(pageOpt)

    await waitFor(() => {
      expect(document.querySelector('[data-popover-portal]')).toBeTruthy()
    })
    fireEvent.keyDown(tailEditable, { key: 'Escape' })
    await waitFor(() => {
      expect(tailEditable.textContent).toBe('Hello ')
      expect(tailEditable.textContent).not.toContain('@')
    })
    controller.dispose()
  })

  it('renders rich inline formatting (**bold**, *italic*, ~~strike~~, `code`) and live agent SVG + human monogram + page emoji chips', async () => {
    const body = 'Check **bold**, *italic*, ~~strike~~, `code` with [Scout](mention:agent-scout), [Ana Chen](mention:ana), and [Roadmap](page:road).\n'
    const fake = fakeStore([
      doc('plan', { body }),
      doc('road', { title: 'Roadmap', icon: '🗺️' }),
    ])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')

    const blockText = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
    expect(blockText.querySelector('strong')?.textContent).toBe('bold')
    expect(blockText.querySelector('em')?.textContent).toBe('italic')
    expect(blockText.querySelector('del')?.textContent).toBe('strike')
    expect(blockText.querySelector('code')?.textContent).toBe('code')

    // Agent chip renders open-bot-avatar SVG inside data-chip-avatar="agent"
    const agentAvatar = blockText.querySelector('[data-chip-avatar="agent"]')
    expect(agentAvatar?.querySelector('svg')).toBeTruthy()

    // Human chip renders circular monogram inside data-chip-avatar="human"
    const humanAvatar = blockText.querySelector('[data-chip-avatar="human"]')
    expect(humanAvatar?.textContent).toBe('AC')

    // Page chip renders emoji icon and never leaks raw markdown
    expect(blockText.textContent).toContain('🗺️')
    expect(blockText.textContent).not.toContain('](page:')
    controller.dispose()
  })

  it('syncs edits live between two synced blocks sharing a syncId and renders Notion advanced blocks', async () => {
    const body = [
      '# Main Heading',
      '#### Fourth Level',
      ':::toc {}',
      ':::breadcrumbs {}',
      ':::math {"tex":"\\\\alpha + \\\\beta = \\\\gamma"}',
      ':::tabs {"active":0,"tabs":[{"id":"t1","title":"Overview","body":"Tab body"}]}',
      ':::columns {"cols":["Col A","Col B"]}',
      ':::synced {"syncId":"shared-1","text":"Initial sync"}',
      ':::synced {"syncId":"shared-1","text":"Initial sync"}',
      ':::ai_block {"prompt":"Summarize launch","output":""}',
    ].join('\n') + '\n'
    const fake = fakeStore([doc('plan', { body })])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')

    // TOC auto-lists headings including H4
    const tocNav = screen.getByRole('navigation', { name: en['slash.toc'] })
    expect(within(tocNav).getByText('Main Heading')).toBeTruthy()
    expect(within(tocNav).getByText('Fourth Level')).toBeTruthy()

    // Math renders real KaTeX DOM via renderTexToReact
    const katexBlock = document.querySelector('[data-katex-block] .katex')
    expect(katexBlock).toBeTruthy()
    expect(katexBlock?.textContent).toContain('α')
    expect(katexBlock?.textContent).toContain('β')
    expect(katexBlock?.textContent).toContain('γ')

    // Synced blocks update both nested block editors in lockstep
    const syncedContainers = screen.getAllByLabelText(en['block.synced.label'])
    expect(syncedContainers).toHaveLength(2)
    const firstEditable = syncedContainers[0]!.querySelector<HTMLElement>('[data-be-text]')!
    firstEditable.textContent = 'Live updated sync!'
    fireEvent.input(firstEditable)
    await waitFor(() => {
      expect(syncedContainers[1]!.textContent).toContain('Live updated sync!')
    })
    controller.dispose()
  })
})

describe('All 12 Database views, Form submission, and Row -> Space Page', () => {
  const sampleRows: readonly DbRowEntity[] = [
    {
      id: 'r1',
      title: 'Design System',
      status: 'done',
      owner: 'ana',
      date: '2026-12-02',
      endDate: '2026-12-08',
      area: ['UI'],
      risk: 'low',
      note: 'Tokens finalized',
      values: { 'p-pts': 8, 'p-done': true },
    },
    {
      id: 'r2',
      title: 'Database Engine',
      status: 'progress',
      owner: 'agent-scout',
      date: '2026-12-04',
      endDate: '2026-12-12',
      area: ['Backend'],
      risk: 'high',
      note: 'Views in progress',
      values: { 'p-pts': 12, 'p-done': false },
    },
  ]

  const dbDoc: DocEntity = doc('db-all', {
    kind: 'db',
    title: 'Product Roadmap',
    db: {
      views: ALL_DB_VIEW_KINDS.map((kind, idx) => ({
        id: `v-${idx}`,
        name: en[`db.${kind}`],
        kind,
        ...(kind === 'table' ? { colCalcs: { 'p-pts': 'sum' as const } } : {}),
      })),
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
        { id: 'status', name: 'Status', type: 'select', show: true },
        { id: 'owner', name: 'Owner', type: 'person', show: true },
        { id: 'date', name: 'Target', type: 'date', show: true },
        { id: 'area', name: 'Area', type: 'multi', show: true },
        { id: 'risk', name: 'Risk', type: 'select', show: true },
        { id: 'p-pts', name: 'Points', type: 'number', show: true },
        { id: 'p-done', name: 'Verified', type: 'checkbox', show: true },
      ],
      rows: sampleRows,
    },
  })

  it('renders all 12 database views cleanly, submits a real row from Form view, and opens a row as a full Space page', async () => {
    const fake = fakeStore([dbDoc])
    fake.store.act.mockImplementation(async (action?: string) => {
      if (action === 'openDbRowPage') return { ok: true, value: { pageId: 'row-page-1' }, id: 'a1', patches: [] }
      if (action === 'createDbRow') return { ok: true, value: { id: 'r-new' }, id: 'a2', patches: [] }
      return { ok: true, value: null, id: 'a3', patches: [] }
    })
    const controller = new DocsController(fake.store as never, peopleSource)
    const onOpenDoc = vi.fn()

    render(
      <DatabaseSurface
        t={t}
        lang="en"
        now={NOW}
        commands={controller}
        doc={dbDoc}
        docs={[dbDoc]}
        people={people}
        onOpenDoc={onOpenDoc}
      />,
    )

    // Table view renders summary row (Points sum = 20)
    expect(screen.getByText(/Points · .*20/)).toBeTruthy()

    // Clicking "Open" pill on a row opens its full Space page via openDbRowPage
    const firstDataRow = screen.getAllByRole('row')[1]!
    const openBtn = within(firstDataRow).getByRole('button', { name: en['db.open'] })
    fireEvent.click(openBtn)
    await waitFor(() => {
      expect(fake.store.act).toHaveBeenCalledWith('openDbRowPage', { docId: 'db-all', rowId: 'r1' }, {})
      expect(onOpenDoc).toHaveBeenCalledWith('row-page-1')
    })

    // Switch through EVERY ONE of the 12 views without crashing
    for (const kind of ALL_DB_VIEW_KINDS) {
      const tab = screen.getByRole('tab', { name: en[`db.${kind}`] })
      fireEvent.click(tab)
      expect(tab.getAttribute('aria-selected')).toBe('true')
    }

    // Now on Form view (last tab): submit a real new row!
    const titleInput = screen.getByPlaceholderText(en['db.form.titlePh'])
    fireEvent.change(titleInput, { target: { value: 'Ship GA Release' } })
    fireEvent.click(screen.getByRole('button', { name: en['db.form.submit'] }))
    await waitFor(() => {
      expect(fake.store.act).toHaveBeenCalledWith('createDbRow', expect.objectContaining({
        docId: 'db-all',
        title: 'Ship GA Release',
      }), {})
      expect(screen.getByText(en['db.form.submitted'])).toBeTruthy()
    })
    controller.dispose()
  })

  it('reflects live linked doc title, icon, and trash updates immediately in DatabaseSurface', () => {
    const linkedDb: DocEntity = doc('db-live', {
      kind: 'db',
      title: 'Live DB',
      db: {
        views: [{ id: 'v1', name: 'Table', kind: 'table' }],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
        rows: [
          { id: 'r1', title: 'Stale Title', status: 'todo', owner: 'ana', date: '2026-12-02', area: [], risk: 'low', rowPageId: 'page-1' },
          { id: 'r2', title: 'Trashed Row', status: 'todo', owner: 'ana', date: '2026-12-03', area: [], risk: 'low', rowPageId: 'page-2' },
        ],
      },
    })
    const liveDocs: readonly DocEntity[] = [
      linkedDb,
      doc('page-1', { title: 'Fresh Live Title', icon: '🚀', parent: 'db-live' }),
      doc('page-2', { title: 'Trashed Row', parent: 'db-live', trashed: true }),
    ]
    const fake = fakeStore(liveDocs)
    const controller = new DocsController(fake.store as never, peopleSource)

    render(
      <DatabaseSurface
        t={t}
        lang="en"
        now={NOW}
        commands={controller}
        doc={linkedDb}
        docs={liveDocs}
        people={people}
        onOpenDoc={vi.fn()}
      />,
    )

    expect(screen.getByText('Fresh Live Title')).toBeTruthy()
    expect(screen.queryByText('Stale Title')).toBeNull()
    expect(screen.queryByText('Trashed Row')).toBeNull()
    controller.dispose()
  })
})

describe('Full 3-tab DocIconPicker', () => {
  it('picks Emoji, colored Lucide icon (with Notion tint palette), and uploaded image URL', async () => {
    const fake = fakeStore([doc('plan', { icon: '🚀' })])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')

    // 1. Emoji tab
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('button', { name: '🎯' }))
    expect(fake.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: '🎯' }, {})

    // 2. Icons tab with Blue color tint
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('tab', { name: en['icon.tab.icons'] }))
    fireEvent.click(screen.getByRole('radio', { name: en['icon.color.blue'] }))
    fireEvent.change(screen.getByLabelText(en['icon.search']), { target: { value: 'sparkles' } })
    fireEvent.click(await screen.findByRole('button', { name: 'sparkles' }))
    expect(fake.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: 'icon:lucide:sparkles:blue' }, {})

    // 3. Upload tab via image URL paste
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('tab', { name: en['icon.tab.upload'] }))
    fireEvent.change(screen.getByLabelText(en['icon.urlPlaceholder']), { target: { value: 'https://cdn.example.com/logo.png' } })
    fireEvent.click(screen.getByRole('button', { name: en['icon.applyUrl'] }))
    expect(fake.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: 'icon:img:https://cdn.example.com/logo.png' }, {})
    controller.dispose()
  })
})

describe('keys in the icon picker', () => {
  async function openUpload() {
    const fake = fakeStore([doc('plan', { icon: '🚀' })])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('tab', { name: en['icon.tab.upload'] }))
    return { fake, controller, url: screen.getByLabelText(en['icon.urlPlaceholder']) }
  }

  it('stays open while an input method is composing and closes on Escape', async () => {
    const { controller, url } = await openUpload()
    fireEvent.keyDown(url, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(url, { key: 'Escape', keyCode: 229 })
    fireEvent.keyDown(url, { key: 'a' })
    expect(screen.getByRole('tab', { name: en['icon.tab.upload'] })).toBeTruthy()
    fireEvent.keyDown(url, { key: 'Escape' })
    expect(screen.queryByRole('tab', { name: en['icon.tab.upload'] })).toBeNull()
    controller.dispose()
  })

  it('applies a typed image address on Enter, not on the Enter that confirms an input method candidate', async () => {
    const { fake, controller, url } = await openUpload()
    fireEvent.change(url, { target: { value: 'https://cdn.example.com/logo.png' } })
    fireEvent.keyDown(url, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(url, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(url, { key: 'a' })
    expect(fake.store.act).not.toHaveBeenCalledWith('setDocIcon', expect.anything(), expect.anything())
    fireEvent.keyDown(url, { key: 'Enter' })
    expect(fake.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: 'icon:img:https://cdn.example.com/logo.png' }, {})
    controller.dispose()
  })
})

describe('inline formula popover', () => {
  // jsdom has no layout: a Range reports an empty box.
  beforeEach(() => { Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() }) })
  afterEach(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })

  async function openFormula() {
    const fake = fakeStore([doc('plan', { body: 'Energy\n' })])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    await screen.findByLabelText('plan')
    const editable = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
    editable.textContent = 'Energy /inline math'
    setCaretAtEnd(editable)
    fireEvent.input(editable)
    fireEvent.mouseDown(await screen.findByRole('option', { name: new RegExp(en['slash.inline_math']) }))
    const popover = await screen.findByRole('dialog', { name: en['slash.inline_math'] })
    return { controller, popover, field: within(popover).getByLabelText(en['slash.inline_math']) }
  }
  const popoverNow = () => screen.queryByRole('dialog', { name: en['slash.inline_math'] })
  const paragraph = () => document.querySelector('[data-be-row][data-id="b0"] [data-be-text]')?.textContent

  it('stays open while an input method is composing and closes on Escape without adding a formula', async () => {
    const { controller, field } = await openFormula()
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(field, { key: 'Escape', keyCode: 229 })
    expect(popoverNow()).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(popoverNow()).toBeNull()
    expect(paragraph()).not.toContain('E = mc^2')
    controller.dispose()
  })

  it('adds the typed formula on Enter, and neither while composing nor while the field is blank', async () => {
    const { controller, field } = await openFormula()
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(popoverNow()).toBeTruthy()
    fireEvent.change(field, { target: { value: 'x+y' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(field, { key: 'a' })
    expect(popoverNow()).toBeTruthy()
    expect(paragraph()).not.toContain('x+y')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(popoverNow()).toBeNull()
    await waitFor(() => { expect(paragraph()).toContain('$x+y$') })
    controller.dispose()
  })
})
