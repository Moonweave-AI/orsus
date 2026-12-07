// @vitest-environment jsdom
/** Renderer registration as observed through the Space panel's real Client injection. */
import { expect } from 'vitest'
import type {} from '@moonweaveai/cantilune-client-ui-layout/client'

import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type { PropsRenderSlots } from '@moonweaveai/cantilune-client-ui-slots'
import { createClientTest, webApp } from '@moonweaveai/cantilune-client-test-runtime/src/assembly/index.ts'
import '../src/client/SpaceViewSlot.ts'
import { getHookSnapshot } from './space-injection.client.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/cantilune-client-ui-space']) })

test('the Space panel observes renderer registration and removal through its injected source', async ({ start }) => {
  const client = await start()
  const { slots } = client.ctx
  const entry = slots.entries('main').find(row => row.options.key === 'spaces')
  const hooks = entry?.inject?.().hooks
  const rendererKinds = getHookSnapshot(hooks, 'viewRendererKinds')

  const removeHost = slots.register({
    name: 'space.database.view', children: { 'space.view': { kind: 'keyed', scope: 'root' } },
  }, (_props: PropsRenderSlots<'space.view'>) => null)
  try {
    expect(rendererKinds()).toEqual([])
    const removeRenderer = slots.register({ name: 'space.view', key: 'board' }, () => null)
    try {
      expect(rendererKinds()).toEqual(['board'])
    } finally {
      removeRenderer()
    }
    expect(rendererKinds()).toEqual([])
  } finally {
    removeHost()
  }
}, 60_000)
