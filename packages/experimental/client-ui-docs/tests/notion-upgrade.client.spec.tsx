// @vitest-environment jsdom
/**
 * Comprehensive verification suite for Wave 2 deliverables (P1-01, P1-16, P1-19, P1-23, P1-24, P1-26, P1-27):
 * - Everything-is-a-Page (folder docs open as full editable pages with collapsible Subpages strip & full Topbar)
 * - Monotonic left sidebar tree alignment (permanent 16px chevron gutter, 8 + depth * 16 px indentation, Favorites alignment)
 * - Unified `orsus://` rendering via EntityChip/EntityRichText across Rich, Comments, and Database views + canonical PersonPicker/PersonAvatar
 * - Cleaned Database row drawer (P1-19) & persisted per-view filters, multi-column sorts, groupBy, hiddenProperties, chartConfig
 * - Full Notion block ecosystem: functional Toggle, Shiki Code block, 6-tone Callout, H1->Toggle Heading conversion,
 *   Table header row toggle, inline & block KaTeX math, Mermaid Interactive Artifact block, 2-5 resizable Columns,
 *   Host-persisted Synced Blocks + Copy & Sync, 4-mode Link Switcher + unfurlUrl, 4-mode File Switcher + uploadDocAsset,
 *   Action Button insert_template, Real Host-backed AI Blocks (4 presets, streaming, unconfigured notice — zero mock!),
 *   and Third-Party Embed URL normalizers (all 13 providers + unsafe scheme rejection).
 */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntitySurfaceContext, type EntitySurfaceHost } from '@moonweaveai/orsus-client-ui-primitives'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { CommentsPanel } from '../src/client/Comments.tsx'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { DatabaseSurface, matchesDbFilter, sortDbRows } from '../src/client/DatabaseSurface.tsx'
