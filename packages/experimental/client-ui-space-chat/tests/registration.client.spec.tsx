// @vitest-environment jsdom
/** Browser registration of the chat main panel and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply, inject } from '../src/client/index.ts'
import { SpaceChat } from '../src/chat/SpaceChat.tsx'
import { SpaceChatIcon } from '../src/chat/SpaceChatIcon.tsx'
import { en, zh } from '../src/chat/locales.ts'
import { PANEL_ID } from '../src/chat/mount.ts'
import { port } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  runtime.remote.provideNamespaces({ chatPage: scripted })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted }
}

describe('chat browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.chatPage'])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ component: SpaceChat, locale: 'space-chat', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist')
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: SpaceChatIcon })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 9 })
    const entry = sidebar[0]
    const label = (entry?.options as { label?: () => string } | undefined)?.label?.()
    expect(label).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('space-chat')('panel')).toBe(en['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.listChannels).toHaveBeenCalledTimes(1)
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<SpaceChatIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('keeps the English and Chinese dictionaries on one key set with the same placeholders', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const holes = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1] ?? '').sort()
    for (const key of Object.keys(en) as (keyof typeof en)[]) expect(holes(zh[key])).toEqual(holes(en[key]))
  })
})
