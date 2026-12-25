// @vitest-environment jsdom
/** Polymorphic Tier 1/2/3 entity adapter coverage for Docs (`doc`, `db`, `db-row`) and Rich zero prop-drilling. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { EntityRegistryService } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { EntitySurfaceContext, type EntitySurfaceHost } from '@moonweaveai/orsus-client-ui-primitives'
import { DocPeekBody } from '../src/client/entity-adapters.tsx'
import { apply, inject, PANEL_ID } from '../src/client/index.ts'
import { en as docsEn, type DocsKey } from '../src/client/locales.ts'
import { RichParagraph } from '../src/client/Rich.tsx'
import { DOCS_PANEL } from '../src/client/Topbar.tsx'
import type { DocEntity } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function makeDbDoc(): DocEntity {
  const statusOf = (i: number): 'done' | 'progress' | 'blocked' | 'todo' =>
    i === 0 ? 'done' : i === 1 ? 'progress' : i === 2 ? 'blocked' : 'todo'
  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: `r${i + 1}`,
    title: `Milestone ${i + 1}`,
    status: statusOf(i),
    owner: 'ana',
    date: `2026-12-0${i + 1}`,
    area: ['Core'],
    risk: 'low' as const,
    note: `Notes for milestone ${i + 1}`,
    ...(i === 0 ? { rowPageId: 'page-m1' } : {}),
  }))
  return doc('roadmap-db', {
    title: 'Roadmap DB',
    kind: 'db',
    db: {
      views: [{ id: 'v1', name: 'Table', kind: 'table' }],
      schema: [
        { id: 'title', name: 'Name', type: 'text', show: true },
        { id: 'status', name: 'Status', type: 'status', show: true },
        { id: 'owner', name: 'Owner', type: 'person', show: true },
        { id: 'date', name: 'Target', type: 'date', show: true },
      ],
      rows,
    },
  })
}

function createTestRegistry(): EntityRegistryService {
  return new EntityRegistryService()
}

async function mountWithEntities(seed: readonly DocEntity[], withSidePeek = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const fake = fakeStore(seed)
  const selectPanel = vi.fn()
  const sidePeekOpen = vi.fn(() => true)
  const sidePeekRegister = vi.fn(() => () => undefined)
  const registry = createTestRegistry()

  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ signal: new AbortController().signal, revision: 0 }), subscribe: () => () => undefined })
  runtime.ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ members: [{ principalId: 'ana', name: 'Ana', human: true, self: true }] }), subscribe: () => () => undefined } as never)
  runtime.ctx.provide('workspaceStore', fake.store as never)
  runtime.ctx.provide('layout', { panelInfo: { getSnapshot: () => ({ activePanelId: DOCS_PANEL }), subscribe: () => () => undefined }, selectPanel } as never)
  runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
  runtime.ctx.provide('entityRegistry', registry)
  if (withSidePeek) {
    runtime.ctx.provide('sidePeek', { register: sidePeekRegister, open: sidePeekOpen } as never)
  }
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    main: { kind: 'keyed', scope: 'root' },
    'shell.topbar': { kind: 'list', scope: 'root' },
    'sidebar.navigation': { kind: 'list', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, registry, selectPanel, sidePeekOpen, sidePeekRegister }
}

describe('Docs entity adapters', () => {
  it('registers doc, db, and db-row adapters with Tier 1/2/3 rendering and search', async () => {
    const dbDoc = makeDbDoc()
    const { registry, selectPanel, sidePeekOpen, handle } = await mountWithEntities([
      doc('brief', { title: 'Launch Brief', status: 'progress', body: '# Goals\n\nShip the polymorphic surface.' }),
      doc('old-doc', { title: 'Old Draft', trashed: true }),
      doc('page-m1', { title: 'Milestone 1 Detail' }),
      dbDoc,
    ])

    // Tier 1 doc snapshot + excerpt + deleted state
    const docSnap = registry.readSnapshot({ kind: 'doc', id: 'brief' })
    expect(docSnap).toMatchObject({
      status: 'ready',
      title: 'Launch Brief',
      badge: 'In progress',
      statusTone: 'info',
      icon: 'doc',
    })
    expect(docSnap.excerpt).toContain('Ship the polymorphic surface.')
    expect(registry.readSnapshot({ kind: 'doc', id: 'old-doc' }).status).toBe('deleted')

    // Tier 3 doc embed renders excerpt and routes peek -> sidePeek, main -> Docs panel
    const docAdapter = registry.getAdapter('doc')!
    const openSpy = vi.fn()
    render(docAdapter.renderEmbed!({ ref: { kind: 'doc', id: 'brief' }, snapshot: docSnap, open: openSpy }))
    expect(screen.getByText(/Ship the polymorphic surface\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(openSpy).toHaveBeenCalledWith('peek')

    docAdapter.open!({ kind: 'doc', id: 'brief' }, 'peek')
    expect(sidePeekOpen).toHaveBeenCalledWith({ kind: 'doc', id: 'brief' })
    docAdapter.open!({ kind: 'doc', id: 'brief' }, 'main')
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)

    cleanup()

    // Tier 1/2/3 db adapter: row-count badge, column pills hover, and 5-row mini-table embed
    const dbSnap = registry.readSnapshot({ kind: 'db', id: 'roadmap-db' })
    expect(dbSnap).toMatchObject({ status: 'ready', title: 'Roadmap DB', badge: '7 rows', icon: 'db' })

    const dbAdapter = registry.getAdapter('db')!
    render(dbAdapter.renderHover!({ ref: { kind: 'db', id: 'roadmap-db' }, snapshot: dbSnap, open: vi.fn() }))
    expect(screen.getByText('Status')).toBeTruthy()
    expect(screen.getByText('Owner')).toBeTruthy()
    expect(screen.getByText('Target')).toBeTruthy()

    cleanup()

    const openDbSpy = vi.fn()
    render(dbAdapter.renderEmbed!({ ref: { kind: 'db', id: 'roadmap-db' }, snapshot: dbSnap, open: openDbSpy }))
    expect(screen.getByRole('table', { name: 'Roadmap DB' })).toBeTruthy()
    expect(screen.getByText('Milestone 1')).toBeTruthy()
    expect(screen.getByText('Milestone 5')).toBeTruthy()
    expect(screen.queryByText('Milestone 6')).toBeNull()
    expect(screen.getByText('+ 2 more rows')).toBeTruthy()

    // Clicking a row with rowPageId opens that row page; clicking "+ 2 more rows" opens db
    fireEvent.click(screen.getByText('Milestone 1'))
    expect(sidePeekOpen).toHaveBeenCalledWith({ kind: 'doc', id: 'page-m1' })
    fireEvent.click(screen.getByText('+ 2 more rows'))
    expect(openDbSpy).toHaveBeenCalledWith('peek')

    // Tier 1 db-row adapter shows row title and status badge
    const rowSnap = registry.readSnapshot({ kind: 'db-row', id: 'r2' })
    expect(rowSnap).toMatchObject({
      status: 'ready',
      title: 'Milestone 2',
      badge: 'In progress',
      statusTone: 'info',
      icon: 'db',
    })

    // Unified search returns docs, dbs, and db rows
    const hits = await registry.search('milestone', 20)
    expect(hits.some(item => item.kind === 'doc' && item.id === 'page-m1')).toBe(true)
    expect(hits.some(item => item.kind === 'db-row' && item.id === 'r1')).toBe(true)
    const dbHits = await registry.search('roadmap', 20)
    expect(dbHits.some(item => item.kind === 'db' && item.id === 'roadmap-db')).toBe(true)

    await handle.dispose()
    expect(registry.getAdapter('doc')).toBeUndefined()
    expect(registry.getAdapter('db')).toBeUndefined()
    expect(registry.getAdapter('db-row')).toBeUndefined()
  })

  it('opens an embed in the main view with a modifier key and offers no button for a deleted page', async () => {
    const { registry, handle } = await mountWithEntities([doc('brief'), doc('old-doc', { trashed: true })])
    const adapter = registry.getAdapter('doc')!
    const open = vi.fn()
    const embed = (id: string) => adapter.renderEmbed!({ ref: { kind: 'doc', id }, snapshot: registry.readSnapshot({ kind: 'doc', id }), open })
    const view = render(embed('brief'))
    fireEvent.click(screen.getByRole('button', { name: docsEn['embed.openDoc'] }), { metaKey: true })
    expect(open).toHaveBeenLastCalledWith('main')
    fireEvent.click(screen.getByRole('button', { name: docsEn['embed.openDoc'] }), { ctrlKey: true })
    expect(open).toHaveBeenCalledTimes(2)
    view.unmount()
    render(embed('old-doc'))
    expect(screen.queryByRole('button', { name: docsEn['embed.openDoc'] })).toBeNull()
    await handle.dispose()
  })

  it.each([
    [{ ok: true, value: { format: 'docx', text: 'Design Spec', truncated: false } }, true],
    [{ ok: false, status: 'refused' }, false],
    [{ ok: true, value: { unreadable: true } }, false],
  ])('asks the Host for the text of a stored office file in a side peek (%j)', async (outcome, shown) => {
    const page = doc('peek', { body: ':::file {"url":"orsus://doc_asset/a1","name":"spec.docx"}' })
    const act = vi.fn(async () => outcome)
    const store = { ...fakeStore([page]).store, act, read: vi.fn(async () => ({ ok: true, value: page })) }
    const t = (key: DocsKey): string => docsEn[key]
    const nobody: never[] = []
    const { container } = render(
      <DocPeekBody
        id={'peek' as never}
        store={store as never}
        peopleSource={{ getSnapshot: () => nobody, subscribe: () => () => undefined }}
        t={t}
        openFullPage={vi.fn()}
      />,
    )
    await waitFor(() => { expect(act).toHaveBeenCalledWith('previewDocAsset', { id: 'a1' }) })
    await act.mock.results[0]!.value
    if (shown) await waitFor(() => { expect(container.textContent).toContain('Design Spec') })
    else expect(container.textContent).not.toContain('Design Spec')
  })

  it('routes RichParagraph file and task chips through EntitySurfaceContext without prop-drilling', () => {
    const open = vi.fn()
    const host: EntitySurfaceHost = {
      renderChip: () => null,
      renderEmbed: () => null,
      open,
    }
    render(
      <EntitySurfaceContext.Provider value={host}>
        <RichParagraph
          text="See [spec.md](dsh-file:f1) and [CAN-42](task:CAN-42)"
          people={[]}
          onOpen={vi.fn()}
        />
      </EntitySurfaceContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'spec.md' }))
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'file', id: 'f1', label: 'spec.md' }), 'peek')
    fireEvent.click(screen.getByRole('button', { name: 'CAN-42' }))
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'task', id: 'CAN-42', label: 'CAN-42' }), 'peek')
  })

  it('preserves orsus:// refs in doc/db-row excerpts and renders them non-interactively in hover cards', async () => {
    const host: EntitySurfaceHost = {
      renderChip: props => (
        <span data-test-chip={`${props.kind}:${props.id}`} data-interactive={String(props.interactive !== false)}>
          {props.label ?? props.id}
        </span>
      ),
      renderEmbed: () => null,
      open: vi.fn(),
    }
    const dbDoc = makeDbDoc()
    const rowWithRef: DocEntity = {
      ...dbDoc,
      db: {
        ...dbDoc.db!,
        rows: dbDoc.db!.rows.map((r, i) => i === 0 ? { ...r, note: 'Depends on [Spec](orsus://doc/brief)' } : r),
      },
    }
    const { registry, handle } = await mountWithEntities([
      doc('brief', { title: 'Launch Brief', body: 'Tracked by [CAN-42](orsus://task/CAN-42) and [Ana](orsus://person/ana).' }),
      rowWithRef,
    ])

    const docSnap = registry.readSnapshot({ kind: 'doc', id: 'brief' })
    expect(docSnap.excerpt).toContain('orsus://task/CAN-42')

    const docAdapter = registry.getAdapter('doc')!
    const { unmount } = render(
      <EntitySurfaceContext.Provider value={host}>
        {docAdapter.renderHover!({ ref: { kind: 'doc', id: 'brief' }, snapshot: docSnap, open: vi.fn() })}
      </EntitySurfaceContext.Provider>,
    )
    const taskChip = document.querySelector('[data-test-chip="task:CAN-42"]')
    expect(taskChip).toBeTruthy()
    expect(taskChip?.getAttribute('data-interactive')).toBe('false')
    unmount()

    const rowSnap = registry.readSnapshot({ kind: 'db-row', id: 'r1' })
    const rowAdapter = registry.getAdapter('db-row')!
    render(
      <EntitySurfaceContext.Provider value={host}>
        {rowAdapter.renderHover!({ ref: { kind: 'db-row', id: 'r1' }, snapshot: rowSnap, open: vi.fn() })}
      </EntitySurfaceContext.Provider>,
    )
    const docChip = document.querySelector('[data-test-chip="doc:brief"]')
    expect(docChip).toBeTruthy()
    expect(docChip?.getAttribute('data-interactive')).toBe('false')

    await handle.dispose()
  })

  it('hydrates full body in DocPeekBody via store.read, renders rich Markdown, and resolves owner sentinel to real owner name', async () => {
    const longMarkdown = [
      '# Architecture Overview',
      '',
      '- First milestone with **bold detail**',
      '- Second milestone tracking [CAN-77](orsus://task/CAN-77)',
      '',
      '```ts',
      'export const answer = 42',
      '```',
      '',
      'A'.repeat(240),
    ].join('\n')

    const { body: _omitted, ...listDoc } = doc('hydrate-1', {
      title: 'Seeded Architecture',
      by: 'owner',
    })
    const fake = fakeStore([listDoc])
    const readSpy = vi.fn(async (_kind: string, id: string) => ({
      ok: true as const,
      value: { ...listDoc, id, body: longMarkdown },
    }))
    const storeWithRead = {
      ...fake.store,
      read: readSpy,
    }
    const people = [{ id: 'p-chika', name: 'Chika Komari', kind: 'human' as const, self: true }]
    const peopleSource = {
      getSnapshot: () => people,
      subscribe: () => () => undefined,
    }
    const openFullPage = vi.fn()
    const t = (key: DocsKey, params?: Readonly<Record<string, string | number>>): string =>
      docsEn[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))
    const host: EntitySurfaceHost = {
      renderChip: props => <button type="button" data-chip={`${props.kind}:${props.id}`}>{props.label ?? props.id}</button>,
      renderEmbed: () => null,
      open: vi.fn(),
    }

    const { container } = render(
      <EntitySurfaceContext.Provider value={host}>
        <DocPeekBody
          id={'hydrate-1' as never}
          store={storeWithRead as never}
          peopleSource={peopleSource}
          t={t}
          openFullPage={openFullPage}
        />
      </EntitySurfaceContext.Provider>,
    )

    await waitFor(() => { expect(readSpy).toHaveBeenCalledWith('doc', 'hydrate-1') })
    await waitFor(() => { expect(container.textContent).toContain('Architecture Overview') })
    // Full body rendered without 180-char truncation and without raw "owner" sentinel
    expect(container.textContent).toContain('export const answer = 42')
    expect(container.textContent).toContain('A'.repeat(240))
    expect(container.textContent).toContain('Chika Komari')
    expect(container.textContent).not.toContain('owner')
    expect(container.querySelector('[data-chip="task:CAN-77"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: docsEn['peek.openInSpace'] }))
    expect(openFullPage).toHaveBeenCalledWith('hydrate-1')
  })

  it('uses list-projected doc.excerpt on hover cards and inline embeds when body is omitted from list queries', async () => {
    const { body: _omitted, ...listDoc } = doc('list-excerpt', {
      title: 'Agent Harness Digest',
      excerpt: 'Overview of runtime persistence, multi-agent handoff, and MCP boundaries.',
    })
    const { registry, handle } = await mountWithEntities([listDoc])
    const snap = registry.readSnapshot({ kind: 'doc', id: 'list-excerpt' })
    expect(snap.excerpt).toContain('Overview of runtime persistence')

    const adapter = registry.getAdapter('doc')!
    const { container } = render(adapter.renderEmbed!({
      ref: { kind: 'doc', id: 'list-excerpt' },
      snapshot: snap,
      open: vi.fn(),
    }))
    expect(container.textContent).toContain('Overview of runtime persistence')
    expect(container.textContent).not.toContain(docsEn['embed.emptyDoc'])
    cleanup()

    const hoverRender = render(adapter.renderHover!({
      ref: { kind: 'doc', id: 'list-excerpt' },
      snapshot: snap,
      open: vi.fn(),
    }))
    expect(hoverRender.container.textContent).toContain('Overview of runtime persistence')
    expect(hoverRender.container.textContent).not.toContain(docsEn['embed.emptyDoc'])
    cleanup()
    await handle.dispose()
  })

  it('says that a previewed page is missing', () => {
    const nobody: never[] = []
    render(
      <DocPeekBody
        id={'gone' as never}
        store={fakeStore([]).store as never}
        peopleSource={{ getSnapshot: () => nobody, subscribe: () => () => undefined }}
        t={(key: DocsKey) => docsEn[key]}
        openFullPage={vi.fn()}
      />,
    )
    expect(screen.getByRole('heading', { name: docsEn['error.notFound.title'] })).toBeTruthy()
  })
})
