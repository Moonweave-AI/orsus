/** Side chat page addresses survive dock restoration independently of their live tab signals. */
import { defineStore, type EngineStoreHandle } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'

interface SideChats {
  pages: Record<string, SessionId>
  /** Stable creation order. Older stores have only the page map. */
  history?: SessionId[]
  latest?: SessionId
}

type SideChatActions = { remember: (state: SideChats, address: string, child: SessionId) => void }

/**
 * Keep child IDs in the parent Session's store. The Session log owns the messages.
 * @returns A store declaration shared by all side chats of a parent.
 */
export function createSideChatStore(): EngineStoreHandle<SideChats, SideChatActions> {
  return defineStore({
    init: (): SideChats => ({ pages: {} }),
    persist: 'orsus.workbench.side-chat.v1',
    actions: {
      remember: (state, address: string, child: SessionId) => {
        state.history ??= [...new Set(Object.values(state.pages))]
        if (!state.history.includes(child)) state.history.push(child)
        state.pages[address] = child
        state.latest = child
      },
    },
  })
}
