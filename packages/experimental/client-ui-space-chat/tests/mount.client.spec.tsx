// @vitest-environment jsdom
/** Sidebar unread badge registration and the read notification that refreshes it. */
import { afterEach, expect, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceChatInjected } from '../src/chat/SpaceChat.tsx'
import { en } from '../src/chat/locales.ts'
import { inject, registerSpaceChat as apply } from '../src/chat/mount.ts'
import { channel, list, ok, port } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

it('shows the unread total beside the sidebar entry and refreshes it when the page reports a read', async () => {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port({ listChannels: () => Promise.resolve(ok(list({ channels: [channel({ unreadCount: 3 })] }))) })
  runtime.remote.provideNamespaces({ chatPage: scripted })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  const snapshot = { signal: new AbortController().signal as AbortSignal | undefined, revision: 1 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => snapshot, getIdentity: () => snapshot.signal, subscribe: () => () => undefined })
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panel.badge': { kind: 'list', scope: 'root' },
  })
  await runtime.mount({ inject: [...inject], apply })
  const badge = runtime.renderSlot('sidebar.panel.badge', { wide: true })
  expect(await badge.view.findByTitle(en['channel.unread'].replace('{count}', '3'))).toBeTruthy()
  const calls = scripted.listChannels.mock.calls.length
  const main = runtime.slots.entries('main')[0]?.inject?.() as Partial<SpaceChatInjected>
  main.onRead?.()
  await badge.view.findByTitle(en['channel.unread'].replace('{count}', '3'))
  expect(scripted.listChannels.mock.calls.length).toBeGreaterThan(calls)
})
