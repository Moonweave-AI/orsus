import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SCREEN_SHORTCUT_ACCELERATOR,
  DEFAULT_SCREEN_STOP_ACCELERATOR,
  SCREEN_ESCAPE_ACCELERATOR,
  ScreenGlobalShortcuts,
  type GlobalShortcutBackend,
} from '../src/global-shortcuts.ts'
import type {
  ScreenSessionStateKind,
  ScreenShortcutMessage,
  ScreenShortcutRegistrationStatus,
} from '../src/host-protocol.ts'

vi.mock('electron', () => ({ globalShortcut: {} }))

function createFakeBackend(options: {
  readonly conflicts?: ReadonlySet<string>
  readonly throwsOn?: ReadonlyMap<string, Error>
} = {}) {
  const callbacks = new Map<string, () => void>()
  const registeredOrder: string[] = []
  const unregisteredOrder: string[] = []
  const conflicts = new Set(options.conflicts ?? [])
  const throwsOn = options.throwsOn ?? new Map<string, Error>()

  const register = vi.fn((accelerator: string, callback: () => void) => {
    const error = throwsOn.get(accelerator)
    if (error !== undefined) throw error
    if (conflicts.has(accelerator)) return false
    callbacks.set(accelerator, callback)
    registeredOrder.push(accelerator)
    return true
  })
  const unregister = vi.fn((accelerator: string) => {
    callbacks.delete(accelerator)
    unregisteredOrder.push(accelerator)
  })
  const isRegistered = vi.fn((accelerator: string) => callbacks.has(accelerator))

  const backend: GlobalShortcutBackend = { register, unregister, isRegistered }

  return {
    backend,
    register,
    unregister,
    isRegistered,
    callbacks,
    conflicts,
    registeredOrder,
    unregisteredOrder,
    trigger(accelerator: string) {
      callbacks.get(accelerator)?.()
    },
  }
}

