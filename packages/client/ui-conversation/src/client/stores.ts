/** Per-session Conversation store shared by the shell body and header. */
import { defineStore, type EngineStoreHandle } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ConversationStoreState } from './contract/views.ts'
import type { DraftInput, DraftSnapshot } from './contract/draft-editor.ts'
import { parseStoredDraft } from './draft.ts'

const CONVERSATION_STORE_KEY = 'orsus.conversation'
const LEGACY_CONVERSATION_STORE_KEY = 'dsh.conversation'

function savedDraft(key: string): DraftSnapshot | undefined {
  const raw = localStorage.getItem(key)
  if (raw === null) return undefined
  const stored: unknown = JSON.parse(raw)
  return typeof stored === 'object' && stored !== null && 'draft' in stored ? parseStoredDraft(stored.draft) : undefined
}

/**
 * Count stored drafts that still contain user text or references.
 * @returns Number of non-empty persisted conversation drafts, including unopened Sessions.
 */
export function countSavedConversationDrafts(): number {
  const canonicalPrefix = `${CONVERSATION_STORE_KEY}.`
  const legacyPrefix = `${LEGACY_CONVERSATION_STORE_KEY}.`
  const sessionIds = new Set<string>()
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (key?.startsWith(canonicalPrefix)) sessionIds.add(key.slice(canonicalPrefix.length))
    else if (key?.startsWith(legacyPrefix)) sessionIds.add(key.slice(legacyPrefix.length))
  }
  let count = 0
  for (const sessionId of sessionIds) {
    try {
      const draft = savedDraft(`${canonicalPrefix}${sessionId}`) ?? savedDraft(`${legacyPrefix}${sessionId}`)
      if (draft !== undefined && (draft.text.trim() !== '' || draft.references.length > 0)) count++
    } catch (_error) { /* One malformed or unavailable entry does not invalidate other saved drafts. */ }
  }
  return count
}

/** Declared write set for the Conversation shell. */
type ConversationActions = {
  setDraft: (draft: ConversationStoreState, text: DraftInput) => void
  setView: (draft: ConversationStoreState, view: string) => void
  openView: (draft: ConversationStoreState, view: string, focus: string) => void
  completeViewRequest: (draft: ConversationStoreState) => void
}

/**
 * Declare per-session draft persistence and View selection.
 * @returns the store handle.
 */
export function createConversationStore(): EngineStoreHandle<ConversationStoreState, ConversationActions> {
  const handle = defineStore({
    init: (): ConversationStoreState => ({ draft: '', view: null, viewRequest: null }),
    persist: CONVERSATION_STORE_KEY,
    actions: {
      setDraft: (d, text: DraftInput) => { d.draft = text },
      setView: (d, view: string) => { d.view = view },
      openView: (d, view: string, focus: string) => {
        d.view = view
        d.viewRequest = { view, focus }
      },
      completeViewRequest: (d) => { d.viewRequest = null },
    },
  })
  return {
    ...handle,
    create(scopeKey?: string) {
      const canonicalKey = scopeKey === undefined ? CONVERSATION_STORE_KEY : `${CONVERSATION_STORE_KEY}.${scopeKey}`
      const legacyKey = scopeKey === undefined ? LEGACY_CONVERSATION_STORE_KEY : `${LEGACY_CONVERSATION_STORE_KEY}.${scopeKey}`
      const instance = handle.create(scopeKey)
      if (typeof localStorage !== 'undefined') {
        try {
          if (localStorage.getItem(canonicalKey) === null) {
            const legacyRaw = localStorage.getItem(legacyKey)
            if (legacyRaw !== null) {
              const parsed: unknown = JSON.parse(legacyRaw)
              if (typeof parsed === 'object' && parsed !== null) {
                instance.store.set({ ...instance.getSnapshot(), ...(parsed as Partial<ConversationStoreState>) })
              }
            }
          }
        } catch (_error: unknown) {
          // Malformed legacy entry or unavailable storage falls back to default state.
        }
      }
      return {
        ...instance,
        clearPersisted: () => {
          instance.clearPersisted()
          if (typeof localStorage === 'undefined') return
          try {
            localStorage.removeItem(legacyKey)
          } catch (_error: unknown) {
            // Storage failures only skip legacy key cleanup.
          }
        },
      }
    },
  }
}

/**
 * Remove what is stored for one Session's conversation, including its unsent draft.
 * @param sessionId - Session-scoped persistence suffix.
 */
export function removeStoredConversation(sessionId: SessionId): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(`${CONVERSATION_STORE_KEY}.${sessionId}`)
    localStorage.removeItem(`${LEGACY_CONVERSATION_STORE_KEY}.${sessionId}`)
  } catch (_blocked: unknown) {
    // Blocked storage holds no entry to remove.
  }
}

/**
 * Read a Session's draft before its input source is published to React.
 * @param sessionId - Session-scoped persistence suffix.
 * @returns saved semantic content, or an empty document when storage is absent or invalid.
 */
export function readConversationDraft(sessionId: SessionId): DraftSnapshot {
  const empty: DraftSnapshot = { text: '', references: [] }
  if (typeof localStorage === 'undefined') return empty
  try {
    return savedDraft(`${CONVERSATION_STORE_KEY}.${sessionId}`)
      ?? savedDraft(`${LEGACY_CONVERSATION_STORE_KEY}.${sessionId}`)
      ?? empty
  } catch (_error: unknown) {
    // Unavailable browser storage or malformed JSON has no usable saved draft.
    return empty
  }
}

/**
 * Read the persisted View preference before the Slot store is materialized.
 * @param sessionId - Session-scoped persistence suffix.
 * @returns the preferred View id, or null when storage has no usable value.
 */
export function readConversationViewPreference(sessionId: SessionId): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(`${CONVERSATION_STORE_KEY}.${sessionId}`)
      ?? localStorage.getItem(`${LEGACY_CONVERSATION_STORE_KEY}.${sessionId}`)
    if (raw === null) return null
    const stored: unknown = JSON.parse(raw)
    if (typeof stored !== 'object' || stored === null || !('view' in stored)) return null
    return typeof stored.view === 'string' ? stored.view : null
  } catch {
    return null
  }
}
