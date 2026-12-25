// @vitest-environment jsdom
/**
 * Unit tests for `readField`, `tintOf`, `ResultBlock` (all eight `ResultView` forms, untrusted text/URLs, missing and
 * ill-typed fields, table/text fallbacks, and localization), and `DraftBlock` (all four `DraftView` forms and exact
 * text disclosure).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MarkdownDelegateProvider } from '@moonweaveai/orsus-client-ui-primitives'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import {
  appViewsEn, appViewsZh, DraftBlock, readField, ResultBlock, safeResultUrl, tintOf,
} from '../../src/client/app-views/index.ts'

afterEach(() => {
  document.documentElement.lang = 'en'
  cleanup()
})

const txt = (en: string, zh = en) => ({ en, zh })

describe('readField, tintOf, and safeResultUrl', () => {
  it('reads dotted paths and array indices while refusing prototype-chain keys and null', () => {
    const row = {
      id: 41,
      'flat.key': 'direct',
      author: { name: 'Chika', email: null },
      assignees: [{ username: 'ren' }, { username: 'mo' }],
    }
    expect(readField(row, 'id')).toBe(41)
    expect(readField(row, 'flat.key')).toBe('direct')
    expect(readField(row, 'author.name')).toBe('Chika')
    expect(readField(row, 'author.email')).toBeUndefined()
    expect(readField(row, 'assignees.1.username')).toBe('mo')
    expect(readField(row, 'assignees.bad')).toBeUndefined()
    expect(readField(row, '')).toBeUndefined()
    expect(readField(row, '__proto__.toString')).toBeUndefined()
    expect(readField(row, 'constructor.prototype')).toBeUndefined()
  })

  it('produces color-mix theme tints and falls back to --dsw-accent for extreme or hostile colours', () => {
    const forgejo = tintOf('#FB923C')
    expect(forgejo['--app-accent']).toBe('#fb923c')
    expect(forgejo['--app-tint']).toContain('color-mix(in srgb, #fb923c')
    expect(forgejo['--app-ink']).toContain('var(--dsw-text-1)')

    expect(tintOf('#08c')['--app-accent']).toBe('#0088cc')
    expect(tintOf('#000000')['--app-accent']).toBe('var(--dsw-accent)')
    expect(tintOf('#ffffff')['--app-accent']).toBe('var(--dsw-accent)')
    expect(tintOf('red; background:url(evil)')['--app-accent']).toBe('var(--dsw-accent)')
    expect(tintOf(undefined)['--app-accent']).toBe('var(--dsw-accent)')
  })

  it('allows https: and the connection own http: origin while rejecting unsafe schemes and foreign http:', () => {
    expect(safeResultUrl('https://codeberg.org/forgejo/forgejo/pulls/41')).toBe('https://codeberg.org/forgejo/forgejo/pulls/41')
    expect(safeResultUrl('http://git.acme.lan:3000/acme/web/pulls/41', 'http://git.acme.lan:3000')).toBe(
      'http://git.acme.lan:3000/acme/web/pulls/41',
    )
    expect(safeResultUrl('http://other.acme.lan:3000/x', 'http://git.acme.lan:3000')).toBeUndefined()
    expect(safeResultUrl('http://git.acme.lan/x')).toBeUndefined()
    expect(safeResultUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeResultUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined()
    expect(safeResultUrl('https://user:secret@git.acme.lan/x')).toBeUndefined()
  })
})

describe('ResultBlock across all eight ResultView forms', () => {
  it('renders items with tag states, unknown neutral states, tags, person, and safe links', () => {
    const onOpen = vi.fn()
    const prView: ResultView = {
      kind: 'items',
      title: 'title',
      details: ['repo', 'branch', 'extra', 'ignoredFourth'],
      state: {
        field: 'state',
        values: {
          passed: { label: txt('Checks passed', '检查通过'), tone: 'good' },
          running: { label: txt('Checks running', '检查运行中'), tone: 'active' },
        },
      },
      person: 'author.name',
      at: 'updated',
      tags: 'labels',
      url: 'url',
    }
    render(
      <ResultBlock
        view={prView}
        accent="#fb923c"
        baseUrl="http://git.acme.lan"
        onOpen={onOpen}
        data={[
          {
            title: 'Fix login timeout on slow networks',
            repo: 'acme/web #41',
            branch: 'fix/login -> main',
            extra: '2 files',
            ignoredFourth: 'must-not-appear',
            state: 'passed',
            author: { name: 'Ada Tan' },
            updated: '2026',
            labels: ['bug', { title: 'network' }],
            url: 'http://git.acme.lan/acme/web/pulls/41',
          },
          {
            title: 'Hostile link row <script>evil()</script>',
            state: 'custom-draft',
            url: 'javascript:alert(1)',
            author: { bad: true },
          },
        ]}
      />,
    )
    expect(screen.getByText('Checks passed')).toBeTruthy()
    expect(screen.getByText('custom-draft')).toBeTruthy()
    expect(screen.getByText('bug')).toBeTruthy()
    expect(screen.getByText('network')).toBeTruthy()
    expect(screen.getByLabelText('Ada Tan')).toBeTruthy()
    expect(screen.queryByText(/must-not-appear/)).toBeNull()

    fireEvent.click(screen.getByText('Fix login timeout on slow networks'))
    expect(onOpen).toHaveBeenCalledWith('http://git.acme.lan/acme/web/pulls/41')
    expect(screen.queryByRole('link', { name: /Hostile link row/ })).toBeNull()
    expect(screen.getByText('Hostile link row <script>evil()</script>')).toBeTruthy()
  })

  it('renders items with boolean ticks, groups, and row limits', () => {
    const taskView: ResultView = {
      kind: 'items',
      rows: 'tasks',
      title: 'title',
      group: 'project',
      state: {
        field: 'done',
        values: {
          true: { label: txt('Completed'), tone: 'good' },
          false: { label: txt('Open'), tone: 'neutral' },
        },
      },
    }
    render(
      <ResultBlock
        view={taskView}
        limit={2}
        data={{
          tasks: [
            { title: 'Write release notes', project: 'Launch', done: false },
            { title: 'Book room', project: 'Launch', done: true },
            { title: 'Order lamp', project: 'Office', done: false },
          ],
        }}
      />,
    )
    expect(screen.getByText('Launch').parentElement?.textContent).toContain('2')
    expect(screen.getByLabelText('Completed')).toBeTruthy()
    expect(screen.getByLabelText('Open')).toBeTruthy()
    expect(screen.getByText('1 more not shown')).toBeTruthy()
  })

  it('renders messages, files, agenda, and figures with realistic app payloads', () => {
    const messagesView: ResultView = {
      kind: 'messages',
      author: 'sender',
      text: 'content',
      place: 'place',
      at: 'at',
      url: 'url',
    }
    render(
      <ResultBlock
        view={messagesView}
        data={[
          { sender: 'Ren', content: 'The table shows 2025 prices. <b>not html</b>', place: '#launch › Price page', at: '2026-12-24' },
          { sender: 'Mo', content: 'Checking after lunch.', place: '#launch › Price page', url: 'https://chat.acme.lan/#narrow/1' },
        ]}
      />,
    )
    expect(screen.getAllByText('Price page')).toHaveLength(1)
    expect(screen.getByText('The table shows 2025 prices. <b>not html</b>')).toBeTruthy()
    expect(screen.getByRole('link', { name: appViewsEn['view.open'] }).getAttribute('href')).toBe('https://chat.acme.lan/#narrow/1')
    cleanup()

    const filesView: ResultView = { kind: 'files', name: 'name', folder: 'folder', size: 'bytes', at: 'modified', url: 'url' }
    const { container: filesDom } = render(
      <ResultBlock
        view={filesView}
        data={[
          { name: 'Launch plan.md', folder: 'Shared/Launch', bytes: 2048, modified: '2026-12-24', url: 'https://cloud.acme.lan/f/1' },
          { name: 'Poster.png', folder: 'Shared/Launch', bytes: 51200 },
          { name: 'Prices.xlsx', folder: 'Finance' },
          { name: 'Contracts/', type: 'folder' },
        ]}
      />,
    )
    expect(filesDom.querySelector('[data-kind="doc"]')).toBeTruthy()
    expect(filesDom.querySelector('[data-kind="image"]')).toBeTruthy()
    expect(filesDom.querySelector('[data-kind="sheet"]')).toBeTruthy()
    expect(filesDom.querySelector('[data-kind="folder"]')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Launch plan.md' })).toBeTruthy()
    cleanup()

    const agendaView: ResultView = {
      kind: 'agenda', title: 'title', start: 'start', end: 'end', place: 'location',
      state: { field: 'status', values: { cancelled: { label: txt('Called off'), tone: 'bad' } } },
    }
    render(
      <ResultBlock
        view={agendaView}
        data={[
          { title: 'Design review', start: '2026-12-24T10:00:00Z', end: '2026-12-24T10:45:00Z', location: 'Room 2' },
          { title: 'Company holiday', start: '2026-12-25' },
          { title: 'Stand-up', start: '2026-12-24T09:00:00Z', status: 'cancelled' },
        ]}
      />,
    )
    expect(screen.getByText('Design review')).toBeTruthy()
    expect(screen.getByText('Room 2')).toBeTruthy()
    expect(screen.getAllByText('Called off')).toHaveLength(1)
    expect(screen.getByText(appViewsEn['view.allDay'])).toBeTruthy()
    cleanup()

    const figuresView: ResultView = {
      kind: 'figures',
      name: 'metric',
      value: 'val',
      unit: 'unit',
      series: 'points',
      state: { field: 'health', values: { warn: { label: txt('+38% since 08:00'), tone: 'warning' } } },
    }
    const { container: figDom } = render(
      <ResultBlock
        view={figuresView}
        data={[
          { metric: 'Response time', val: 212, unit: 'ms', points: [12, 14, 19, 27, 26], health: 'warn' },
          { metric: 'Error rate', val: '0.4%', points: ['bad'] },
        ]}
      />,
    )
    expect(screen.getByText('212')).toBeTruthy()
    expect(screen.getByText('ms')).toBeTruthy()
    expect(screen.getByText('+38% since 08:00')).toBeTruthy()
    expect(figDom.querySelectorAll('svg')).toHaveLength(1)
  })

  it('renders sortable tables, documents (plain, markdown, code), and sandboxed data-URI SVG images', () => {
    const tableView: ResultView = {
      kind: 'table',
      columns: [
        { field: 'service', label: txt('Service', '服务') },
        { field: 'latency', label: txt('Latency', '延迟') },
      ],
    }
    render(
      <ResultBlock
        view={tableView}
        data={[
          { service: 'billing', latency: 140 },
          { service: 'auth', latency: 35 },
          { service: 'search', latency: null },
        ]}
      />,
    )
    const region = screen.getByRole('region', { name: appViewsEn['view.table'] })
    const sortLatency = within(region).getByRole('button', { name: 'Sort by Latency' })
    fireEvent.click(sortLatency)
    const ascRows = within(region).getAllByRole('row').slice(1)
    expect(ascRows[0]?.textContent).toContain('auth')
    expect(ascRows[1]?.textContent).toContain('billing')
    expect(ascRows[2]?.textContent).toContain('search')
    fireEvent.click(sortLatency)
    const descRows = within(region).getAllByRole('row').slice(1)
    expect(descRows[0]?.textContent).toContain('billing')
    cleanup()

    const delegateOpen = vi.fn()
    render(
      <MarkdownDelegateProvider openExternalLink={delegateOpen}>
        <ResultBlock
          view={{ kind: 'document', title: 'title', text: 'body', format: 'markdown', url: 'url' }}
          baseUrl="http://wiki.acme.lan"
          data={{
            title: 'Runbook',
            url: 'http://wiki.acme.lan/books/ops',
            body: '## Steps\n\nCheck [Grafana](https://watch.acme.lan) and [foreign](http://evil.lan/trap).',
          }}
        />
      </MarkdownDelegateProvider>,
    )
    expect(screen.getByRole('heading', { name: 'Runbook' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Steps' })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /Grafana/ }))
    expect(delegateOpen).toHaveBeenCalledWith('https://watch.acme.lan/')
    expect(screen.queryByRole('link', { name: /foreign/ })).toBeNull()
    expect(screen.getByText(/and foreign\./)).toBeTruthy()
    expect(delegateOpen).toHaveBeenCalledTimes(1)
    cleanup()

    // The app directory can load, or be read again, while the card is open.
    const code: ResultView = { kind: 'document', text: 'code', format: 'code' }
    const card = render(<ResultBlock view={undefined} data={{ code: 'SELECT 1;' }} />)
    card.rerender(<ResultBlock view={code} data={{ code: 'SELECT 1;' }} />)
    expect(screen.getByText('SELECT 1;')).toBeTruthy()
    card.rerender(<ResultBlock view={undefined} data={{ code: 'SELECT 1;' }} />)
    expect(card.container.textContent).toContain('SELECT 1;')
    cleanup()

    const hostileSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10"/></svg>'
    const { container: svgDom } = render(
      <ResultBlock view={{ kind: 'image', svg: 'svg', title: 'diagramType' }} data={{ svg: hostileSvg, diagramType: 'Mermaid' }} />,
    )
    expect(svgDom.querySelector('svg')).toBeNull()
    expect(svgDom.querySelector('script')).toBeNull()
    const img = screen.getByRole('img', { name: 'Mermaid' })
    expect(img.getAttribute('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
  })

  it('falls back from unknown or mismatched data to table, then readable text, and follows zh locale', () => {
    document.documentElement.lang = 'zh-CN'
    render(<ResultBlock view={{ kind: 'items', rows: 'missing', title: 'name' }} data={[{ colA: 'alpha', colB: 2 }]} />)
    expect(screen.getByRole('region', { name: appViewsZh['view.table'] })).toBeTruthy()
    expect(screen.getByText('alpha')).toBeTruthy()
    cleanup()

    document.documentElement.lang = 'zh-CN'
    render(<ResultBlock view={{ kind: 'image', svg: 'svg' }} data={{ status: 'healthy', engines: 'mermaid, d2' }} />)
    expect(screen.getByText(/status: healthy/)).toBeTruthy()
    cleanup()

    document.documentElement.lang = 'zh-CN'
    render(<ResultBlock data={[]} />)
    expect(screen.getByText(appViewsZh['view.empty'])).toBeTruthy()
  })
})

describe('DraftBlock', () => {
  it('renders message, mail, entry, and event drafts and always offers Show exact text', () => {
    const msgDraft: DraftView = { kind: 'message', to: ['channel', 'topic'], text: 'content' }
    render(
      <DraftBlock
        draft={msgDraft}
        accent="#6492ff"
        input={{ channel: '#general', topic: 'Release', content: 'Version 0.3 is out.' }}
        preview={'Send to #general › Release\n\nVersion 0.3 is out.'}
      />,
    )
    expect(screen.getByText('#general')).toBeTruthy()
    expect(screen.getByText('Release')).toBeTruthy()
    expect(screen.getByText('Version 0.3 is out.')).toBeTruthy()
    const exactBtn = screen.getByRole('button', { name: appViewsEn['draft.showExact'] })
    expect(exactBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(exactBtn)
    expect(exactBtn.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Send to #general › Release/)).toBeTruthy()
    cleanup()

    render(
      <DraftBlock
        draft={{ kind: 'mail', to: 'to', subject: 'subject', text: 'body' }}
        input={{ to: ['ren@acme.lan', 'mo@acme.lan'], subject: 'Q4 Summary', body: 'Attached.' }}
        preview="Send mail to ren@acme.lan"
      />,
    )
    expect(screen.getByText('ren@acme.lan, mo@acme.lan')).toBeTruthy()
    expect(screen.getByText('Q4 Summary')).toBeTruthy()
    expect(screen.getByRole('button', { name: appViewsEn['draft.showExact'] })).toBeTruthy()
    cleanup()

    render(
      <DraftBlock
        draft={{ kind: 'entry', place: 'repo', title: 'title', text: 'body', details: ['labels'] }}
        input={{ repo: 'acme/web', title: 'Login timeout', body: 'Fails on slow links.', labels: ['bug'] }}
        preview="Open issue in acme/web"
      />,
    )
    expect(screen.getByText('acme/web')).toBeTruthy()
    expect(screen.getByText('Login timeout')).toBeTruthy()
    expect(screen.getByText('bug')).toBeTruthy()
    cleanup()

    render(
      <DraftBlock
        draft={{ kind: 'event', title: 'title', start: 'start', end: 'end', place: 'location' }}
        input={{ title: 'Retro', start: '2026-12-25T10:00:00Z', end: '2026-12-25T10:45:00Z', location: 'Room 2' }}
        preview="Create event Retro"
      />,
    )
    expect(screen.getByText('Retro')).toBeTruthy()
    expect(screen.getByText(/Room 2/)).toBeTruthy()
    expect(screen.getByRole('button', { name: appViewsEn['draft.showExact'] })).toBeTruthy()
    cleanup()

    render(<DraftBlock input={{ raw: 1 }} preview="Delete Vikunja task #42" />)
    expect(screen.getByText('Delete Vikunja task #42')).toBeTruthy()
    expect(screen.getByRole('button', { name: appViewsEn['draft.showExact'] })).toBeTruthy()
  })
})
