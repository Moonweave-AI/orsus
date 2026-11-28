/** Navigation shortcuts only act on current, eligible panel registrations. */
import type { ShortcutContext, ShortcutFixedCommand, ShortcutFixedInput, ShortcutGesture } from '@moonweaveai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { expect, it, vi } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { installJumpShortcuts } from '../src/client/jump-shortcuts.ts'

it('publishes available sequences and navigates only when both page keys arrive in order', () => {
  const home = { id: 'home' as MainPanelId, label: 'Home', order: 1 }
  const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([home])
  const select = vi.fn()
  const disposeRow = vi.fn()
  const stopInput = vi.fn()
  const registerFixed = vi.fn((_command: ShortcutFixedCommand) => disposeRow)
  let listener: (input: ShortcutFixedInput) => void = () => {}
  const off = installJumpShortcuts(panels, {
    registerFixed,
    observeFixedInput: (input) => { listener = input; return stopInput },
  }, select)
  expect(registerFixed.mock.calls[0]?.[0]).toMatchObject({ id: 'sidebar.jump.home', keys: ['g', 'h'] })
  expect(registerFixed.mock.calls[0]?.[0].label()).toBe('Home')
  panels.set([{ ...home, label: '首页' }])
  expect(registerFixed.mock.calls[0]?.[0].label()).toBe('首页')
  const now = vi.spyOn(performance, 'now').mockReturnValue(100)
  const consume = vi.fn()
  const key = (code: string, context: Partial<ShortcutContext> = {}, gesture: Partial<ShortcutGesture> = {}): void => {
    listener({ type: 'keydown', context: { region: 'page', modal: null, target: null, ...context }, consume,
      gesture: {
        code, control: false, alt: false, shift: false, meta: false, repeat: false, composing: false, defaultPrevented: false, ...gesture,
      },
    })
  }
  key('KeyH')
  key('KeyG', { region: 'editable' })
  key('KeyH')
  key('KeyG', { modal: 'command-palette' })
  key('KeyH')
  key('KeyG', {}, { repeat: true })
  key('KeyH')
  key('KeyG')
  listener({ type: 'reset' })
  key('KeyH')
  key('KeyG')
  now.mockReturnValue(1301)
  key('KeyH')
  expect(select).not.toHaveBeenCalled()
  key('KeyG')
  key('KeyH')
  expect(consume).toHaveBeenCalledOnce()
  expect(select).toHaveBeenCalledExactlyOnceWith(home.id)
  panels.set([])
  expect(disposeRow).toHaveBeenCalledOnce()
  key('KeyG')
  key('KeyH')
  expect(select).toHaveBeenCalledOnce()
  panels.set([home])
  off()
  expect(stopInput).toHaveBeenCalledOnce()
  expect(disposeRow).toHaveBeenCalledTimes(2)
  now.mockRestore()
})

it('registers the prefix key as its own second key with one binding, and offers no Signals sequence', () => {
  const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([
    { id: 'goals' as MainPanelId, label: 'Goals', order: 1 }, { id: 'signals' as MainPanelId, label: 'Signals', order: 2 },
  ])
  const registerFixed = vi.fn((_command: ShortcutFixedCommand) => () => {})
  const off = installJumpShortcuts(panels, { registerFixed, observeFixedInput: () => () => {} }, vi.fn())
  expect(registerFixed.mock.calls.map(([command]) => [command.id, command.keys, command.bindings])).toEqual([
    ['sidebar.jump.goals', ['g', 'g'], [{ code: 'KeyG', modifiers: [] }]],
  ])
  panels.set([])
  // A catalog reader that still holds the row keeps its last name.
  expect(registerFixed.mock.calls[0]?.[0].label()).toBe('Goals')
  off()
})

it('reaches the Customize page by its own id, or by the plugin panel until it is registered', () => {
  const plugins = { id: 'plugins' as MainPanelId, label: 'Plugins', order: 1 }
  const customize = { id: 'customize' as MainPanelId, label: 'Customize', order: 2 }
  const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([plugins])
  const registerFixed = vi.fn((_command: ShortcutFixedCommand) => vi.fn())
  const off = installJumpShortcuts(panels, { registerFixed, observeFixedInput: () => () => {} }, vi.fn())
  expect(registerFixed.mock.calls.map(([command]) => command.id)).toEqual(['sidebar.jump.plugins'])
  const dispose = registerFixed.mock.results[0]?.value as ReturnType<typeof vi.fn>
  panels.set([plugins, customize])
  expect(dispose).toHaveBeenCalledOnce()
  expect(registerFixed.mock.calls.map(([command]) => command.id)).toEqual(['sidebar.jump.plugins', 'sidebar.jump.customize'])
  off()
})
