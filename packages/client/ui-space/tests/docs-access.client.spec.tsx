// @vitest-environment jsdom
/** Access requests, request form, block authors and the template library. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccessRequests, BlockAuthors, countAuthors, RequestAccess, TemplateLibrary, type SpaceDocsPort } from '../src/client/SpaceDocsAccess.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const base = { spaceId: 's', requesterId: 'bo', level: 'write' as const, note: '', state: 'open' as const, decidedBy: null,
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
  it('lists open requests and approves one at a lower level, then reloads', async () => {
    const open = { ...base, pageId: 'p', id: 'req-1', pageTitle: 'Plan', note: 'please' }
    const host = port({ listAccessRequests: vi.fn().mockResolvedValueOnce([open]).mockResolvedValue([]) })
    render(<AccessRequests port={host as never} spaceId="s" actorId="owner" nameOf={nameOf} t={t} />)
    expect(await screen.findByText('BO asks to edit "Plan"')).toBeTruthy()
    expect(screen.getByText('please')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'comment' } })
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
    expect((await screen.findByRole('alert')).textContent).toBe('Only managers decide.')
    expect(host.decideAccessRequest).toHaveBeenCalledWith({ requestId: 'req-1', actorId: 'owner', decision: 'denied' })
  })

  it('reports a failed load', async () => {
    const host = port({ listAccessRequests: vi.fn(async () => { throw new Error('offline') }) })
    render(<AccessRequests port={host as never} spaceId="s" actorId="owner" nameOf={nameOf} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe('offline')
    expect(screen.getByText(en['docs.requests.loading'])).toBeTruthy()
  })
})

describe('RequestAccess', () => {
  it('sends the chosen level and note, then offers to withdraw', async () => {
    const host = port()
    render(<RequestAccess port={host as never} spaceId="s" pageId="p" actorId="bo" t={t} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'comment' } })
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
    expect((await screen.findByRole('alert')).textContent).toBe('Already asked.')
    expect(host.requestAccess).toHaveBeenCalledWith(expect.not.objectContaining({ note: expect.anything() as string }))
    fireEvent.click(screen.getByRole('button', { name: en['docs.request.send'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['docs.request.withdraw'] }))
    expect((await screen.findByRole('alert')).textContent).toBe('Too late.')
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
    expect(screen.getByText(`${en['docs.authors.unknown']}: 1 blocks`)).toBeTruthy()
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
    expect((await screen.findByRole('alert')).textContent).toBe('denied')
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
    expect(within(await screen.findByRole('region', { name: en['docs.templates.title'] })).getByRole('alert').textContent).toBe('nope')
  })
})
