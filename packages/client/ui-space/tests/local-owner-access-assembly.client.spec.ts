// @vitest-environment jsdom
/** The mounted Space client opens member access from an optional local owner binding. */
import { expect } from 'vitest'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import type { SpaceLocalOwnerBinding } from '../src/client/member-peer.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })

test('grants member access while a provided local owner binding holds a lease', async ({ start }) => {
  const client = await start()
  const { ctx } = client
  expect(ctx.uiSpaceMemberAccess.getSnapshot().signal).toBeUndefined()
  const lease = new AbortController()
  const listeners = new Set<() => void>()
  const binding: SpaceLocalOwnerBinding = {
    getSnapshot: () => lease.signal.aborted ? undefined : lease.signal,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const unprovide = ctx.provide('spaceLocalOwnerBinding', binding)
  await expect.poll(() => ctx.uiSpaceMemberAccess.getSnapshot().signal?.aborted).toBe(false)
  lease.abort()
  for (const listener of listeners) listener()
  expect(ctx.uiSpaceMemberAccess.getSnapshot().signal).toBeUndefined()
  unprovide()
  await expect.poll(() => listeners.size).toBe(0)
}, 60_000)
