/** Keyboard command that moves to the quick-capture field while Home is the open page. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'

/** Id of the quick-capture command in the shortcut catalog. */
export const CAPTURE_COMMAND = 'home.capture' as ShortcutCommandId

/** What the capture row shows about the command, and how often it was asked to take focus. */
export interface CaptureShortcut {
  /** Number of accepted keypresses; a change asks the field to take focus. */
  readonly request: number
  /** Effective keycaps; empty without a binding or a shortcut service. */
  readonly keys: readonly string[]
  readonly aria: string | undefined
}

/** Command owner state before a shortcut service is present. */
export const NO_CAPTURE_SHORTCUT: CaptureShortcut = { request: 0, keys: [], aria: undefined }

/**
 * Register the command once the shortcut and layout services exist.
 * @param ctx - client context that owns the registration.
 * @param panel - main panel the command applies to.
 * @param label - localized command name.
 * @returns the source the capture field reads.
 */
export function registerCaptureShortcut(ctx: ClientContext, panel: MainPanelId, label: () => string): ObservableSnapshot<CaptureShortcut> {
  const source = createSnapshotStore<CaptureShortcut>(NO_CAPTURE_SHORTCUT)
  ctx.inject(['shortcuts', 'layout'], (scope) => {
    const binding = { code: 'Comma', modifiers: ['primary', 'shift'] as ('primary' | 'shift')[] }
    scope.effect(() => scope.shortcuts.register({
      id: CAPTURE_COMMAND, label, aliases: ['quick capture', 'new task'],
      defaults: {
        'desktop:macos': binding, 'desktop:windows': binding, 'desktop:linux': binding,
        'web:macos': binding, 'web:windows': binding, 'web:linux': binding,
      },
      regions: ['page', 'editable'], modals: [],
      resolve: ({ modal }) => modal === null && scope.layout.panelInfo.getSnapshot().activePanelId === panel
        ? { status: 'handled', run: () => { source.set({ ...source.getSnapshot(), request: source.getSnapshot().request + 1 }) } }
        : { status: 'pass' },
    }), 'client-ui-home-inbox: quick capture shortcut')
    scope.effect(() => {
      const publish = (): void => {
        // The command registered above stays listed until this effect is disposed.
        for (const row of scope.shortcuts.catalog.getSnapshot().filter(entry => entry.id === CAPTURE_COMMAND)) {
          source.set({ request: source.getSnapshot().request, keys: row.keys, aria: row.aria })
        }
      }
      publish()
      const off = scope.shortcuts.catalog.subscribe(publish)
      return () => {
        off()
        source.set({ ...NO_CAPTURE_SHORTCUT, request: source.getSnapshot().request })
      }
    }, 'client-ui-home-inbox: quick capture hint')
  })
  return source
}
