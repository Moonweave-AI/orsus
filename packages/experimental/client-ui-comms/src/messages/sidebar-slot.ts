/** Additive slot below the conversation list of the Messages sidebar. */

/** What the Messages sidebar passes to each footer entry. */
export interface MessagesSidebarFooterOwner {
  /** Closes the sidebar where it is a drawer. */
  readonly dismissDrawer?: (() => void) | undefined
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    /** Entries to further message places, below the conversation list. */
    'messages.sidebar.footer': { kind: 'list'; scope: 'root'; owner: MessagesSidebarFooterOwner }
  }
}
