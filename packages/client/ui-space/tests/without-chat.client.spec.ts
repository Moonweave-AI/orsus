// @vitest-environment jsdom
/** The Space plugin in a Client whose chat view is disabled. */
import { expect } from 'vitest'
import { usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({
  roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']).without(['@moonweaveai/orsus-client-ui-chat']),
})

test('registers the Space page and member sign-in without the chat view', async ({ mock, start }) => {
  mock.load({ unary: { 'space/listSpaces': { ok: true, value: { spaces: [] } } } })
  const { ctx } = await start()
  expect(ctx.get('chatNavigation')).toBeUndefined()
  expect(ctx.slots.entries('main').map(entry => entry.options.key)).toContain('spaces')
  expect(ctx.slots.entries('shell.overlay').map(entry => entry.options.id)).toContain('space.member-sign-in')
}, 120_000)
