/** Fixed, page-scoped navigation sequences for installed sidebar destinations. */
import type { ShortcutCommandId, Shortcuts } from '@moonweaveai/dsh-client-shortcuts/client'
import type { ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { SidebarPanelMetadata } from './contract/slots.ts'

const SECOND_KEY_PANEL = new Map([
  ['KeyH', 'home'], ['KeyI', 'inbox'], ['KeyP', 'planner'], ['KeyC', 'space-chat'],
  ['KeyO', 'org-chart'], ['KeyM', 'org-residents'], ['KeyW', 'workforce'], ['KeyT', 'teams'],
  ['KeyG', 'goals'], ['KeyA', 'schedules'], ['KeyS', 'signals'], ['KeyD', 'dashboards'], ['KeyL', 'plugins'],
])
const JUMP_PREFIX = 'KeyG'
const INTERKEY_MS = 1200

/**
 * Bind navigation sequences to the live panel catalog.
 * @param panels - Current sidebar registrations and their locale-resolved labels.
 * @param shortcuts - Fixed-action catalog and arbitrated keyboard input.
 * @param select - Select a currently registered panel.
 * @returns Disposer for the keyboard listener and catalog rows.
 */
export function installJumpShortcuts(
  panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>,
  shortcuts: Pick<Shortcuts, 'registerFixed' | 'observeFixedInput'>,
  select: (id: SidebarPanelMetadata['id']) => void,
): () => void {
  const entries = new Map<SidebarPanelMetadata['id'], () => void>()
  const sync = (): void => {
    const current = panels.getSnapshot()
    for (const [id, dispose] of entries) {
      if (current.some(panel => panel.id === id)) continue
      dispose()
      entries.delete(id)
    }
    for (const [code, target] of SECOND_KEY_PANEL) {
      const panel = current.find(candidate => candidate.id === target)
      if (panel === undefined || entries.has(panel.id)) continue
      entries.set(panel.id, shortcuts.registerFixed({
        id: `sidebar.jump.${panel.id}` as ShortcutCommandId,
        label: () => panels.getSnapshot().find(candidate => candidate.id === panel.id)?.label ?? panel.label,
        keys: ['g', code.slice(3).toLowerCase()],
        bindings: code === JUMP_PREFIX ? [{ code, modifiers: [] }] : [
          { code: JUMP_PREFIX, modifiers: [] }, { code, modifiers: [] },
        ],
        group: 'application',
      }))
    }
  }
  sync()
  const offPanels = panels.subscribe(sync)
  let prefixAt: number | undefined
  const offInput = shortcuts.observeFixedInput((input) => {
    if (input.type === 'reset') {
      prefixAt = undefined
      return
    }
    const { gesture, context } = input
    if (gesture.repeat) return
    if (gesture.composing || gesture.defaultPrevented || gesture.alt || gesture.shift || gesture.meta || gesture.control
      || context.region !== 'page' || (context.modal !== null && context.modal !== 'sidebar-drawer')) {
      prefixAt = undefined
      return
    }
    const current = performance.now()
    if (prefixAt !== undefined && current - prefixAt < INTERKEY_MS) {
      prefixAt = undefined
      const target = SECOND_KEY_PANEL.get(gesture.code)
      const panel = panels.getSnapshot().find(candidate => candidate.id === target)
      if (panel !== undefined) {
        input.consume()
        select(panel.id)
      }
    } else {
      prefixAt = gesture.code === JUMP_PREFIX ? current : undefined
    }
  })
  return () => {
    offInput()
    offPanels()
    for (const dispose of entries.values()) dispose()
  }
}
