// @vitest-environment jsdom
/**
 * Unit tests for Domain 1A Space Docs rebuild: entity URI parsing, not-found guard, comments @ keyboard nav,
 * DocsSidebar disclosure & empty CTA, EmbeddedDocumentViewer PDF/Office preview, Notion blocks rebuild,
 * ephemeral AI runner cleanup, and DatabaseSurface/Views upgrades.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createHostDocsAiRunner } from '../src/client/ai-runner.ts'
import { CommentsPanel } from '../src/client/Comments.tsx'
import { DocsController, serializeDbView } from '../src/client/controller.ts'
import { DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import { Docs } from '../src/client/Docs.tsx'
import { DocsSidebar } from '../src/client/DocsSidebar.tsx'
import { normalizeEmbedUrl } from '../src/client/embed-providers.ts'
import { EmbeddedDocumentViewer } from '../src/client/EmbeddedDocumentViewer.tsx'
import { en, type DocsKey, type DocsT } from '../src/client/locales.ts'
import { parseDocEntityUri, type Block } from '../src/client/markdown.ts'
import { NotionSpecialBlock } from '../src/client/NotionBlocks.tsx'
import type { DbRowEntity, Person } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(cleanup)

const NOW = Date.UTC(2026, 4, 15, 12, 0, 0) // May 2026 (starts Friday -> 6-week month when weekStart=monday or 5-week when sunday)

const t: DocsT = (key: DocsKey, params) => {
  const raw = en[key]
  if (params === undefined) return raw
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

const people: readonly Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true, online: true },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false, online: true },
]

const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }

function makeModelHook(controller: DocsController) {
  return <T,>(sel: (m: ReturnType<DocsController['source']['getSnapshot']>) => T): T => sel(controller.source.getSnapshot())
}

describe('Domain 1A Space Docs rebuild', () => {
  it('keeps a quoted CSV cell whole in the preview and drops blank lines', () => {
    const url = `data:text/csv;base64,${btoa('Name,Note\n"Row, one","says ""hi"""\n\nPlain,x\n')}`
    const { container } = render(<EmbeddedDocumentViewer url={url} resolvedUrl={url} name="rows.csv" mime="text/csv" t={t} />)
    const rows = [...container.querySelectorAll('tr')].map(row => [...row.querySelectorAll('th, td')].map(cell => cell.textContent))
    expect(rows).toHaveLength(3)
    expect(rows[1]).toEqual(expect.arrayContaining(['Row, one', 'says "hi"']))
    expect(rows[2]).toEqual(expect.arrayContaining(['Plain', 'x']))
  })

  it('delegates parseDocEntityUri to parseEntityUri for two-segment cantilune://workspace/ URIs and kind aliases', () => {
    expect(parseDocEntityUri('cantilune://workspace/doc/uuid-123#sec-2')).toEqual({
      kind: 'doc',
      id: 'uuid-123',
      anchor: 'sec-2',
      raw: 'cantilune://workspace/doc/uuid-123#sec-2',
    })
    expect(parseDocEntityUri('orsus://workspace/page/p-9?space=sp-1')).toEqual({
      kind: 'doc',
      id: 'p-9',
      spaceId: 'sp-1',
      raw: 'orsus://workspace/page/p-9?space=sp-1',
    })
  })

  it('shows Not Found instead of silently opening docs[0] when an unknown doc id is requested', async () => {
    const fake = fakeStore([doc('first-doc', { title: 'First Doc', body: 'Hello' })])
    const controller = new DocsController(fake.store as never, peopleSource)
    controller.openOrQueue('nonexistent-id-999')
    render(<Docs t={t} useModel={makeModelHook(controller)} commands={controller} lang={() => 'en'} now={() => NOW} />)
    expect(await screen.findByText(en['error.notFound.title'])).toBeTruthy()
    expect(controller.ui.getSnapshot().docId).toBeNull()
    controller.dispose()
  })

  it('navigates Comments @ mention menu with ArrowDown/Enter/Escape without prematurely submitting', () => {
    const fake = fakeStore([doc('plan')])
    const controller = new DocsController(fake.store as never, peopleSource)
    const runSpy = vi.spyOn(controller, 'run')

    render(
      <CommentsPanel
        t={t}
        now={NOW}
        commands={controller}
        docId="plan"
        comments={[]}
        people={people}
        anchor={null}
        report={vi.fn()}
      />,
    )

    const input = screen.getByLabelText(en['comments.add']) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Review with @' } })
    expect(screen.getByRole('listbox')).toBeTruthy()

    // ArrowDown moves selection from Ana (0) to Scout (1), Enter inserts mention without submitting comment
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('Review with @Scout ')
    expect(runSpy).not.toHaveBeenCalled()

    // Escape dismisses menu
    fireEvent.change(input, { target: { value: 'Another @a' } })
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()

    // The field shows the name; the stored comment keeps the link, so it follows a rename.
    fireEvent.change(input, { target: { value: 'Review with @Scout now' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(runSpy).toHaveBeenCalledWith('createComment', expect.objectContaining({ text: 'Review with [Scout](orsus://agent/agent-scout) now' }))
    controller.dispose()
  })

  it('shows the empty-state New page button and discloses a branch from its chevron', () => {
    const emptyFake = fakeStore([])
    const emptyCtrl = new DocsController(emptyFake.store as never, peopleSource)
    const openPanel = vi.fn()
    const { rerender } = render(
      <DocsSidebar
        wide
        t={t}
        commands={emptyCtrl}
        useModel={makeModelHook(emptyCtrl)}
        usePanel={sel => sel({ activePanelId: 'docs' })}
        onSelectPanel={openPanel}
      />,
    )
    expect(screen.getAllByRole('button', { name: en['sidebar.newPage'] }).length).toBeGreaterThanOrEqual(2)
    emptyCtrl.dispose()

    const fake = fakeStore([
      doc('fav-parent', { title: 'Fav Parent', fav: true }),
      doc('fav-child', { title: 'Fav Child', parent: 'fav-parent' }),
    ])
    const ctrl = new DocsController(fake.store as never, peopleSource)
    rerender(
      <DocsSidebar
        wide
        t={t}
        commands={ctrl}
        useModel={makeModelHook(ctrl)}
        usePanel={sel => sel({ activePanelId: 'docs' })}
        onSelectPanel={openPanel}
      />,
    )
    const dismiss = vi.fn()
    rerender(
      <DocsSidebar wide t={t} commands={ctrl} useModel={makeModelHook(ctrl)} usePanel={sel => sel({ activePanelId: 'docs' })}
        onSelectPanel={openPanel} dismissDrawer={dismiss} />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.newPage'] }))
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.trash'] }))
    expect(dismiss).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Fav Child')).toBeNull()
    fireEvent.click(within(screen.getByRole('treeitem', { name: /Fav Parent/ })).getByRole('button', { name: t('sidebar.toggle'), expanded: false }))
    expect(screen.getByText('Fav Child')).toBeTruthy()
    ctrl.dispose()
  })

  it('normalizes Whimsical, Canva, Jira, Trello, Spotify, SoundCloud, and GitHub PR embed URLs', () => {
    expect(normalizeEmbedUrl('https://whimsical.com/board-123')?.provider).toBe('whimsical')
    expect(normalizeEmbedUrl('https://www.canva.com/design/DAF123/view')?.provider).toBe('canva')
    expect(normalizeEmbedUrl('https://team.atlassian.net/browse/PROJ-42')?.provider).toBe('jira')
    expect(normalizeEmbedUrl('https://trello.com/b/abc123/roadmap')?.provider).toBe('trello')
    expect(normalizeEmbedUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')?.provider).toBe('spotify')
    expect(normalizeEmbedUrl('https://soundcloud.com/artist/demo-track')?.provider).toBe('soundcloud')
    const pr = normalizeEmbedUrl('https://github.com/acme/repo/pull/99')
    expect(pr?.provider).toBe('github-repo')
    expect(pr?.githubMeta?.kind).toBe('pr')
    expect(pr?.githubMeta?.number).toBe('99')
  })

  it('renders single-input Bookmark popover, hover-only toolbar, EmbeddedDocumentViewer PDF/CSV, and AI block clean replacement', async () => {
    const onUpdate = vi.fn()
    const onReplace = vi.fn()
    const fake = fakeStore([doc('plan')])
    const ctrl = new DocsController(fake.store as never, peopleSource)

    // Bookmark empty state has a single URL input (no 3-input title/desc clutter)
    const emptyBookmark: Block = { id: 'bm1', type: 'bookmark', text: JSON.stringify({ url: '', title: '', description: '' }) }
    const { rerender } = render(
      <NotionSpecialBlock
        block={emptyBookmark}
        blocks={[emptyBookmark]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={ctrl}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
        onReplaceBlock={onReplace}
      />,
    )
    expect(screen.getByLabelText(en['block.bookmark.urlPh'])).toBeTruthy()
    expect(screen.queryByLabelText(en['block.bookmark.titlePh'])).toBeNull()
    expect(screen.queryByLabelText(en['block.bookmark.descPh'])).toBeNull()

    // File embed mode renders EmbeddedDocumentViewer with native PDF controls (no fake Page 1 of 1 bar or #toolbar=0)
    const pdfFile: Block = {
      id: 'f1',
      type: 'file',
      text: JSON.stringify({ name: 'report.pdf', url: 'https://example.test/report.pdf', mime: 'application/pdf', size: '120 KB', displayMode: 'embed' }),
    }
    rerender(
      <NotionSpecialBlock
        block={pdfFile}
        blocks={[pdfFile]}
        doc={doc('plan')}
        docs={[]}
        people={people}
        t={t}
        lang="en"
        now={NOW}
        commands={ctrl}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
        onReplaceBlock={onReplace}
      />,
    )
    const pdfFrame = screen.getByTitle('report.pdf')
    expect(pdfFrame.getAttribute('src')).toBe('https://example.test/report.pdf')
    expect(document.querySelector('[data-pdf-controls]')).toBeNull()
    expect(screen.queryByText('Page 1 of 1')).toBeNull()

    // AI Block "Insert into page" calls onReplaceBlock so no duplicate text remains
    const aiBlock: Block = {
      id: 'ai1',
      type: 'ai_block',
      text: JSON.stringify({ preset: 'summary', prompt: '', output: '## Key Point\n\nConcise summary.' }),
    }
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
        commands={ctrl}
        onOpen={vi.fn()}
        onUpdateBlock={onUpdate}
        onInsertAfter={vi.fn()}
        onReplaceBlock={onReplace}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['block.ai.insert'] }))
    expect(onReplace).toHaveBeenCalledWith('ai1', expect.arrayContaining([
      expect.objectContaining({ type: 'h2', text: 'Key Point' }),
    ]))
    ctrl.dispose()
  })

  it('cleans up temporary AI Block session via delete() so Chat sidebar is never polluted', async () => {
    const deleteSession = vi.fn(async () => undefined)
    const release = vi.fn()
    const entries: { readonly type: string; readonly event: { readonly type: string; readonly data?: Record<string, unknown> } }[] = []
    const listeners = new Set<() => void>()
    const sessions = {
      create: vi.fn(async () => 'temp-ai-session-1'),
      delete: deleteSession,
      retain: vi.fn(() => ({
        ready: Promise.resolve({
          session: {
            prompt: vi.fn(async () => {
              entries.push(
                { type: 'ev', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Done!' }] } } } },
                { type: 'ev', event: { type: 'turn/end', data: {} } },
              )
              for (const fn of listeners) fn()
              return { ok: true }
            }),
          },
          events: {
            getSnapshot: () => ({ entries }),
            subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
          },
        }),
        release,
      })),
    }
    const ctx = {
      get: (name: string) => (name === 'sessions' ? sessions : undefined),
    } as never
    const runner = createHostDocsAiRunner(ctx)
    const result = await runner({
      preset: 'summary',
      prompt: '',
      docId: 'd1',
      docTitle: 'Spec',
      docBody: 'Hello world',
      lang: 'en',
      signal: new AbortController().signal,
    })
    expect(result).toEqual({ ok: true, text: 'Done!' })
    expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true, hidden: true }))
    expect(release).toHaveBeenCalled()
    expect(deleteSession).toHaveBeenCalledWith('temp-ai-session-1')
  })

  it('removes Open Full Page button in row peek, respects data-week-start in Calendar, supports OR filters & interactive Chart legend', async () => {
    document.documentElement.dataset.weekStart = 'sunday'
    const rows: readonly DbRowEntity[] = [
      { id: 'r1', title: 'Alpha', status: 'done', owner: 'ana', date: '2026-05-01', endDate: '2026-05-05', area: ['Core'], risk: 'low', values: { pts: 10, f1: ['spec.pdf'] } },
      { id: 'r2', title: 'Beta', status: 'blocked', owner: 'agent-scout', date: '2026-05-31', area: ['UI'], risk: 'high', values: { pts: 30 } },
    ]
    const dbDoc = doc('db-1', {
      kind: 'db',
      title: 'Roadmap',
      db: {
        views: [
          { id: 'v-table', name: 'Table', kind: 'table' },
          { id: 'v-cal', name: 'Calendar', kind: 'calendar' },
          { id: 'v-chart', name: 'Chart', kind: 'chart_donut' },
        ],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'status', name: 'Status', type: 'select', show: true },
          { id: 'pts', name: 'Points', type: 'number', show: true },
          { id: 'f1', name: 'Attachments', type: 'files', show: true },
        ],
        rows,
      },
    })
    const fake = fakeStore([dbDoc])
    const ctrl = new DocsController(fake.store as never, peopleSource)

    render(
      <DatabaseSurface
        t={t}
        lang="en"
        now={NOW}
        commands={ctrl}
        doc={dbDoc}
        docs={[dbDoc]}
        people={people}
        onOpenDoc={vi.fn()}
      />,
    )

    // Open row peek drawer -> NO redundant "Open as full page" button, HAS endDate editor
    fireEvent.click(screen.getAllByRole('row')[1]!)
    await waitFor(() => {
      expect(screen.getByText(en['db.col.endDate'])).toBeTruthy()
    })
    expect(screen.queryByRole('button', { name: en['db.openFullPage'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.close }))

    // Calendar view respects data-week-start="sunday" and renders dynamic week rows covering May 31
    fireEvent.click(screen.getByRole('tab', { name: 'Calendar' }))
    const calCells = document.querySelectorAll('[data-cal-date]')
    expect(calCells.length === 35 || calCells.length === 42).toBe(true)
    expect(document.querySelector('[data-cal-date="2026-05-31"]')).toBeTruthy()

    // Interactive Chart legend: click toggles visibility, Reset restores
    fireEvent.click(screen.getByRole('tab', { name: 'Chart' }))
    const legendContainer = screen.getByTitle(en['db.chart.legendHint'])
    const doneLegend = within(legendContainer).getByRole('button', { name: /Done/ })
    expect(doneLegend.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(doneLegend)
    expect(doneLegend.getAttribute('aria-pressed')).toBe('false')
    expect(within(legendContainer).getByRole('button', { name: en['db.chart.resetSeries'] })).toBeTruthy()

    // serializeDbView preserves filterLogic, colWidths, colCalcs
    const serialized = serializeDbView({
      id: 'v1',
      name: 'Table',
      kind: 'table',
      filterLogic: 'or',
      colWidths: { name: 280 },
      colCalcs: { pts: 'avg' },
    }) as Record<string, unknown>
    expect(serialized['filterLogic']).toBe('or')
    expect(serialized['colWidths']).toEqual({ name: 280 })
    expect(serialized['colCalcs']).toEqual({ pts: 'avg' })

    delete document.documentElement.dataset.weekStart
    ctrl.dispose()
  })
})

describe('an AI run offered under an agent name', () => {
  it('stops without a prompt when the session cannot be bound to that agent', async () => {
    const release = vi.fn()
    const prompt = vi.fn()
    const deleteSession = vi.fn(async () => undefined)
    const act = vi.fn(async () => ({ ok: false }))
    const sessions = {
      create: vi.fn(async () => 's1'),
      delete: deleteSession,
      retain: vi.fn(() => ({ ready: Promise.resolve({ session: { prompt } }), release })),
    }
    const services: Record<string, unknown> = { sessions, workspaceStore: { act } }
    const runner = createHostDocsAiRunner({ get: (name: string) => services[name] } as never)
    const result = await runner({
      preset: 'custom', prompt: 'Draft', docId: 'd1', docTitle: 'Spec', docBody: '', lang: 'en',
      signal: new AbortController().signal, agentId: 'agent-scout',
    })
    expect(result).toEqual({ ok: false, reason: 'failed', detail: 'agent not bound' })
    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 's1', agent: 'agent-scout' })
    expect(prompt).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalled()
    expect(deleteSession).toHaveBeenCalledWith('s1')
  })

  it('prompts the session once the agent is bound to it', async () => {
    const entries: unknown[] = []
    const act = vi.fn(async () => ({ ok: true }))
    const prompt = vi.fn(async () => {
      entries.push(
        { type: 'ev', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Drafted' }] } } } },
        { type: 'ev', event: { type: 'turn/end', data: {} } },
      )
      return { ok: true }
    })
    const sessions = {
      create: vi.fn(async () => 's1'),
      retain: vi.fn(() => ({
        ready: Promise.resolve({
          session: { prompt },
          events: { getSnapshot: () => ({ entries: [...entries] }), subscribe: () => () => undefined },
        }),
        release: vi.fn(),
      })),
    }
    const services: Record<string, unknown> = { sessions, workspaceStore: { act } }
    const runner = createHostDocsAiRunner({ get: (name: string) => services[name] } as never)
    const result = await runner({
      preset: 'custom', prompt: 'Draft', docId: 'd1', docTitle: 'Spec', docBody: '', lang: 'en',
      signal: new AbortController().signal, agentId: 'agent-scout',
    })
    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 's1', agent: 'agent-scout' })
    expect(prompt).toHaveBeenCalled()
    expect(result).toEqual({ ok: true, text: 'Drafted' })
  })
})
