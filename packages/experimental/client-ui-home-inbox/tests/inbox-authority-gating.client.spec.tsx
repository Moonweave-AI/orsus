// @vitest-environment jsdom
/** Controls follow the Host's projected decision authority: buttons, batch, keyboard, and the localized reason. */
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Inbox } from '../src/inbox/Inbox.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import { en as homeEn, zh as homeZh } from '../src/home/locales.ts'
import { accepts, applicableIds } from '../src/inbox/sections.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, ok } from './support.client.ts'
import { VIEWER, disposeInboxOwners, inboxOwner } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
})

const ITEM: InboxRow = {
  id: 'a1', kind: 'approval', title: 'Approve the call', body: 'Body', section: 'important',
  storedSection: 'approval', read: false, state: 'open', from: 'Ada', fromAgent: false, createdAt: GENERATED_AT - 1000, basis: {},
  authority: { canApprove: false, canReject: true, limit: 'authorizer' },
}

async function open(item: InboxRow) {
  const decide = vi.fn<InboxPort['decide']>(request => Promise.resolve(ok({ settled: request.ids, failed: [] })))
  const port = {
    list: () => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items: [item], truncated: false })),
    decide,
  } satisfies InboxPort
  render(createElement(Inbox, { port, t: makeTranslate(en), decisions: inboxOwner(port), detailItem: item.id }))
  await act(async () => {})
  return decide
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(`^${name}`) })

it('disables a refused approval with its reason and ignores the keyboard shortcut', async () => {
  const decide = await open(ITEM)
  expect(button(en['action.approve']).disabled).toBe(true)
  expect(button(en['action.reject']).disabled).toBe(false)
  expect(screen.getByText(en['authority.authorizerReject'])).toBeDefined()
  fireEvent.keyDown(screen.getByRole('article'), { key: 'a' })
  expect(decide).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('article'), { key: 'r' })
  expect(decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'rejected' }, expect.anything())
})

it('disables both decisions for a recipient without authority', async () => {
  const decide = await open({ ...ITEM, kind: 'draft', authority: { canApprove: false, canReject: false, limit: 'owner' } })
  expect(button(en['action.approve']).disabled).toBe(true)
  expect(button(en['action.reject']).disabled).toBe(true)
  expect(screen.getByText(en['authority.owner'])).toBeDefined()
  fireEvent.keyDown(screen.getByRole('article'), { key: 'r' })
  expect(decide).not.toHaveBeenCalled()
})

it('drops refused items from batch decisions and has both locales for each reason', () => {
  expect(applicableIds([ITEM], [ITEM.id], 'approved')).toEqual([])
  expect(applicableIds([ITEM], [ITEM.id], 'rejected')).toEqual([ITEM.id])
  expect(accepts(ITEM, 'approved')).toBe(false)
  for (const key of ['authority.owner', 'authority.authorizer', 'authority.authorizerReject'] as const) {
    for (const dictionary of [en, zh, homeEn, homeZh]) expect(dictionary[key]).toBeTruthy()
  }
})
