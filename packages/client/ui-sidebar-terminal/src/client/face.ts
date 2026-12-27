/** Injected terminal commands and keyed observable state. */
import type { WebTerminalId } from '@moonweaveai/orsus-api-terminal-controller/types'
import type { TerminalView, TerminalViewState } from '@moonweaveai/orsus-api-terminal-controller/client'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { SidebarRightOpenTab } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'

/** The terminal's React-free model is resolved by sidebar occurrence. */
export interface TerminalInjected {
  /** @param key - sidebar occurrence key. @returns its terminal commands. */
  readonly view: (key: string) => TerminalView
  readonly keyedHooks: { readonly terminal: (key: string) => HostObservable<TerminalViewState> }
}


/** The terminal screen follows the resolved application theme through a framework hook. */
export interface TerminalBodyInjected extends TerminalInjected {
  readonly hooks: {
    readonly theme: HostObservable<ThemeSnapshot>
    /** Tabs open in any Session. */
    readonly openTabs: HostObservable<readonly SidebarRightOpenTab[]>
  }
  /** Show the terminal tab with this id. */
  readonly focusTerminal: (tabId: TabId) => void
}

declare module '@moonweaveai/orsus-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** An existing Host terminal selected from the Session terminal list. */
    terminal: { terminalId: WebTerminalId } | { shellPath: string } | { input: string }
  }
}
