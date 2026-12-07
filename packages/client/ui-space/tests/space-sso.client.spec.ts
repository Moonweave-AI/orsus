/** Connection readiness and disposal before redeeming a returned Space sign-in. */
import type { ConnectionGenerationState } from '@moonweaveai/cantilune-client-connection/client'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { expect, it, vi } from 'vitest'
import { waitForSpaceSsoConnection } from '../src/client/space-sso.ts'

it('releases the readiness observer after the Connection publishes a generation', async () => {
  const store = createSnapshotStore<ReturnType<ConnectionGenerationState['getSnapshot']>>(undefined)
  const stop = vi.fn()
  const generation = { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => {
    const unsubscribe = store.subscribe(listener)
    return () => { stop(); unsubscribe() }
  } }
  const waiting = waitForSpaceSsoConnection(generation, new AbortController().signal)
  expect(stop).not.toHaveBeenCalled()
  store.set({ id: 1, host: { home: '' } })
  await waiting
  expect(stop).toHaveBeenCalledOnce()
})

it('withdraws the readiness observer when the callback receiver is disposed', async () => {
  const stop = vi.fn()
  const lifetime = new AbortController()
  const waiting = waitForSpaceSsoConnection({ getSnapshot: () => undefined, subscribe: () => stop }, lifetime.signal)
  lifetime.abort()
  await expect(waiting).rejects.toBe(lifetime.signal.reason)
  expect(stop).toHaveBeenCalledOnce()
})
