// @vitest-environment jsdom
/** Deleting a Session removes its stored conversation entry and leaves other Sessions alone. */
import { beforeEach, expect, it } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { countSavedConversationDrafts, readConversationDraft, removeStoredConversation } from '../src/client/stores.ts'

beforeEach(() => { localStorage.clear() })

it('removes both stored entries of one Session only', () => {
  const stored = JSON.stringify({ draft: 'unsent', view: null, viewRequest: null })
  for (const key of ['orsus.conversation.gone', 'dsh.conversation.gone', 'orsus.conversation.kept']) localStorage.setItem(key, stored)
  removeStoredConversation('gone' as SessionId)
  expect(readConversationDraft('gone' as SessionId).text).toBe('')
  expect(readConversationDraft('kept' as SessionId).text).toBe('unsent')
  expect(countSavedConversationDrafts()).toBe(1)
})
