/** Additive slot below the conversation list of the Messages sidebar. */

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    /** Entries to further message places, below the conversation list. */
    'messages.sidebar.footer': { kind: 'list'; scope: 'root'; owner: { readonly dismissDrawer?: (() => void) | undefined } }
  }
}

export {}
