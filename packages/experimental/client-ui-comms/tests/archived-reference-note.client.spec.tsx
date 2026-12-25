// @vitest-environment jsdom
/** Archived caption: the count of group chats whose messages carry the Session's card. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ArchivedReferenceNote, type ArchivedReferenceNoteProps } from '../src/session/ArchivedReferenceNote.tsx'
import { en } from '../src/session/locales.ts'

afterEach(cleanup)

const source = (items: readonly object[]) => <T,>(select: (view: never) => T) => select({ items } as never)

function view(messages: readonly object[]) {
  const props = {
    sessionId: 'product-1',
    useMessages: source(messages),
    useGroups: source([{ id: 'g1', kind: 'group', trashed: false }, { id: 'g2', kind: 'group', trashed: false }, { id: 'd1', kind: 'dm', trashed: false }]),
    useWorkSessions: source([{ id: 'ws-1', sessionId: 'product-1' }]),
    t: makeTranslate(en),
  } as never as ArchivedReferenceNoteProps
  return render(<ArchivedReferenceNote {...props} />)
}

const card = (conv: string, id: string, deleted = false) => ({ conv, deleted, refs: [{ kind: 'session', id }] })

describe('ArchivedReferenceNote', () => {
  it('counts each referencing group chat once, by either Session id', () => {
    const result = view([card('g1', 'product-1'), card('g1', 'ws-1'), card('g2', 'ws-1'), card('d1', 'product-1')])
    expect(result.container.textContent).toBe('Read-only; referenced by 2 group chats, the link still works.')
  })

  it('says only that the Session is read-only when only deleted or direct messages reference it', () => {
    expect(view([card('g1', 'product-1', true), card('d1', 'product-1')]).container.textContent).toBe('Read-only; the link still works.')
  })
})

it('words a single referencing group chat', () => {
  expect(view([card('g1', 'product-1')]).container.textContent).toBe('Read-only; referenced by 1 group chat, the link still works.')
})
