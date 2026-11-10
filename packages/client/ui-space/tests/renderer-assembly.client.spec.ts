// @vitest-environment jsdom
/** Renderer registration as observed through the Space panel's real Client injection. */
import { expect } from 'vitest'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'

import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import '../src/client/SpaceViewSlot.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })

test('the Space panel observes renderer registration and removal through its injected source', async ({ start }) => {
  const client = await start()
  const { slots } = client.ctx
  const entry = slots.entries('main').find(row => row.options.key === 'spaces')
  const hooks = entry?.inject?.().hooks
  if (typeof hooks !== 'object' || hooks === null || !('viewRendererKinds' in hooks)) {
    throw new Error('Space main slot did not inject its renderer source')
  }
  const source = hooks.viewRendererKinds
  if (typeof source !== 'object' || source === null
    || !('getSnapshot' in source) || typeof source.getSnapshot !== 'function') {
    throw new Error('Space main slot did not inject an observable renderer source')
  }

  const removeHost = slots.register({
    name: 'space.database.view', children: { 'space.view': { kind: 'keyed', scope: 'root' } },
  }, (_props: PropsRenderSlots<'space.view'>) => null)
  try {
    expect(source.getSnapshot()).toEqual([])
    const removeRenderer = slots.register({ name: 'space.view', key: 'board' }, () => null)
    try {
      expect(source.getSnapshot()).toEqual(['board'])
    } finally {
      removeRenderer()
    }
    expect(source.getSnapshot()).toEqual([])
  } finally {
    removeHost()
  }
}, 60_000)
