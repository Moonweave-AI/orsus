import { describe, expect, it, vi } from 'vitest'
import {
  bindingIssue,
  COMPUTER_DOCK_SHORTCUT_DEFAULTS,
  COMPUTER_DOCK_SHORTCUT_IDS,
  normalizeBinding,
  parseShortcutDefinitions,
  presentBinding,
} from '../src/protocol.ts'
import type { ShortcutCommandId, ShortcutPlatform, ShortcutRuntime } from '../src/protocol.ts'
import { ShortcutRegistry } from '../src/client/registry.ts'
import type { ShortcutGesture } from '../src/client/types.ts'

const PAGE_CONTEXT = { region: 'page', modal: null, target: null } as const

describe('computer dock and desk switch shortcuts', () => {
  it('validates all computer dock and desk defaults across desktop and web profiles', () => {
    const definitions = [
      { id: COMPUTER_DOCK_SHORTCUT_IDS.toggle, defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.toggle },
      { id: COMPUTER_DOCK_SHORTCUT_IDS.previousDesk, defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.previousDesk },
      { id: COMPUTER_DOCK_SHORTCUT_IDS.nextDesk, defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.nextDesk },
    ]
    expect(parseShortcutDefinitions(definitions)).toEqual(definitions)

    for (const runtime of ['desktop', 'web'] as const satisfies readonly ShortcutRuntime[]) {
      for (const platform of ['macos', 'windows', 'linux'] as const satisfies readonly ShortcutPlatform[]) {
        const profile = `${runtime}:${platform}` as const
        for (const def of definitions) {
          const binding = def.defaults[profile]
          expect(binding, `${def.id} on ${profile}`).toBeDefined()
          const normalized = normalizeBinding(binding!, platform)
          expect(bindingIssue(normalized, runtime, platform), `${def.id} issue on ${profile}`).toBeNull()
        }
      }
    }
  })

  it('uses PageUp/PageDown on Linux to avoid X11/GNOME Ctrl+Alt+Arrow workspace switching', () => {
    expect(COMPUTER_DOCK_SHORTCUT_DEFAULTS.previousDesk['desktop:linux']).toEqual({
      code: 'PageUp',
      modifiers: ['control', 'alt'],
    })
    expect(COMPUTER_DOCK_SHORTCUT_DEFAULTS.nextDesk['desktop:linux']).toEqual({
      code: 'PageDown',
      modifiers: ['control', 'alt'],
    })
    expect(
      bindingIssue(normalizeBinding({ code: 'ArrowLeft', modifiers: ['control', 'alt'] }, 'linux'), 'desktop', 'linux'),
    ).toBe('reserved')
    expect(
      presentBinding(normalizeBinding({ code: 'PageUp', modifiers: ['control', 'alt'] }, 'linux'), 'linux'),
    ).toEqual({
      keys: ['Ctrl', 'Alt', 'PgUp'],
      aria: 'Control+Alt+PageUp',
    })
    expect(
      presentBinding(normalizeBinding({ code: 'PageDown', modifiers: ['control', 'alt'] }, 'linux'), 'linux'),
    ).toEqual({
      keys: ['Ctrl', 'Alt', 'PgDn'],
      aria: 'Control+Alt+PageDown',
    })
  })

  it('presents macOS keycaps for Mod+Shift+Backslash and Control+Alt+Arrow', () => {
    expect(
      presentBinding(normalizeBinding(COMPUTER_DOCK_SHORTCUT_DEFAULTS.toggle['desktop:macos']!, 'macos'), 'macos'),
    ).toEqual({
      keys: ['⇧', '⌘', '\\'],
      aria: 'Shift+Meta+\\',
    })
    expect(
      presentBinding(
        normalizeBinding(COMPUTER_DOCK_SHORTCUT_DEFAULTS.previousDesk['desktop:macos']!, 'macos'),
        'macos',
      ),
    ).toEqual({
      keys: ['⌃', '⌥', '←'],
      aria: 'Control+Alt+ArrowLeft',
    })
    expect(
      presentBinding(
        normalizeBinding(COMPUTER_DOCK_SHORTCUT_DEFAULTS.nextDesk['desktop:macos']!, 'macos'),
        'macos',
      ),
    ).toEqual({
      keys: ['⌃', '⌥', '→'],
      aria: 'Control+Alt+ArrowRight',
    })
  })

  it('dispatches dock toggle and desk switches without clashing with primary Backslash, K, or J', () => {
    const registry = new ShortcutRegistry('desktop', 'macos')
    const toggle = vi.fn()
    const previous = vi.fn()
    const next = vi.fn()
    const other = vi.fn()

    registry.register({
      id: 'sidebar.left.toggle' as ShortcutCommandId,
      label: () => 'Toggle sidebar',
      aliases: [],
      defaults: { 'desktop:macos': { code: 'Backslash', modifiers: ['primary'] } },
      regions: ['page', 'editable'],
      modals: [],
      resolve: () => ({ status: 'handled', run: other }),
    })
    registry.register({
      id: 'palette.open' as ShortcutCommandId,
      label: () => 'Palette',
      aliases: [],
      defaults: { 'desktop:macos': { code: 'KeyK', modifiers: ['primary'] } },
      regions: ['page', 'editable'],
      modals: [],
      resolve: () => ({ status: 'handled', run: other }),
    })
    registry.register({
      id: 'assistant.open' as ShortcutCommandId,
      label: () => 'Assistant',
      aliases: [],
      defaults: { 'desktop:macos': { code: 'KeyJ', modifiers: ['primary'] } },
      regions: ['page', 'editable'],
      modals: [],
      resolve: () => ({ status: 'handled', run: other }),
    })

    registry.register({
      id: COMPUTER_DOCK_SHORTCUT_IDS.toggle,
      label: () => 'Toggle computer dock',
      aliases: ['dock'],
      defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.toggle,
      regions: ['page', 'editable'],
      modals: [],
      resolve: () => ({ status: 'handled', run: toggle }),
    })
    registry.register({
      id: COMPUTER_DOCK_SHORTCUT_IDS.previousDesk,
      label: () => 'Previous desk',
      aliases: ['desk'],
      defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.previousDesk,
      regions: ['page'],
      modals: [],
      resolve: () => ({ status: 'handled', run: previous }),
    })
    registry.register({
      id: COMPUTER_DOCK_SHORTCUT_IDS.nextDesk,
      label: () => 'Next desk',
      aliases: ['desk'],
      defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.nextDesk,
      regions: ['page'],
      modals: [],
      resolve: () => ({ status: 'handled', run: next }),
    })

    const baseGesture: ShortcutGesture = {
      code: 'Backslash',
      control: false,
      alt: false,
      shift: true,
      meta: true,
      repeat: false,
      composing: false,
      defaultPrevented: false,
    }

    const consume = vi.fn()
    expect(registry.dispatch(baseGesture, PAGE_CONTEXT, consume)).toEqual({
      status: 'handled',
      commandId: COMPUTER_DOCK_SHORTCUT_IDS.toggle,
    })
    expect(toggle).toHaveBeenCalledOnce()

    // IME composition must always pass through untouched.
    expect(registry.dispatch({ ...baseGesture, composing: true }, PAGE_CONTEXT, consume)).toEqual({
      status: 'pass',
    })
    expect(toggle).toHaveBeenCalledOnce()

    expect(
      registry.dispatch(
        { ...baseGesture, code: 'ArrowLeft', control: true, alt: true, shift: false, meta: false },
        PAGE_CONTEXT,
        consume,
      ),
    ).toEqual({
      status: 'handled',
      commandId: COMPUTER_DOCK_SHORTCUT_IDS.previousDesk,
    })
    expect(previous).toHaveBeenCalledOnce()

    expect(
      registry.dispatch(
        { ...baseGesture, code: 'ArrowRight', control: true, alt: true, shift: false, meta: false },
        PAGE_CONTEXT,
        consume,
      ),
    ).toEqual({
      status: 'handled',
      commandId: COMPUTER_DOCK_SHORTCUT_IDS.nextDesk,
    })
    expect(next).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
  })
})