describe('ScreenGlobalShortcuts', () => {
  it('registers the default Control+Alt+Space toggle shortcut at start and forwards presses', () => {
    const fake = createFakeBackend()
    const shortcuts: ScreenShortcutMessage[] = []
    const statuses: ScreenShortcutRegistrationStatus[] = []
    let clock = 1_700_000_000_000
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      now: () => clock,
      onShortcut: (message) => { shortcuts.push(message) },
      onStatusChange: (status) => { statuses.push(status) },
    })

    const status = manager.start()
    expect(status).toEqual({
      accelerator: DEFAULT_SCREEN_SHORTCUT_ACCELERATOR,
      registered: true,
      conflict: false,
    })
    expect(manager.start()).toEqual(status)
    expect(fake.registeredOrder).toEqual(['Control+Alt+Space'])
    expect(statuses).toEqual([status])

    clock += 250
    fake.trigger('Control+Alt+Space')
    expect(shortcuts).toEqual([{
      type: 'screen.shortcut',
      id: 'toggle-bar',
      accelerator: 'Control+Alt+Space',
      timestamp: 1_700_000_000_250,
    }])
    expect(manager.isEscapeRegistered).toBe(false)
    manager.dispose()
  })

  it('reports a structured conflict without silently registering a fallback accelerator', () => {
    const fake = createFakeBackend({ conflicts: new Set(['Control+Alt+Space']) })
    const statuses: ScreenShortcutRegistrationStatus[] = []
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      onShortcut: vi.fn(),
      onStatusChange: (status) => { statuses.push(status) },
    })

    const status = manager.start()
    expect(status).toEqual({
      accelerator: 'Control+Alt+Space',
      registered: false,
      conflict: true,
      reason: 'shortcut is already registered by another application',
    })
    expect(statuses).toEqual([status])
    expect(fake.registeredOrder).toEqual([])
    expect(fake.callbacks.size).toBe(0)
    expect(fake.register).toHaveBeenCalledTimes(1)
    manager.dispose()
  })

  it('keeps the working shortcut on invalid changes and reserves Escape for stopping', () => {
    const fake = createFakeBackend({
      throwsOn: new Map([['Invalid+Key', new Error('bad accelerator syntax')]]),
    })
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      onShortcut: vi.fn(),
    })

    expect(manager.start()).toEqual({ accelerator: 'Control+Alt+Space', registered: true, conflict: false })

    const thrown = manager.configure('Invalid+Key')
    expect(thrown).toEqual({
      accelerator: 'Invalid+Key',
      registered: false,
      conflict: true,
      reason: 'bad accelerator syntax',
    })
    expect(fake.callbacks.has('Control+Alt+Space')).toBe(true)
    expect(fake.unregisteredOrder).toEqual([])

    const empty = manager.configure('   ')
    expect(empty).toEqual({
      accelerator: '',
      registered: false,
      conflict: true,
      reason: 'accelerator must not be empty',
    })
    expect(manager.configure('Esc')).toMatchObject({ registered: false, conflict: true })
    expect(manager.configure('Escape')).toMatchObject({ registered: false, conflict: true })
    expect([...fake.callbacks.keys()]).toEqual(['Control+Alt+Space'])
    manager.dispose()
    expect(fake.callbacks.size).toBe(0)
  })

  it('reconfigures the toggle accelerator at runtime cleanly', () => {
    const fake = createFakeBackend()
    const shortcuts: ScreenShortcutMessage[] = []
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      now: () => 42,
      onShortcut: (message) => { shortcuts.push(message) },
    })

    manager.start()
    const updated = manager.configure('CommandOrControl+Shift+Space')
    expect(updated).toEqual({
      accelerator: 'CommandOrControl+Shift+Space',
      registered: true,
      conflict: false,
    })
    expect(fake.callbacks.has('Control+Alt+Space')).toBe(false)
    expect(fake.callbacks.has('CommandOrControl+Shift+Space')).toBe(true)

    fake.trigger('CommandOrControl+Shift+Space')
    expect(shortcuts).toEqual([{
      type: 'screen.shortcut',
      id: 'toggle-bar',
      accelerator: 'CommandOrControl+Shift+Space',
      timestamp: 42,
    }])
    manager.dispose()
  })

  it('releases the toggle shortcut while full-screen use is switched off and registers it again afterwards', () => {
    const fake = createFakeBackend()
    const manager = new ScreenGlobalShortcuts({ backend: fake.backend, onShortcut: vi.fn() })
    manager.start()
    expect(manager.disable()).toEqual({ accelerator: DEFAULT_SCREEN_SHORTCUT_ACCELERATOR, registered: false, conflict: false })
    expect(fake.callbacks.has(DEFAULT_SCREEN_SHORTCUT_ACCELERATOR)).toBe(false)
    expect(manager.configure(DEFAULT_SCREEN_SHORTCUT_ACCELERATOR).registered).toBe(true)
    expect(fake.callbacks.has(DEFAULT_SCREEN_SHORTCUT_ACCELERATOR)).toBe(true)
  })

  it('registers Escape ONLY in working state and immediately unregisters it in every other state', () => {
    const fake = createFakeBackend()
    const shortcuts: ScreenShortcutMessage[] = []
    let now = 100
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      now: () => ++now,
      onShortcut: (message) => { shortcuts.push(message) },
    })
    manager.start()

    const nonWorkingStates: readonly ScreenSessionStateKind[] = [
      'idle',
      'ready',
      'teaching',
      'paused',
      'review',
      'finished',
    ]

    for (const state of nonWorkingStates) {
      expect(manager.updateScreenState(state)).toBe(false)
      expect(manager.isEscapeRegistered).toBe(false)
      expect(fake.callbacks.has(SCREEN_ESCAPE_ACCELERATOR)).toBe(false)
    }

    expect(manager.updateScreenState('working')).toBe(true)
    expect(manager.isEscapeRegistered).toBe(true)
    expect(fake.callbacks.has(SCREEN_ESCAPE_ACCELERATOR)).toBe(true)

    // Repeated working transition does not double-register Escape.
    const callsBefore = fake.register.mock.calls.length
    expect(manager.updateScreenState('working')).toBe(true)
    expect(fake.register.mock.calls.length).toBe(callsBefore)

    const escapeCallback = fake.callbacks.get(SCREEN_ESCAPE_ACCELERATOR)!
    escapeCallback()
    expect(shortcuts).toEqual([{
      type: 'screen.shortcut',
      id: 'escape',
      accelerator: 'Escape',
      timestamp: 101,
    }])

    for (const nextState of nonWorkingStates) {
      expect(manager.updateScreenState('working')).toBe(true)
      expect(fake.callbacks.has(SCREEN_ESCAPE_ACCELERATOR)).toBe(true)
      expect(manager.updateScreenState(nextState)).toBe(false)
      expect(manager.isEscapeRegistered).toBe(false)
      expect(fake.callbacks.has(SCREEN_ESCAPE_ACCELERATOR)).toBe(false)
    }

    // A stale OS callback firing after Escape was unregistered must not forward.
    escapeCallback()
    expect(shortcuts).toHaveLength(1)
    manager.dispose()
  })

  it('registers the configurable global stop accelerator across all running states, reports conflicts, and unregisters when finished or idle', () => {
    const fake = createFakeBackend({ conflicts: new Set(['CommandOrControl+Alt+S']) })
    const stopStatuses: ScreenShortcutRegistrationStatus[] = []
    let stops = 0
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      onShortcut: vi.fn(),
      onStopShortcut: () => { stops += 1 },
      onStopStatusChange: (status) => { stopStatuses.push(status) },
    })
    manager.start()
    expect(manager.isStopRegistered).toBe(false)
    expect(fake.callbacks.has(DEFAULT_SCREEN_STOP_ACCELERATOR)).toBe(false)

    for (const running of ['working', 'paused', 'review', 'teaching'] as const) {
      manager.updateScreenState(running)
      expect(manager.isStopRegistered).toBe(true)
      expect(fake.callbacks.has(DEFAULT_SCREEN_STOP_ACCELERATOR)).toBe(true)
      fake.trigger(DEFAULT_SCREEN_STOP_ACCELERATOR)
    }
    expect(stops).toBe(4)

    // Conflicting runtime stop reconfiguration reports conflict without silently falling back to another key.
    const conflict = manager.configureStop('CommandOrControl+Alt+S')
    expect(conflict).toEqual({
      accelerator: 'CommandOrControl+Alt+S',
      registered: false,
      conflict: true,
      reason: 'shortcut is already registered by another application',
    })
    expect(stopStatuses.at(-1)).toEqual(conflict)

    // Valid runtime stop reconfiguration replaces the binding while running.
    const custom = manager.configureStop('CommandOrControl+Shift+Period')
    expect(custom).toEqual({
      accelerator: 'CommandOrControl+Shift+Period',
      registered: true,
      conflict: false,
    })
    expect(fake.callbacks.has(DEFAULT_SCREEN_STOP_ACCELERATOR)).toBe(false)
    expect(fake.callbacks.has('CommandOrControl+Shift+Period')).toBe(true)
    fake.trigger('CommandOrControl+Shift+Period')
    expect(stops).toBe(5)

    // Non-running states immediately unregister the global stop shortcut.
    for (const nonRunning of ['finished', 'ready', 'idle'] as const) {
      manager.updateScreenState('working')
      expect(manager.isStopRegistered).toBe(true)
      manager.updateScreenState(nonRunning)
      expect(manager.isStopRegistered).toBe(false)
      expect(fake.callbacks.has('CommandOrControl+Shift+Period')).toBe(false)
    }
    manager.dispose()
  })

  it('unregisters all shortcuts on dispose and ignores subsequent operations', () => {
    const fake = createFakeBackend()
    const shortcuts: ScreenShortcutMessage[] = []
    const onStopShortcut = vi.fn()
    const manager = new ScreenGlobalShortcuts({
      backend: fake.backend,
      onShortcut: (message) => { shortcuts.push(message) },
      onStopShortcut,
    })
    manager.start()
    manager.updateScreenState('working')
    expect(fake.callbacks.size).toBe(3)

    const toggleCallback = fake.callbacks.get('Control+Alt+Space')!
    const escapeCallback = fake.callbacks.get('Escape')!
    const stopCallback = fake.callbacks.get(DEFAULT_SCREEN_STOP_ACCELERATOR)!

    manager.dispose()
    manager.dispose()
    expect(fake.callbacks.size).toBe(0)
    expect(manager.isEscapeRegistered).toBe(false)
    expect(manager.isStopRegistered).toBe(false)

    // Stale callbacks after dispose are dropped.
    toggleCallback()
    escapeCallback()
    stopCallback()
    expect(shortcuts).toHaveLength(0)
    expect(onStopShortcut).not.toHaveBeenCalled()

    // Post-dispose state updates and configure do not re-register shortcuts.
    expect(manager.updateScreenState('working')).toBe(false)
    expect(manager.configure('Control+Alt+Space').registered).toBe(false)
    expect(manager.configureStop('CommandOrControl+Alt+Period').registered).toBe(false)
    expect(fake.callbacks.size).toBe(0)
  })
})
