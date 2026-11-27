// @vitest-environment jsdom
/** Inbox sources beyond stored decisions: Space notices, failed automations, record links, and the side-peek body. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { InboxProps } from '../src/inbox/Inbox.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { peekId } from '../src/client/paths.ts'
import { GENERATED_AT, ok } from './support.client.ts'
import { InboxPeekUnderTest, InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
})

function row(patch: Partial<InboxRow> = {}): InboxRow {
  return {
    id: 'space-notice:a', kind: 'assignment', title: 'Prepare the brief', body: 'Launch brief', section: 'other',
    storedSection: 'assignment', state: 'open', from: '', fromAgent: false, createdAt: GENERATED_AT - 1000, basis: {},
    notice: { spaceId: 'space-1', pageId: 'page-a', task: true }, ...patch,
  }
}

const mention = () => row({
  id: 'space-notice:m', kind: 'mention', title: 'Ada mentioned you', body: 'Design notes', storedSection: 'mention',
  notice: { spaceId: 'space-1', pageId: 'page-m', task: false },
})

const failedRun = (): InboxRow => {
  const { notice: _notice, ...rest } = row({
    id: 'system-alert:automations:run-1', kind: 'alert', alertSource: 'automations', title: 'Digest',
    body: 'webhook: refused', section: 'important', storedSection: 'alert',
  })
  return rest
}

function scripted(items: readonly InboxRow[]) {
  return {
    list: vi.fn<InboxPort['list']>(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated: false }))),
    decide: vi.fn<InboxPort['decide']>(request => Promise.resolve(ok({ settled: request.ids, failed: [] }))),
    setLater: vi.fn(() => Promise.resolve(ok({ settled: [], failed: [] }))),
    snooze: vi.fn(() => Promise.resolve(ok({ settled: [], failed: [] }))),
  }
}

async function openItem(items: readonly InboxRow[], title: string, props: Partial<InboxProps> = {}) {
  const port = scripted(items)
  render(<InboxUnderTest port={port} t={makeTranslate(en)} {...props} />)
  await screen.findByRole('tab', { name: /Needs you/ })
  fireEvent.click(screen.getByRole('tab', { name: /All open/ }))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(title) }))
  return port
}

describe('Space notices', () => {
  it('shows no sender or deferral and previews the task after closing the page detail', async () => {
    const order: string[] = []
    const openTaskPeek = vi.fn((pageId: string) => { order.push(`${pageId}:${String(screen.queryByRole('heading', { level: 2 }))}`) })
    await openItem([row()], 'Prepare the brief', { openTaskPeek })
    expect(screen.queryByText(/^From /)).toBeNull()
    expect(screen.queryByRole('button', { name: en['later.save'] })).toBeNull()
    expect(screen.getByRole('button', { name: en['list.openUnsigned'].replace('{title}', 'Prepare the brief') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['link.task'] }))
    await waitFor(() => { expect(order).toEqual(['page-a:null']) })
  })

  it('opens a mentioned page and reports a page that cannot be opened', async () => {
    const openPage = vi.fn(() => Promise.reject(new Error('gone')))
    await openItem([mention()], 'Ada mentioned you', { openPage })
    fireEvent.click(screen.getByRole('button', { name: en['link.page'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['link.failed'])
    expect(openPage).toHaveBeenCalledWith('space-1', 'page-m')
  })

  it('offers no link when its destination is unavailable', async () => {
    await openItem([mention()], 'Ada mentioned you')
    expect(screen.queryByRole('button', { name: en['link.page'] })).toBeNull()
  })
})

describe('failed automations', () => {
  it('names the group and links to the Automations page', async () => {
    const openAutomations = vi.fn()
    await openItem([failedRun()], 'Automation “Digest” had a failed run', { openAutomations })
    expect(screen.getByRole('heading', { level: 3, name: /Failed automation/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['link.automations'] }))
    await waitFor(() => { expect(openAutomations).toHaveBeenCalledOnce() })
  })
})

describe('header path', () => {
  it('appends the open item and returns to the queue from the page crumb', async () => {
    const release = vi.fn()
    const showDetailCrumb = vi.fn<NonNullable<InboxProps['showDetailCrumb']>>(() => release)
    await openItem([row()], 'Prepare the brief', { showDetailCrumb })
    const detail = showDetailCrumb.mock.calls.at(-1)?.[0]
    expect(detail).toMatchObject({ id: 'space-notice:a', label: 'Prepare the brief' })
    detail?.close()
    await waitFor(() => { expect(screen.queryByRole('heading', { level: 2 })).toBeNull() })
    expect(release).toHaveBeenCalled()
  })
})

describe('side peek', () => {
  it('shows one item in place, names the heading, and settles it', async () => {
    const port = scripted([row(), failedRun()])
    const renamePeek = vi.fn()
    render(<InboxPeekUnderTest id={peekId('space-notice:a')} renamePeek={renamePeek} port={port} t={makeTranslate(en)} />)
    expect(await screen.findByRole('heading', { level: 2, name: 'Prepare the brief' })).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('button', { name: en['detail.back'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['detail.next'] })).toBeNull()
    expect(renamePeek).toHaveBeenCalledWith('space-notice:a', 'Prepare the brief')
    fireEvent.keyDown(screen.getByRole('article'), { key: 'j' })
    expect(screen.getByRole('heading', { level: 2, name: 'Prepare the brief' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['action.done']) }))
    await waitFor(() => {
      expect(port.decide).toHaveBeenCalledWith({ ids: ['space-notice:a'], decision: 'done' }, expect.anything())
    })
  })

  it('says when the item left the Inbox', async () => {
    render(<InboxPeekUnderTest id={peekId('space-notice:gone')} renamePeek={vi.fn()} port={scripted([row()])} t={makeTranslate(en)} />)
    expect(await screen.findByText(en['peek.gone'])).toBeTruthy()
  })
})

describe('side peek after a failed reread', () => {
  it('keeps the item and shows why the reread failed', async () => {
    const port = scripted([row()])
    render(<InboxPeekUnderTest id={peekId('space-notice:a')} renamePeek={vi.fn()} port={port} t={makeTranslate(en)} />)
    await screen.findByRole('heading', { level: 2, name: 'Prepare the brief' })
    port.list.mockResolvedValue({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['action.done']) }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})

describe('deferral and completion commands', () => {
  it('restores a deferred item from Later and reopens an acknowledged one', async () => {
    const stored = (patch: Partial<InboxRow>): InboxRow => {
      const { notice: _notice, ...rest } = row(patch)
      return rest
    }
    const later = stored({ id: 'deferred', title: 'Deferred report', section: 'later', deferred: true })
    const cleared = stored({ id: 'settled', title: 'Settled report', section: 'cleared', state: 'done', completion: 3 })
    const base = scripted([later, cleared])
    const reopen = vi.fn<NonNullable<InboxPort['reopen']>>(() => Promise.resolve(ok({ settled: ['settled'], failed: [] })))
    render(<InboxUnderTest port={{ ...base, reopen }} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.later']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Deferred report/ }))
    fireEvent.click(screen.getByRole('button', { name: en['later.restore'] }))
    await waitFor(() => { expect(base.setLater).toHaveBeenCalled() })
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['section.cleared']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Settled report/ }))
    fireEvent.click(screen.getByRole('button', { name: en['decision.reopen'] }))
    await waitFor(() => { expect(reopen).toHaveBeenCalledWith({ id: 'settled', completion: 3 }, expect.anything()) })
  })
})

it('words a failed-automation heading in the reader\'s locale from the rule name', async () => {
  const alert = { ...failedRun(), title: 'Weekly sync' }
  render(<InboxPeekUnderTest id={peekId(alert.id)} renamePeek={vi.fn()} port={scripted([alert])} t={makeTranslate(zh)} />)
  expect(await screen.findByRole('heading', { level: 2, name: '自动化“Weekly sync”运行失败' })).toBeTruthy()
})
