/** Turn-level chip naming how many memories were recalled for the Turn's prompt. */

import { useCallback, useSyncExternalStore } from 'react'
import type { InjectFace, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type { MemoryRowInjected } from '../toolviews/memory-row.tsx'
import { MemoryChip } from './MemoryChip.tsx'

/** Full props of the recalled-memory turn-tail entry. */
export type RecalledMemoryTailProps = PropsRuntime<'conversation.chat.turnTail'> & InjectFace<MemoryRowInjected>

/**
 * Count the memories recalled in one Turn and offer them as one chip.
 * @param props - Turn owner props, the Chat snapshot hook, the memory translator, and Memory Studio navigation.
 * @returns the chip, or null when the Turn recalled nothing.
 */
export function RecalledMemoryTail({ turn, useChat, tm, openMemory }: RecalledMemoryTailProps) {
  // Context Nodes have no visible row, so the Turn's visible key list omits them; the per-kind source includes them.
  const source = useChat(snapshot => snapshot.nodes.turnDataSource(turn.turn, 'context'))
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  const contexts = useSyncExternalStore(subscribe, () => source.getSnapshot())
  const count = contexts.reduce((total, data) => total + (data.recalledMemories ?? 0), 0)
  if (count === 0 || openMemory === undefined) return null
  return <MemoryChip model={{ kind: 'recall', count, factIds: [] }} tm={tm} onOpen={openMemory} />
}
