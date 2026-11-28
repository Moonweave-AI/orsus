// @vitest-environment jsdom
/** Browser registration of the chat main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { InputTriggerSource } from '@moonweaveai/dsh-client-ui-input-trigger/client'
import * as clientEntry from '../src/client/index.ts'
import { SpaceChat, type SpaceChatInjected } from '../src/chat/SpaceChat.tsx'
import { SpaceChatIcon } from '../src/chat/SpaceChatIcon.tsx'
import { en, zh } from '../src/chat/locales.ts'
import { CONTEXT_SOURCE, inject, PANEL_ID, registerSpaceChat as apply } from '../src/chat/mount.ts'
import { port } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false) {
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
  const remoteMount = vi.spyOn(runtime.remote, '$mount')
  if (withEntrypoint) {
    remoteMount.mockImplementation(async () => {
      expect(runtime.slots.entries('main')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount(clientEntry)
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, remoteMount, scripted }
}

describe('chat browser plugin', () => {
  it('mounts the generated contribution before registering the chat panel', async () => {
    const { runtime, handle, remoteMount } = await setup(true)
    expect(clientEntry.inject).toEqual(['remote', 'slots', 'locale'])
    expect(remoteMount).toHaveBeenCalledExactlyOnceWith(generated)
    expect(runtime.slots.entries('main')).toHaveLength(1)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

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

  it('offers work sessions through Workspace navigation only where it is mounted', async () => {
    const { runtime } = await setup()
    const injected = () => runtime.slots.entries('main')[0]?.inject?.() as Partial<SpaceChatInjected>
    expect(injected().startWorkSession).toBeUndefined()
    const startSession = vi.fn()
    runtime.ctx.provide('uiWorkspace', { startSession } as never)
    expect(injected().startWorkSession).toBeUndefined()
    const registerSource = vi.fn((_source: InputTriggerSource) => () => {})
    runtime.ctx.provide('inputTriggers', { registerSource } as never)
    await vi.waitFor(() => { expect(registerSource).toHaveBeenCalledOnce() })
    injected().startWorkSession?.({ prompt: 'quoted frame\n\n', label: 'Chat from Analyst' })
    expect(startSession).toHaveBeenCalledExactlyOnceWith(undefined, { clearPreviousDraft: true, fresh: true, prompt: {
      text: 'Chat from Analyst', references: [{ source: CONTEXT_SOURCE, ref: 'quoted frame\n\n', label: 'Chat from Analyst',
        clipboardText: 'Chat from Analyst', offset: 0, length: 'Chat from Analyst'.length }],
    } })
    const source = registerSource.mock.calls[0]?.[0]
    const codec = source?.codec
    await expect(codec?.serialize('quoted frame\n\n', new AbortController().signal)).resolves.toBe('\nquoted frame\n\n')
    expect(codec?.clipboardText('quoted frame\n\n')).toBe(en['work.contextClipboard'])
    await expect(source?.candidates({} as never, {} as never)).resolves.toEqual([])
    expect(source?.onPick?.({} as never)).toBeUndefined()
  })

  it('hands the created Session id to the conversation and opens a linked Session', async () => {
    const { runtime } = await setup()
    const injected = () => runtime.slots.entries('main')[0]?.inject?.() as Partial<SpaceChatInjected>
    expect(injected().openSession).toBeUndefined()
    const startSession = vi.fn()
    const openSession = vi.fn()
    runtime.ctx.provide('uiWorkspace', { startSession, openSession } as never)
    const registerSource = vi.fn((_source: InputTriggerSource) => () => {})
    runtime.ctx.provide('inputTriggers', { registerSource } as never)
    await vi.waitFor(() => { expect(registerSource).toHaveBeenCalledOnce() })
    const onSession = vi.fn()
    injected().startWorkSession?.({ prompt: 'frame', label: 'Chat', onSession })
    const options = startSession.mock.calls[0]?.[1] as { onPrepared: (id: string) => void }
    options.onPrepared('s-7')
    expect(onSession).toHaveBeenCalledWith('s-7')
    injected().openSession?.('s-7')
    expect(openSession).toHaveBeenCalledExactlyOnceWith('s-7')
  })

  it('opens Space setup from the empty state only where Space navigation is mounted', async () => {
    const { runtime } = await setup()
    const injected = () => runtime.slots.entries('main')[0]?.inject?.() as Partial<SpaceChatInjected>
    expect(injected().setupSpace).toBeUndefined()
    const navigate = vi.fn()
    runtime.ctx.provide('uiSpaceNavigateSetup', navigate as never)
    injected().setupSpace?.()
    expect(navigate).toHaveBeenCalledExactlyOnceWith('home')
  })

  it('retains a native run Session through the Session service and refuses without it', async () => {
    const { runtime } = await setup()
    const run = () => runtime.slots.entries('spaceChat.run')[0]?.inject?.() as { retainRun: (id: string, signal: AbortSignal) => unknown }
    const signal = new AbortController().signal
    const retain = vi.fn(() => 'retained')
    let sessions: { retain: typeof retain } | undefined = { retain }
    const lookup = vi.spyOn(runtime.ctx, 'get').mockImplementation((name: string) => name === 'sessions' ? sessions : undefined)
    expect(run().retainRun('session-1', signal)).toBe('retained')
    expect(retain).toHaveBeenCalledExactlyOnceWith('session-1', { source: 'spaceChatRun', signal })
    sessions = undefined
    expect(() => run().retainRun('session-1', signal)).toThrow(en['run.unavailable'])
    lookup.mockRestore()
  })

  it('exposes a New message command that selects the panel and asks the page to open the sheet', async () => {
    const { runtime } = await setup()
    const selectPanel = vi.fn()
    runtime.ctx.provide('layout', { selectPanel } as never)
    const lookup = (): (() => boolean) | undefined => {
      const found: unknown = Reflect.get(runtime.ctx, 'uiNewMessage')
      return typeof found === 'function' ? (found as () => boolean) : undefined
    }
    await vi.waitFor(() => { expect(lookup()).toBeTypeOf('function') })
    const command = lookup()
    const seen = vi.fn()
    const request = (runtime.slots.entries('main')[0]?.inject?.() as Partial<SpaceChatInjected>).newMessage!
    request.events.addEventListener('new', seen)
    expect(command?.()).toBe(true)
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith(PANEL_ID)
    expect(request.pending).toBe(true)
    expect(seen).toHaveBeenCalledOnce()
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
