/** Single ownership of the right side of the frame: a side peek, a sheet, or a dock. */

/** What currently occupies the right side. */
export type RightPanelKind = 'peek' | 'sheet' | 'dock'

/** Admission of at most one right-side panel. */
export interface IRightPanel {
  /**
   * Read what occupies the right side.
   * @returns the occupying panel's kind, or undefined while the right side is free.
   */
  holder(): RightPanelKind | undefined
  /**
   * Take the right side. The holder is asked to dismiss first; when it refuses,
   * for example with unsaved or in-flight work, nothing changes and the caller
   * must not open. A sheet dismisses by flushing React synchronously, so claim
   * from an event handler or a microtask, not from rendering or an effect.
   * @param kind - the new occupant.
   * @param requestClose - dismisses the new occupant later and reports whether it closed.
   * @returns the release disposer, or undefined when the claim is refused.
   */
  claim(kind: RightPanelKind, requestClose: () => boolean): (() => void) | undefined
}

interface Holder {
  readonly kind: RightPanelKind
  readonly requestClose: () => boolean
}

/** Frame-owned implementation of {@link IRightPanel}. */
export class RightPanelCoordinator implements IRightPanel {
  private current: Holder | undefined
  private dismissing = false

  /** @returns the occupying panel's kind. */
  holder(): RightPanelKind | undefined {
    return this.current?.kind
  }

  /** Ask the holder to leave, then admit the new occupant. */
  claim(kind: RightPanelKind, requestClose: () => boolean): (() => void) | undefined {
    if (this.dismissing) return undefined
    const prior = this.current
    if (prior !== undefined) {
      this.dismissing = true
      try {
        if (!this.ask(prior)) return undefined
      } finally {
        this.dismissing = false
      }
    }
    const holder: Holder = { kind, requestClose }
    this.current = holder
    return () => {
      if (this.current === holder) this.current = undefined
    }
  }

  private ask(holder: Holder): boolean {
    try {
      return holder.requestClose()
    } catch (error: unknown) {
      console.error(`Right panel (${holder.kind}) failed to close`, error)
      return false
    }
  }
}
