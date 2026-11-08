// @vitest-environment jsdom
/** Feed navigation follows the shipped bundle roster and production Client Loader. */
import { expect } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'

const SELF = '@moonweaveai/dsh-client-ui-feed'
const test = createClientTest({ roster: webApp.closure([SELF]) })

test('publishes one Plugins card through boot and reload, retains the Feed address, and removes both on unload', async ({ start }) => {
  const client = await start()
  const cards = () => client.ctx.slots.entries('plugins.item').filter(entry => entry.options.id === 'feed')
  const panels = () => client.ctx.slots.entries('main').filter(entry => entry.options.key === 'feed')
  expect(cards()).toHaveLength(1)
  expect(panels()).toHaveLength(1)
  expect(client.ctx.slots.entries('sidebar.panellist').some(entry => entry.options.id === 'feed')).toBe(false)
  client.ctx.layout.selectPanel('feed' as MainPanelId)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('feed')
  await client.reload(SELF)
  expect(cards()).toHaveLength(1)
  expect(panels()).toHaveLength(1)
  await client.unload(SELF)
  expect(cards()).toHaveLength(0)
  expect(panels()).toHaveLength(0)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 60_000)