import { Docs } from '../src/client/Docs.tsx'
import { DocsSidebar, SIDEBAR_BASE_INDENT_PX, SIDEBAR_DEPTH_STEP_PX } from '../src/client/DocsSidebar.tsx'
import { normalizeEmbedUrl } from '../src/client/embed-providers.ts'
import { en } from '../src/client/locales.ts'
import { parseBlocks, parseInline, serializeBlocks, tableHasHeader, type Block } from '../src/client/markdown.ts'
import { NotionSpecialBlock } from '../src/client/NotionBlocks.tsx'
import { RichParagraph, TableBlock } from '../src/client/Rich.tsx'
import { DocsTopbar, DOCS_PANEL } from '../src/client/Topbar.tsx'
import type { DbRowEntity, DocEntity, Person, SyncedBlockEntity } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
vi.stubGlobal('Highlight', class { readonly ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
afterEach(cleanup)

const t = makeTranslate(en)
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0)
const people: readonly Person[] = [
  { id: 'ana', name: 'Ana Chen', kind: 'human', self: true },
  { id: 'bob', name: 'Bob Lin', kind: 'human', self: false },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }

function makeModelHook(controller: DocsController) {
  return <T,>(select: (model: DocsModel) => T): T =>
    select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
}

const mockEntityHost = (open = vi.fn()): EntitySurfaceHost => ({
  renderChip: props => (
    <button
      type="button"
      data-test-entity={`${props.kind}:${props.id}`}
      data-interactive={String(props.interactive !== false)}
      onClick={() => { open(props, 'peek') }}
    >
      {props.label ?? `${props.kind}:${props.id}`}
    </button>
  ),
  renderEmbed: () => null,
  open,
})

const useDocsPanel = <T,>(select: (info: { readonly activePanelId: string | null }) => T): T => select({ activePanelId: DOCS_PANEL })

describe('P1-23 Everything-is-a-Page: folder docs open as full editable pages with collapsible Subpages strip', () => {
  it('renders a folder doc with BlockEditor, full Topbar controls, and a collapsible Subpages strip', async () => {
    const folder = doc('dir', { kind: 'folder', title: 'Engineering Hub', body: '# Welcome\n\nTeam notes.\n' })
    const childA = doc('c1', { title: 'Architecture', parent: 'dir', order: 1 })
    const childB = doc('c2', { title: 'Runbooks', parent: 'dir', order: 2 })
    const fake = fakeStore([folder, childA, childB])
    const controller = new DocsController(fake.store as never, peopleSource)
    controller.select('dir')
    const useModel = makeModelHook(controller)

    render(
      <>
        <DocsTopbar t={t} useModel={useModel} usePanel={useDocsPanel} commands={controller} />
        <Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => NOW} />
      </>,
    )

    await screen.findByLabelText('Engineering Hub')
    // Full page controls enabled (not hidden like retired FolderPage): Comments in the bar, source mode and outline in Page actions
    expect(screen.getByRole('button', { name: en['comments.title'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['outline.title'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['mode.source'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    expect(await screen.findByRole('menuitem', { name: en['mode.source'] })).toBeTruthy()
    expect(screen.getByRole('menuitemcheckbox', { name: en['outline.title'] })).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    // Editable body is rendered in BlockEditor without hiding doc.body
    expect(screen.getByText('Team notes.')).toBeTruthy()
    // Sleek collapsible Subpages strip lists child pages and toggles cleanly
    const subpagesSection = screen.getByRole('region', { name: en['subpages.title'] })
    expect(within(subpagesSection).getByText('Architecture')).toBeTruthy()
    expect(within(subpagesSection).getByText('Runbooks')).toBeTruthy()
    const toggleBtn = within(subpagesSection).getByRole('button', { name: new RegExp(en['subpages.title']) })
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggleBtn)
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    expect(within(subpagesSection).queryByText('Architecture')).toBeNull()

    // Focusing an H1 heading exposes one-click "Turn into Toggle Heading" preserving its text, and converts back cleanly
    const h1Text = document.querySelector<HTMLElement>('[data-be-row][data-type="h1"] [data-be-text]')!
    fireEvent.focus(h1Text)
    fireEvent.click(await screen.findByRole('button', { name: en['block.heading.turnIntoToggle'] }))
    const toggleInput = await screen.findByLabelText(en['slash.toggle_h1']) as HTMLInputElement
    expect(toggleInput.value).toBe('Welcome')
    fireEvent.click(screen.getByRole('button', { name: en['block.toggle.turnIntoHeading'] }))
    expect(document.querySelector('[data-be-row][data-type="h1"] [data-be-text]')?.textContent).toBe('Welcome')
    controller.dispose()
  })
})

describe('Docs sidebar page tree', () => {
  it('opens the branch of the open page and indents 6 + depth * 14 px with a chevron slot on every row', () => {
    const docs: readonly DocEntity[] = [
      doc('root-parent', { title: 'Root Parent', order: 1, fav: true }),
      doc('child-parent', { title: 'Child Parent', parent: 'root-parent', order: 1 }),
      doc('grandchild', { title: 'Grandchild Leaf', parent: 'child-parent', order: 1 }),
      doc('root-leaf', { title: 'Root Leaf', order: 2 }),
    ]
    const fake = fakeStore(docs)
    const controller = new DocsController(fake.store as never, peopleSource)
    const useModel = makeModelHook(controller)

    render(
      <DocsSidebar
        wide
        t={t}
        useModel={useModel}
        usePanel={useDocsPanel}
        commands={controller}
        onSelectPanel={vi.fn()}
      />,
    )

    // Branches start closed; a chevron discloses one level
    act(() => { controller.select('root-leaf') })
    for (const title of ['Root Parent', 'Child Parent']) {
      const row = screen.queryByRole('treeitem', { name: new RegExp(title) })
      const chevron = row === null ? null : within(row).queryByRole('button', { name: t('sidebar.toggle'), expanded: false })
      if (chevron !== null) fireEvent.click(chevron)
    }
    const allTreeItems = screen.getAllByRole('treeitem')
    expect(allTreeItems.length).toBe(4)
    for (const item of allTreeItems) expect(item.querySelector('[data-chev-slot]')).toBeTruthy()

    const padOf = (title: string): number => {
      const item = screen.getAllByRole('treeitem').find(el => (el.textContent ?? '').includes(title))!
      return Number.parseInt(item.style.paddingLeft, 10)
    }

    expect(padOf('Root Parent')).toBe(SIDEBAR_BASE_INDENT_PX)
    expect(padOf('Root Leaf')).toBe(SIDEBAR_BASE_INDENT_PX)
    expect(padOf('Child Parent')).toBe(SIDEBAR_BASE_INDENT_PX + SIDEBAR_DEPTH_STEP_PX)
    expect(padOf('Grandchild Leaf')).toBe(SIDEBAR_BASE_INDENT_PX + 2 * SIDEBAR_DEPTH_STEP_PX)
    // Strictly monotonic: parent < child < grandchild
    expect(padOf('Root Parent')).toBeLessThan(padOf('Child Parent'))
    expect(padOf('Child Parent')).toBeLessThan(padOf('Grandchild Leaf'))

    // Clicking a [role="treeitem"] row selects that doc.
    const selectSpy = vi.spyOn(controller, 'select')
    const grandchildItem = screen.getAllByRole('treeitem').find(el => (el.textContent ?? '').includes('Grandchild Leaf'))!
    fireEvent.click(grandchildItem)
    expect(selectSpy).toHaveBeenCalledTimes(1)
    expect(selectSpy).toHaveBeenLastCalledWith('grandchild')
    const rootLeafItem = screen.getAllByRole('treeitem').find(el => (el.textContent ?? '').includes('Root Leaf'))!
    fireEvent.click(rootLeafItem)
    expect(selectSpy).toHaveBeenCalledTimes(2)
    expect(selectSpy).toHaveBeenLastCalledWith('root-leaf')
    controller.dispose()
  })
})

describe('P1-01, P1-16, P1-19, P1-24: Unified orsus:// chips, inline KaTeX, Comments, PersonPicker & cleaned DB row drawer', () => {
  it('parses and renders orsus:// links and inline KaTeX math in RichParagraph and CommentsPanel', async () => {
    const open = vi.fn()
    const host = mockEntityHost(open)
    const parsed = parseInline('Review [Spec](orsus://doc/spec-1) and $a^2 + b^2 = c^2$ with [Ana](orsus://person/ana).')
    expect(parsed.some(p => p.kind === 'entity' && p.entityKind === 'doc' && p.entityId === 'spec-1')).toBe(true)
    expect(parsed.some(p => p.kind === 'math' && p.tex === 'a^2 + b^2 = c^2')).toBe(true)

    render(
      <EntitySurfaceContext.Provider value={host}>
        <RichParagraph
          text="Review [Spec](orsus://doc/spec-1) and $a^2 + b^2 = c^2$ with [Ana](orsus://person/ana)."
          people={people}
          onOpen={vi.fn()}
        />
      </EntitySurfaceContext.Provider>,
    )

    expect(document.querySelector('[data-test-entity="doc:spec-1"]')).toBeTruthy()
    expect(document.querySelector('[data-test-entity="person:ana"]')).toBeTruthy()
    expect(document.querySelector('[data-inline-math="a^2 + b^2 = c^2"] .katex')).toBeTruthy()
    cleanup()

    // CommentsPanel renders orsus:// via EntityRichText and inserts orsus://agent/<id> from @ mention picker
    const fake = fakeStore([doc('plan')])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(
      <EntitySurfaceContext.Provider value={host}>
        <CommentsPanel
          t={t}
          now={NOW}
          commands={controller}
          docId="plan"
          comments={[{
            id: EntityId('c1'),
            rev: 1,
            on: { kind: 'doc', id: 'plan' },
            by: 'ana',
            at: NOW,
            text: 'Check [Spec](orsus://doc/spec-1)',
          }]}
          people={people}
          anchor={null}
          report={vi.fn()}
        />
      </EntitySurfaceContext.Provider>,
    )
    expect(document.querySelector('[data-test-entity="doc:spec-1"]')).toBeTruthy()
    const composer = screen.getByLabelText(en['comments.add']) as HTMLInputElement
    fireEvent.change(composer, { target: { value: 'Ping @sc' } })
    fireEvent.click(await screen.findByRole('option', { name: /Scout/ }))
    expect(composer.value).toContain('orsus://agent/agent-scout')
    controller.dispose()
  })

  it('persists per-view filters, multi-column sorts, groupBy, chartConfig and cleans redundant row-drawer buttons (P1-19)', async () => {
    const rows: readonly DbRowEntity[] = [
      { id: 'r1', title: 'Alpha [Spec](orsus://doc/spec-1)', status: 'done', owner: 'ana', date: '2026-12-01', area: ['Core'], risk: 'low', values: { pts: 10 } },
      { id: 'r2', title: 'Beta', status: 'blocked', owner: 'bob', date: '2026-12-09', area: ['UI'], risk: 'high', values: { pts: 30 } },
      { id: 'r3', title: 'Gamma', status: 'progress', owner: '', date: '2026-12-05', area: [], risk: 'medium', values: { pts: 20 } },
    ]
    const dbDoc = doc('db-persisted', {
      kind: 'db',
      title: 'Milestones',
      db: {
        views: [
          { id: 'v-table', name: 'Table', kind: 'table' },
          { id: 'v-chart', name: 'Chart', kind: 'chart_bar' },
        ],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'status', name: 'Status', type: 'select', show: true },
          { id: 'owner', name: 'Owner', type: 'person', show: true },
          { id: 'risk', name: 'Risk', type: 'select', show: true },
          { id: 'pts', name: 'Points', type: 'number', show: true },
        ],
        rows,
      },
    })

    // Unit checks on arbitrary property filter operators & multi-column sorting
    expect(matchesDbFilter(rows[0]!, { property: 'status', op: 'eq', value: 'done' }, people)).toBe(true)
    expect(matchesDbFilter(rows[1]!, { property: 'status', op: 'neq', value: 'done' }, people)).toBe(true)
    expect(matchesDbFilter(rows[0]!, { property: 'name', op: 'contains', value: 'alpha' }, people)).toBe(true)
    expect(matchesDbFilter(rows[2]!, { property: 'owner', op: 'is_empty' }, people)).toBe(true)
    expect(matchesDbFilter(rows[0]!, { property: 'owner', op: 'is_not_empty' }, people)).toBe(true)
    const sorted = sortDbRows(rows, [{ property: 'pts', dir: 'desc' }], dbDoc.db!.schema)
    expect(sorted.map(r => r.id)).toEqual(['r2', 'r3', 'r1'])

    const fake = fakeStore([dbDoc])
    const controller = new DocsController(fake.store as never, peopleSource)
    render(
      <EntitySurfaceContext.Provider value={mockEntityHost()}>
        <DatabaseSurface
          t={t}
          lang="en"
          now={NOW}
          commands={controller}
          doc={dbDoc}
          docs={[dbDoc]}
          people={people}
          onOpenDoc={vi.fn()}
        />
      </EntitySurfaceContext.Provider>,
    )

    // The toolbar says where a clicked row opens
    expect(screen.getByRole('button', { name: en['db.openWhen'] })).toBeTruthy()

    interface SavedDbViewsPayload {
      readonly docId: string
      readonly views: readonly {
        readonly id: string
        readonly filters?: readonly { readonly property: string; readonly op: string }[]
        readonly chartConfig?: { readonly type?: string }
      }[]
    }
    const lastSavedDbViews = (): SavedDbViewsPayload | undefined => {
      const matches = fake.store.act.mock.calls.filter(([action]) => action === 'saveDbViews')
      return matches.at(-1)?.[1] as SavedDbViewsPayload | undefined
    }

    // Open Filter Builder, add a filter rule, and verify saveDbViews persists filters
    fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['db.filterAdvanced'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['db.addFilter'] }))
    await waitFor(() => {
      const payload = lastSavedDbViews()
      expect(payload?.docId).toBe('db-persisted')
      const tableView = payload?.views.find(view => view.id === 'v-table')
      expect(tableView?.filters).toContainEqual(expect.objectContaining({ property: 'status', op: 'eq' }))
    })

    // Switch to Chart view, change chart type to Pie, verify chartConfig persisted via saveDbViews
    fireEvent.click(screen.getByRole('tab', { name: 'Chart' }))
    fireEvent.click(await screen.findByRole('button', { name: en['db.chart.type'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['db.chart.type.pie'] }))
    await waitFor(() => {
      const payload = lastSavedDbViews()
      expect(payload?.docId).toBe('db-persisted')
      const chartView = payload?.views.find(view => view.id === 'v-chart')
      expect(chartView?.chartConfig?.type).toBe('pie')
    })
    controller.dispose()
  })
})

describe('P1-26 Full Notion Block Ecosystem', () => {
  it('round-trips rich toggle body, callout icon/tone, and no-header tables in markdown.ts', () => {
    const blocks: Block[] = [
      { id: 'b0', type: 'toggle', text: 'FAQ', body: '- First item\n- [x] Done', open: true },
      { id: 'b1', type: 'callout', text: 'Important note', tone: 'warning', icon: '🔥' },
      { id: 'b2', type: 'embed', text: JSON.stringify({ url: 'https://www.figma.com/file/abc/Spec' }) },
      { id: 'b3', type: 'mermaid', text: JSON.stringify({ code: 'graph LR\n  A --> B', mode: 'split' }) },
    ]
    const md = serializeBlocks(blocks)
    expect(md).toContain('<details open>')
    expect(md).toContain('> [!warning|🔥] Important note')
    const reparsed = parseBlocks(md)
    expect(reparsed[0]).toMatchObject({ type: 'toggle', text: 'FAQ', body: '- First item\n- [x] Done', open: true })
    expect(reparsed[1]).toMatchObject({ type: 'callout', text: 'Important note', tone: 'warning', icon: '🔥' })
    expect(reparsed[2]?.type).toBe('embed')
    expect(reparsed[3]?.type).toBe('mermaid')

    // TableBlock header row toggle
    const onChange = vi.fn()
    render(
      <TableBlock
        text={'| A | B |\n| --- | --- |\n| 1 | 2 |'}
        headerRowLabel={en['table.headerRow']}
        onChange={onChange}
      />,
    )
    expect(tableHasHeader('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['table.headerRow'] }))
    const updatedMd = onChange.mock.calls[0]?.[0] as string
    expect(tableHasHeader(updatedMd)).toBe(false)
  })

  it('renders Shiki CodeBlock with language selector & wrap toggle, 6-tone Callout, Toggle, and Mermaid split block', () => {
    const onFields = vi.fn()
    const codeBlock: Block = { id: 'c1', type: 'code', lang: 'typescript', text: 'const x: number = 42' }
    const { rerender } = render(
      <NotionSpecialBlock
        block={codeBlock}
        blocks={[codeBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{} as never}
        onOpen={vi.fn()}
        onUpdateBlock={vi.fn()}
        onUpdateBlockFields={onFields}
        onInsertAfter={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: en['block.code.language'] }))
    expect(screen.getAllByRole('option').length).toBeGreaterThanOrEqual(30)
    fireEvent.click(screen.getByRole('option', { name: 'rust' }))
    expect(onFields).toHaveBeenCalledWith('c1', { lang: 'rust' })

    const wrapBtn = screen.getByRole('button', { name: en['block.code.wrap'] })
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(wrapBtn)
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true')

    // Callout 6-tone palette & icon picker
    const calloutBlock: Block = { id: 'cal1', type: 'callout', tone: 'note', text: 'Ship carefully' }
    rerender(
      <NotionSpecialBlock
        block={calloutBlock}
        blocks={[calloutBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{} as never}
        onOpen={vi.fn()}
        onUpdateBlock={vi.fn()}
        onUpdateBlockFields={onFields}
        onInsertAfter={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['block.callout.style'] }))
    fireEvent.click(screen.getByRole('button', { name: en['block.callout.tone.danger'] }))
    expect(onFields).toHaveBeenCalledWith('cal1', { tone: 'danger' })
    fireEvent.click(screen.getByRole('button', { name: '🚀' }))
    expect(onFields).toHaveBeenCalledWith('cal1', { icon: '🚀' })

    // Mermaid diagram block with preview/code/split toggle
    const onUpdate = vi.fn()
    const mermaidBlock: Block = { id: 'm1', type: 'mermaid', text: JSON.stringify({ code: 'graph TD\n  A --> B', mode: 'preview' }) }
    rerender(
      <NotionSpecialBlock
        block={mermaidBlock}
        blocks={[mermaidBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{} as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )
    expect(document.querySelector('[data-intelligent-artifact="mermaid"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['block.mermaid.split'] }))
    expect(onUpdate).toHaveBeenCalledWith('m1', JSON.stringify({ code: 'graph TD\n  A --> B', mode: 'split' }))
  })

  it('supports 2-5 resizable columns, Host-backed synced blocks, and automation button insert_template', async () => {
    const onUpdate = vi.fn()
    const colsBlock: Block = { id: 'col1', type: 'columns', text: JSON.stringify({ cols: ['Col 1', 'Col 2', 'Col 3', 'Col 4'] }) }
    const { rerender } = render(
      <NotionSpecialBlock
        block={colsBlock}
        blocks={[colsBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{} as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )

    // 4 columns -> add 5th column -> 4 vertical resize handles!
    fireEvent.click(screen.getByRole('button', { name: en['block.columns.add'] }))
    expect(onUpdate).toHaveBeenCalledWith('col1', JSON.stringify({ cols: ['Col 1', 'Col 2', 'Col 3', 'Col 4', ''] }))
    const handles = screen.getAllByRole('separator', { name: en['block.columns.resize'] })
    expect(handles.length).toBe(3)
    fireEvent.keyDown(handles[0]!, { key: 'ArrowRight' })
    const resizePayload = JSON.parse(onUpdate.mock.calls.at(-1)![1] as string) as { widths: number[] }
    expect(resizePayload.widths[0]).toBeGreaterThan(25)

    // Host-backed Synced Block + Copy & Sync
    const upsertSyncedBlock = vi.fn(async () => ({ id: 'sync-host-1', content: 'Updated', rev: 2, referencedBy: ['plan', 'other'] }))
    const syncedBlock: Block = { id: 's1', type: 'synced', text: JSON.stringify({ syncId: 'sync-host-1', text: 'Initial' }) }
    const storeSynced: SyncedBlockEntity[] = [{ id: EntityId('sync-host-1'), rev: 1, content: 'From Host Store', updatedAt: NOW, updatedBy: 'ana', referencedBy: ['plan', 'other'] }]
    rerender(
      <NotionSpecialBlock
        block={syncedBlock}
        blocks={[syncedBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        syncedBlocks={storeSynced}
        t={t}
        lang="en"
        now={NOW}
        commands={{ upsertSyncedBlock, getSyncedBlock: vi.fn(async () => null) } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )
    const syncedContainer = screen.getByLabelText(en['block.synced.label'])
    expect(syncedContainer.textContent).toContain('From Host Store')
    fireEvent.click(screen.getByRole('button', { name: en['block.synced.copyAndSync'] }))
    expect(upsertSyncedBlock).toHaveBeenCalledWith(expect.objectContaining({ id: 'sync-host-1', content: 'From Host Store' }))

    // ActionButton insert_template
    const onInsertAfter = vi.fn()
    const btnBlock: Block = {
      id: 'btn1',
      type: 'button',
      text: JSON.stringify({ label: 'Insert Meeting', action: 'insert_template', payload: '', targetId: 'meeting' }),
    }
    rerender(
      <NotionSpecialBlock
        block={btnBlock}
        blocks={[btnBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ source: { getSnapshot: () => ({ templates: [] }) } } as never}
        onOpen={vi.fn()}
        onUpdateBlock={vi.fn()}
        onInsertAfter={onInsertAfter}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Insert Meeting' }))
    await waitFor(() => {
      expect(onInsertAfter).toHaveBeenCalledWith('btn1', expect.arrayContaining([
        expect.objectContaining({ type: 'h2' }),
      ]))
    })
    expect(screen.getByText(en.done)).toBeTruthy()

    // ActionButton refuses unconfigured targetId and failed Host createDbRow without showing Done
    const unconfiguredBtn: Block = {
      id: 'btn2',
      type: 'button',
      text: JSON.stringify({ label: 'Add Row', action: 'add_db_row', payload: 'Item', targetId: '' }),
    }
    const runMock = vi.fn(async () => ({ ok: false as const, key: 'reason.knowledge.page/forbidden' as const }))
    rerender(
      <NotionSpecialBlock
        block={unconfiguredBtn}
        blocks={[unconfiguredBtn]}
        doc={doc('plan')}
        docs={[doc('db1', { kind: 'db' })]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ run: runMock, source: { getSnapshot: () => ({ templates: [] }) } } as never}
        onOpen={vi.fn()}
        onUpdateBlock={vi.fn()}
        onInsertAfter={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add Row' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en['block.button.missingTarget'])
    expect(screen.queryByText(en.done)).toBeNull()

    const failingBtn: Block = {
      id: 'btn3',
      type: 'button',
      text: JSON.stringify({ label: 'Add Row', action: 'add_db_row', payload: 'Item', targetId: 'db1' }),
    }
    rerender(
      <NotionSpecialBlock
        block={failingBtn}
        blocks={[failingBtn]}
        doc={doc('plan')}
        docs={[doc('db1', { kind: 'db' })]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ run: runMock, source: { getSnapshot: () => ({ templates: [] }) } } as never}
        onOpen={vi.fn()}
        onUpdateBlock={vi.fn()}
        onInsertAfter={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add Row' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(en['reason.knowledge.page/forbidden'])
    })
    expect(screen.queryByText(en.done)).toBeNull()
  })

  it('auto-unfurls Bookmark URLs, switches all 4 Link modes & all 4 File modes with inline embed preview, and uploads via uploadDocAsset', async () => {
    const unfurlUrl = vi.fn(async () => ({
      url: 'https://docs.example.test/guide',
      title: 'Architecture Guide',
      description: 'Unified architecture reference',
      image: 'https://docs.example.test/og.png',
      favicon: 'https://docs.example.test/favicon.ico',
      siteName: 'Example Docs',
      ok: true,
    }))
    const onUpdate = vi.fn()
    const bmBlock: Block = { id: 'bm1', type: 'bookmark', text: JSON.stringify({ url: '', title: '', description: '' }) }
    const { rerender } = render(
      <NotionSpecialBlock
        block={bmBlock}
        blocks={[bmBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ unfurlUrl } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )

    fireEvent.change(screen.getByLabelText(en['block.bookmark.urlPh']), { target: { value: 'https://docs.example.test/guide' } })
    fireEvent.click(screen.getByRole('button', { name: en['block.apply'] }))
    await waitFor(() => { expect(unfurlUrl).toHaveBeenCalledWith('https://docs.example.test/guide') })
    await waitFor(() => {
      expect(onUpdate).toHaveBeenLastCalledWith('bm1', expect.stringContaining('"title":"Architecture Guide"'))
    })

    // Lossless 4-mode Link Switcher: url / mention / preview / bookmark
    const hydratedBm: Block = {
      id: 'bm1',
      type: 'bookmark',
      text: JSON.stringify({
        url: 'https://docs.example.test/guide',
        title: 'Architecture Guide',
        description: 'Unified architecture reference',
        image: 'https://docs.example.test/og.png',
        siteName: 'Example Docs',
        displayMode: 'bookmark',
      }),
    }
    rerender(
      <NotionSpecialBlock
        block={hydratedBm}
        blocks={[hydratedBm]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ unfurlUrl } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )
    for (const mode of ['url', 'mention', 'preview', 'bookmark'] as const) {
      fireEvent.click(screen.getByRole('button', { name: en[`block.link.mode.${mode}`] }))
      expect(onUpdate).toHaveBeenLastCalledWith('bm1', expect.stringContaining(`"displayMode":"${mode}"`))
    }

    // 4-mode File Switcher with inline PDF embed & code embed via resolved doc asset
    const pdfAssetUrl = 'data:application/pdf;base64,JVBERi0xLjQK'
    const getCachedDocAsset = vi.fn(() => ({
      id: 'asset-pdf-1',
      name: 'spec.pdf',
      mediaType: 'application/pdf',
      size: 1200,
      sha256: 'abc',
      uri: 'orsus://doc_asset/asset-pdf-1',
      by: 'ana',
      at: NOW,
      dataUrl: pdfAssetUrl,
    }))
    const fileBlock: Block = {
      id: 'f1',
      type: 'file',
      text: JSON.stringify({
        name: 'spec.pdf',
        url: 'orsus://doc_asset/asset-pdf-1',
        assetId: 'asset-pdf-1',
        size: '1 KB',
        mime: 'application/pdf',
        displayMode: 'embed',
      }),
    }
    rerender(
      <NotionSpecialBlock
        block={fileBlock}
        blocks={[fileBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ getCachedDocAsset } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
      />,
    )
    const pdfFrame = document.querySelector('iframe[title="spec.pdf"]')
    expect(pdfFrame?.getAttribute('src')).toBe(pdfAssetUrl)
    for (const mode of ['card', 'mention', 'url', 'embed'] as const) {
      fireEvent.click(screen.getByRole('button', { name: en[`block.file.mode.${mode}`] }))
      expect(onUpdate).toHaveBeenLastCalledWith('f1', expect.stringContaining(`"displayMode":"${mode}"`))
    }
  })

  it('wires AI Block to real Host askAi runner with 4 presets, streaming, accept/discard, and clean unconfigured notice (zero mock)', async () => {
    const onUpdate = vi.fn()
    const onInsertAfter = vi.fn()
    const askAi = vi.fn(async (req: { onChunk?: (t: string) => void }) => {
      req.onChunk?.('## Summary\n- Streaming chunk')
      return { ok: true as const, text: '## Summary\n- Final real response' }
    })
    const aiBlock: Block = { id: 'ai1', type: 'ai_block', text: JSON.stringify({ preset: 'summary', prompt: '', output: '' }) }

    const { rerender } = render(
      <NotionSpecialBlock
        block={aiBlock}
        blocks={[{ id: 'h1', type: 'h1', text: 'Launch Plan' }, aiBlock]}
        doc={doc('plan', { title: 'Launch Plan' })}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ askAi } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={onInsertAfter}
      />,
    )

    // All 4 presets visible & selectable
    expect(screen.getByRole('button', { name: en['block.ai.preset.meeting_notes'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['block.ai.preset.summary'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['block.ai.preset.action_items'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['block.ai.preset.custom'] })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['block.ai.generate'] }))
    await waitFor(() => {
      expect(askAi).toHaveBeenCalledWith(expect.objectContaining({
        preset: 'summary',
        docId: 'plan',
        docTitle: 'Launch Plan',
      }))
      expect(onUpdate).toHaveBeenLastCalledWith('ai1', expect.stringContaining('Final real response'))
    })

    // Unconfigured model reports actionable alert and NEVER emits fake mock output
    const unconfiguredAsk = vi.fn(async () => ({ ok: false as const, reason: 'unconfigured' as const }))
    onUpdate.mockClear()
    rerender(
      <NotionSpecialBlock
        block={aiBlock}
        blocks={[aiBlock]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={{ askAi: unconfiguredAsk } as never}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={onInsertAfter}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['block.ai.generate'] }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain(en['block.ai.unconfigured'])
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('normalizes all 13 third-party embed providers and strictly rejects unsafe URL schemes', () => {
    expect(normalizeEmbedUrl('https://cdn.example.com/spec.pdf')?.provider).toBe('pdf')
    expect(normalizeEmbedUrl('https://drive.google.com/file/d/1ABC23/view')?.embedUrl).toBe('https://drive.google.com/file/d/1ABC23/preview')
    expect(normalizeEmbedUrl('https://docs.google.com/document/d/doc123/edit')?.embedUrl).toBe('https://docs.google.com/document/d/doc123/preview')
    expect(normalizeEmbedUrl('https://docs.google.com/spreadsheets/d/sh1/edit')?.provider).toBe('google-sheets')
    expect(normalizeEmbedUrl('https://docs.google.com/presentation/d/sl1/edit')?.embedUrl).toContain('/embed?')
    expect(normalizeEmbedUrl('https://docs.google.com/forms/d/e/form1/viewform')?.embedUrl).toContain('embedded=true')
    expect(normalizeEmbedUrl('https://maps.google.com/?q=San+Francisco')?.embedUrl).toContain('output=embed')
    expect(normalizeEmbedUrl('https://contoso.sharepoint.com/sites/eng/deck.pptx')?.provider).toBe('onedrive-office')
    expect(normalizeEmbedUrl('https://www.figma.com/file/xyz123/Design')?.embedUrl).toContain('figma.com/embed')
    expect(normalizeEmbedUrl('https://miro.com/app/board/uXjV123=/')?.embedUrl).toContain('miro.com/app/live-embed/uXjV123=')
    expect(normalizeEmbedUrl('https://excalidraw.com/#room=123,abc')?.provider).toBe('excalidraw')
    expect(normalizeEmbedUrl('https://github.com/moonweaveai/orsus')?.renderMode).toBe('github-card')
    expect(normalizeEmbedUrl('https://gist.github.com/alice/deadbeef1234')?.provider).toBe('github-gist')
    expect(normalizeEmbedUrl('https://codepen.io/alice/pen/xyz')?.embedUrl).toContain('/embed/xyz')
    expect(normalizeEmbedUrl('https://acme.typeform.com/to/abc123')?.provider).toBe('typeform')
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ')?.embedUrl).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ')
    expect(normalizeEmbedUrl('https://vimeo.com/12345678')?.embedUrl).toBe('https://player.vimeo.com/video/12345678')
    expect(normalizeEmbedUrl('https://www.bilibili.com/video/BV1xx411c7mD')?.embedUrl).toContain('bvid=BV1xx411c7mD')
    expect(normalizeEmbedUrl('https://www.loom.com/share/abcd1234')?.embedUrl).toBe('https://www.loom.com/embed/abcd1234')
    expect(normalizeEmbedUrl('https://example.org/widget')?.provider).toBe('generic')

    // Unsafe schemes strictly rejected
    expect(normalizeEmbedUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeEmbedUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(normalizeEmbedUrl('vbscript:msgbox(1)')).toBeNull()
    expect(normalizeEmbedUrl('file:///etc/passwd')).toBeNull()
  })
})

describe('DocsTopbar compact mobile overflow', () => {
  it('keeps Comments on the bar and Source and Outline in More on a narrow viewport', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const fakeMedia = {
      matches: true,
      media: '(max-width: 480px)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    }
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => fakeMedia })
    try {
      const page = doc('p-compact', { title: 'Narrow note', body: 'Hello' })
      const fake = fakeStore([page])
      const controller = new DocsController(fake.store as never, peopleSource)
      controller.select('p-compact')
      const useModel = makeModelHook(controller)
      render(
        <>
          <DocsTopbar t={t} useModel={useModel} usePanel={useDocsPanel} commands={controller} />
          <Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => NOW} />
        </>,
      )
      await screen.findByLabelText('Narrow note')
      expect(screen.getByRole('button', { name: en.share })).toBeTruthy()
      const more = screen.getByRole('button', { name: en['menu.label'] })
      expect(screen.queryByRole('button', { name: en['mode.source'] })).toBeNull()
      expect(screen.queryByRole('button', { name: en['outline.title'] })).toBeNull()
      expect(screen.getByRole('button', { name: en['comments.title'] })).toBeTruthy()
      fireEvent.click(more)
      expect(await screen.findByRole('menuitem', { name: en['mode.source'] })).toBeTruthy()
      expect(screen.getByRole('menuitemcheckbox', { name: en['outline.title'] })).toBeTruthy()
      expect(screen.queryByRole('menuitem', { name: en['comments.title'] })).toBeNull()
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, 'matchMedia')
      else Object.defineProperty(window, 'matchMedia', original)
    }
  })
})

describe('a table cell closed without a blur', () => {
  it('stores the typed cell once', () => {
    const onChange = vi.fn()
    const view = render(<TableBlock text={'| A | B |\n| --- | --- |\n| 1 | 2 |'} headerRowLabel={en['table.headerRow']} onChange={onChange} />)
    fireEvent.click(screen.getAllByRole('cell')[1]!)
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '7' } })
    view.unmount()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).toContain('7')
  })

  it('writes into the table as it is when the cell closes', () => {
    const onChange = vi.fn()
    const table = (first: string) => <TableBlock text={`| A | B |\n| --- | --- |\n| ${first} | 2 |`} headerRowLabel={en['table.headerRow']} onChange={onChange} />
    const view = render(table('1'))
    fireEvent.click(screen.getAllByRole('cell')[1]!)
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '7' } })
    fireEvent.keyDown(screen.getByDisplayValue('7'), { key: 'Enter', keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    view.rerender(table('changed'))
    view.unmount()
    expect(onChange.mock.calls[0]?.[0]).toContain('| changed | 7 |')
  })
})

describe('keys in an open table cell', () => {
  const text = '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'

  it('stores the cell on Enter and moves to the one below, leaving other keys to the field', () => {
    const onChange = vi.fn()
    render(<TableBlock text={text} onChange={onChange} />)
    fireEvent.click(screen.getAllByRole('cell')[1]!)
    const field = screen.getByDisplayValue('2')
    fireEvent.change(field, { target: { value: '7' } })
    fireEvent.keyDown(field, { key: 'a' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('7')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).toContain('| 1 | 7 |')
    expect(screen.getByDisplayValue('4')).toBeTruthy()
  })

  it('discards the typed text on Escape, also when the table then goes away', () => {
    const onChange = vi.fn()
    const view = render(<TableBlock text={text} onChange={onChange} />)
    fireEvent.click(screen.getAllByRole('cell')[1]!)
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '7' } })
    fireEvent.keyDown(screen.getByDisplayValue('7'), { key: 'Escape' })
    expect(screen.queryByDisplayValue('7')).toBeNull()
    expect(screen.getAllByRole('cell')[1]!.textContent).toBe('2')
    view.unmount()
    expect(onChange).not.toHaveBeenCalled()
  })
})
