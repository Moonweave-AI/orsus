// @vitest-environment jsdom
/** Home edge paths: a refused calendar read, and a layout save that finishes after the page lost member access. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Home } from '../src/home/Home.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeSectionsRequest, HomeView } from '../src/home/types.ts'
import { internal, ok, port, unauthenticated, view } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

describe('Home edge paths', () => {
  it('shows Home without a calendar when the Planner read is refused', async () => {
    const listBlocks = vi.fn(() => Promise.resolve(internal()))
    render(<Home port={port()} planner={{ listBlocks }} t={t} />)
    await screen.findByText('Send the report')
    expect(listBlocks).toHaveBeenCalledOnce()
  })

  it('drops a layout that finishes saving after the page went back to sign-in', async () => {
    let finish!: (value: RemoteResult<{ order: HomeSectionsRequest['order']; hidden: HomeSectionsRequest['hidden'] }>) => void
    const saving = new Promise<RemoteResult<{ order: HomeSectionsRequest['order']; hidden: HomeSectionsRequest['hidden'] }>>((resolve) => { finish = resolve })
    const getToday = vi.fn<() => Promise<RemoteResult<HomeView>>>()
    getToday.mockResolvedValueOnce(ok(view()))
    getToday.mockResolvedValue(unauthenticated())
    let changed: (() => void) | undefined
    render(<Home port={port({ getToday, setSections: () => saving })} t={t}
      watchInbox={(listener) => { changed = listener; return () => {} }} />)
    fireEvent.click(await screen.findByRole('button', { name: en['customize.open'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['customize.reset'] }))
    act(() => { changed?.() })
    await screen.findByText(en['error.unauthenticated'])
    await act(async () => { finish(ok({ order: ['today'], hidden: [] })); await saving })
    expect(screen.queryByText('Send the report')).toBeNull()
  })
})
