// @vitest-environment jsdom
/** Feed navigation follows the shipped bundle roster and production Client Loader. */
import { expect } from 'vitest'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'
import { createClientTest, webApp } from '@moonweaveai/cantilune-client-test-runtime/src/assembly/index.ts'

const SELF = '@moonweaveai/cantilune-client-ui-feed'
const test = createClientTest({ roster: webApp.closure([SELF]) })

test('retains the Feed panel address through boot and reload, and removes it on unload', async ({ start }) => {
  const client = await start()
  const panels = () => client.ctx.slots.entries('main').filter(entry => entry.options.key === 'feed')
  expect(panels()).toHaveLength(1)
  expect(client.ctx.slots.entries('sidebar.panellist').some(entry => entry.options.id === 'feed')).toBe(false)
  client.ctx.layout.selectPanel('feed' as MainPanelId)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('feed')
  await client.reload(SELF)
  expect(panels()).toHaveLength(1)
  await client.unload(SELF)
  expect(panels()).toHaveLength(0)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 60_000)
