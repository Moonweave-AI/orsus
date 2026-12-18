/** Engine status shared by the authorized views of one knowledge plugin. */

import { createContext } from 'react'
import type { MemoryExplorerEngineStatus } from '../../../types.ts'
import type { KnowledgePort } from '../../port.ts'

type Read = ReturnType<KnowledgePort['getEngineStatus']>

interface Entry {
  readonly port: KnowledgePort
  readonly lease: AbortSignal
  readonly controller: AbortController
  pending?: Read | undefined
  status?: MemoryExplorerEngineStatus | undefined
}

/**
 * Retain one member's last confirmed status and join concurrent reads across view changes.
 * @returns A reader owned and released by the knowledge plugin.
 */
export function createEngineReads(): {
  peek(port: KnowledgePort, lease: AbortSignal): MemoryExplorerEngineStatus | undefined
  load(port: KnowledgePort, lease: AbortSignal): Read
  publish(port: KnowledgePort, lease: AbortSignal, status: MemoryExplorerEngineStatus): void
  reset(): void
} {
  let current: Entry | undefined

  function reset(): void {
    const old = current
    current = undefined
    old?.lease.removeEventListener('abort', reset)
    old?.controller.abort()
  }

  function entry(port: KnowledgePort, lease: AbortSignal): Entry | undefined {
    if (lease.aborted || current?.lease !== lease || current.port !== port) return undefined
    return current
  }

  function acquire(port: KnowledgePort, lease: AbortSignal): Entry {
    lease.throwIfAborted()
    const existing = entry(port, lease)
    if (existing !== undefined) return existing
    reset()
    current = { port, lease, controller: new AbortController() }
    lease.addEventListener('abort', reset, { once: true })
    return current
  }

  async function load(port: KnowledgePort, lease: AbortSignal): Read {
    const owner = acquire(port, lease)
    if (owner.pending !== undefined) return owner.pending
    const signal = owner.controller.signal
    const request = port.getEngineStatus({}, signal).then((result) => {
      signal.throwIfAborted()
      if (owner.pending !== request) {
        if (owner.status !== undefined) return { ok: true as const, value: owner.status }
        throw new DOMException('Superseded engine status', 'AbortError')
      }
      if (result.ok) owner.status = result.value
      else owner.status = undefined
      return result
    }).finally(() => {
      if (owner.pending === request) owner.pending = undefined
    })
    owner.pending = request
    return request
  }

  function publish(port: KnowledgePort, lease: AbortSignal, status: MemoryExplorerEngineStatus): void {
    const owner = acquire(port, lease)
    owner.pending = undefined
    owner.status = status
  }

  return {
    peek: (port: KnowledgePort, lease: AbortSignal) => entry(port, lease)?.status,
    load,
    publish,
    reset,
  }
}

/** Standalone views without a plugin keep their original per-view cancellation. */
export const EngineReadsContext = createContext<ReturnType<typeof createEngineReads> | undefined>(undefined)
