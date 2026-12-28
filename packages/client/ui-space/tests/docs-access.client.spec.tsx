// @vitest-environment jsdom
/** Access requests, request form, block authors and the template library. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccessRequests, BlockAuthors, countAuthors, RequestAccess, TemplateLibrary, type SpaceDocsPort } from '../src/client/SpaceDocsAccess.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

/** Open the listbox select whose accessible name ends with `name` and pick `option`. */
function choose(name: string, option: string): void {
  fireEvent.click(screen.getByRole('button', { name: label => label.endsWith(name) }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const base = { spaceId: 's', kind: 'page' as const, requesterId: 'bo', level: 'write' as const, note: '', state: 'open' as const, decidedBy: null,
  grantedLevel: null, decidedAt: null, createdAt: '2026-01-01T00:00:00Z' }

function port(patch: Partial<SpaceDocsPort> = {}): { [K in keyof SpaceDocsPort]: ReturnType<typeof vi.fn> } {
  return {
    requestAccess: vi.fn(async () => ({ ...base, pageId: 'p', id: 'req-1' })),
    listAccessRequests: vi.fn(async () => []),
    decideAccessRequest: vi.fn(async () => ({ ...base, pageId: 'p', id: 'req-1', state: 'approved' as const })),
    withdrawAccessRequest: vi.fn(async () => ({ ...base, pageId: 'p', id: 'req-1', state: 'withdrawn' as const })),
    listTemplates: vi.fn(async () => []),
    blockAuthors: vi.fn(async () => []),
    ...patch,
  } as never
}

const nameOf = (id: string): string => id.toUpperCase()

describe('AccessRequests', () => {
  it('takes back the access of an approved Session request, and grants a Session request at write without a choice', async () => {
    const p = port({ listAccessRequests: vi.fn(async () => [
      { ...base, id: 'r-on', kind: 'session' as const, pageId: 'x', state: 'approved' as const, pageTitle: 'Triage' },
      { ...base, id: 'r-ask', kind: 'file' as const, pageId: 'f', pageTitle: 'notes.md' },
    ]) })
    render(<AccessRequests port={p as never} spaceId="s" actorId="ada" nameOf={nameOf} t={t} />)
    expect(await screen.findByText(t('docs.requests.granted', { name: 'BO', page: 'Triage' }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: label => label.endsWith(en['docs.requests.grant']) })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['docs.requests.revoke'] }))
    await waitFor(() => { expect(p.decideAccessRequest).toHaveBeenCalledWith({ requestId: 'r-on', actorId: 'ada', decision: 'denied' }) })
  })

  it('names a Session without a title in the reader’s language, in open and approved requests', async () => {
    const p = port({ listAccessRequests: vi.fn(async () => [
      { ...base, id: 'r-on', kind: 'session' as const, pageId: 'x', state: 'approved' as const, pageTitle: '' },
      { ...base, id: 'r-ask', kind: 'session' as const, pageId: 'y', pageTitle: '' },
    ]) })
    render(<AccessRequests port={p as never} spaceId="s" actorId="ada" nameOf={nameOf} t={t} />)
    expect(await screen.findByText(/BO can edit "untitled Session"/u)).toBeTruthy()
    expect(screen.getByText(/BO asks to .* "untitled Session"/u)).toBeTruthy()
  })

  it('lists open requests and approves one at a lower level, then reloads', async () => {
    const open = { ...base, pageId: 'p', id: 'req-1', pageTitle: 'Plan', note: 'please' }
    const host = port({ listAccessRequests: vi.fn().mockResolvedValueOnce([open]).mockResolvedValue([]) })
    render(<AccessRequests port={host as never} spaceId="s" actorId="owner" nameOf={nameOf} t={t} />)
    expect(await screen.findByText('BO asks to edit "Plan"')).toBeTruthy()
    expect(screen.getByText('please')).toBeTruthy()
    choose(en['docs.requests.grant'], en['docs.level.comment'])
    fireEvent.click(screen.getByRole('button', { name: en['docs.requests.approve'] }))
    await waitFor(() => { expect(host.decideAccessRequest).toHaveBeenCalledWith({ requestId: 'req-1', actorId: 'owner', decision: 'approved', level: 'comment' }) })
    expect(await screen.findByText(en['docs.requests.none'])).toBeTruthy()
  })

  it('denies without a level, and shows a refusal', async () => {
    const open = { ...base, pageId: 'p', id: 'req-1', pageTitle: 'Plan' }
    const host = port({
      listAccessRequests: vi.fn(async () => [open]),
      decideAccessRequest: vi.fn(async () => { throw new Error('Only managers decide.') }),
    })
    render(<AccessRequests port={host as never} spaceId="s" actorId="owner" nameOf={nameOf} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['docs.requests.deny'] }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
    expect(host.decideAccessRequest).toHaveBeenCalledWith({ requestId: 'req-1', actorId: 'owner', decision: 'denied' })
  })

  it('reports a failed load', async () => {
    const host = port({ listAccessRequests: vi.fn(async () => { throw new Error('offline') }) })
    render(<AccessRequests port={host as never} spaceId="s" actorId="owner" nameOf={nameOf} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
    expect(screen.getByRole('status', { name: en['docs.requests.loading'] })).toBeTruthy()
  })
})

describe('RequestAccess', () => {
  it('sends the chosen level and note, then offers to withdraw', async () => {
    const host = port()
    render(<RequestAccess port={host as never} spaceId="s" pageId="p" actorId="bo" t={t} />)
    choose(en['docs.request.level'], en['docs.level.comment'])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' need it ' } })
    fireEvent.click(screen.getByRole('button', { name: en['docs.request.send'] }))
    expect(await screen.findByText(en['docs.request.pending'], { exact: false })).toBeTruthy()
    expect(host.requestAccess).toHaveBeenCalledWith({ spaceId: 's', pageId: 'p', actorId: 'bo', level: 'comment', note: 'need it' })
    fireEvent.click(screen.getByRole('button', { name: en['docs.request.withdraw'] }))
    expect(await screen.findByRole('button', { name: en['docs.request.send'] })).toBeTruthy()
    expect(host.withdrawAccessRequest).toHaveBeenCalledWith({ requestId: 'req-1', actorId: 'bo' })
  })

  it('shows a refused request and a refused withdrawal', async () => {
    const host = port({
      requestAccess: vi.fn().mockRejectedValueOnce(new Error('Already asked.')).mockResolvedValue({ ...base, pageId: 'p', id: 'req-9' }),
      withdrawAccessRequest: vi.fn(async () => { throw new Error('Too late.') }),
    })
    render(<RequestAccess port={host as never} spaceId="s" pageId="p" actorId="bo" t={t} />)
    fireEvent.click(screen.getByRole('button', { name: en['docs.request.send'] }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
    expect(host.requestAccess).toHaveBeenCalledWith(expect.not.objectContaining({ note: expect.anything() as string }))
    fireEvent.click(screen.getByRole('button', { name: en['docs.request.send'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['docs.request.withdraw'] }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
  })
})

describe('BlockAuthors', () => {
  it('counts blocks per person when opened, once', async () => {
    const host = port({ blockAuthors: vi.fn(async () => [
      { blockId: 'a', authorId: 'bo', revisionId: 'r' }, { blockId: 'b', authorId: 'bo', revisionId: 'r' },
      { blockId: 'c', authorId: null, revisionId: 'r' }, { blockId: 'd', authorId: 'al', revisionId: 'r' },
    ]) })
    const { container } = render(<BlockAuthors port={host as never} pageId="p" actorId="owner" nameOf={nameOf} t={t} />)
    const details = container.querySelector('details') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(await screen.findByText('BO: 2 blocks')).toBeTruthy()
    expect(screen.getByText(`${en['docs.authors.unknown']}: 1 block`)).toBeTruthy()
    fireEvent(details, new Event('toggle'))
    expect(host.blockAuthors).toHaveBeenCalledTimes(1)
    expect(countAuthors([{ blockId: 'x', authorId: null, revisionId: 'r' }, { blockId: 'y', authorId: 'a', revisionId: 'r' }])).toEqual([['a', 1], [null, 1]])
  })

  it('says when there are no blocks and when the read fails', async () => {
    const empty = render(<BlockAuthors port={port() as never} pageId="p" actorId="owner" nameOf={nameOf} t={t} />)
    const details = empty.container.querySelector('details') as HTMLDetailsElement
    fireEvent(details, new Event('toggle'))
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(await screen.findByText(en['docs.authors.none'])).toBeTruthy()
    cleanup()
    const failing = render(<BlockAuthors port={port({ blockAuthors: vi.fn(async () => { throw new Error('denied') }) }) as never}
      pageId="p" actorId="owner" nameOf={nameOf} t={t} />)
    const closed = failing.container.querySelector('details') as HTMLDetailsElement
    closed.open = true
    fireEvent(closed, new Event('toggle'))
    expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
  })
})

describe('TemplateLibrary', () => {
  it('lists templates and opens one', async () => {
    const onOpen = vi.fn()
    const host = port({ listTemplates: vi.fn(async () => [{ id: 'tpl', title: 'Weekly', updatedAt: '2026-01-02T00:00:00Z' }]) as never })
    render(<TemplateLibrary port={host as never} spaceId="s" actorId="owner" onOpen={onOpen} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Weekly' }))
    expect(onOpen).toHaveBeenCalledWith('tpl')
  })

  it('says when there are none and when the read fails', async () => {
    const { unmount } = render(<TemplateLibrary port={port() as never} spaceId="s" actorId="owner" onOpen={() => {}} t={t} />)
    expect(await screen.findByText(en['docs.templates.none'])).toBeTruthy()
    unmount()
    render(<TemplateLibrary port={port({ listTemplates: vi.fn(async () => { throw new Error('nope') }) }) as never}
      spaceId="s" actorId="owner" onOpen={() => {}} t={t} />)
    expect(within(await screen.findByRole('region', { name: en['docs.templates.title'] })).getByRole('alert').textContent).toContain(en['space.actionError'])
  })
})
