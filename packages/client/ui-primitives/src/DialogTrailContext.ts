/** Navigation support supplied by the application frame to its portaled dialogs. */
import { createContext, type ReactNode } from 'react'

/** Application history operations used while a dialog is mounted. */
export interface DialogTrail {
  /**
   * Add an open dialog to the current page's navigation path.
   * @param id - mounted dialog identity.
   * @param title - localized visible heading.
   * @param dismiss - invoke the owner's close command and report whether the dialog actually closed.
   * @param parentId - containing dialog, including across React portals.
   * @returns a disposer that removes this dialog when it closes.
   */
  register(id: string, title: string, dismiss: () => boolean, parentId?: string): () => void
  /**
   * Update the visible heading without changing the dialog's position in history.
   * @param id - mounted dialog identity.
   * @param title - current localized heading.
   */
  rename(id: string, title: string): void
  /**
   * Render the active path inside the foreground dialog, with its heading when supplied.
   * @param id - dialog requesting the controls.
   * @param heading - visible dialog heading to place at the end of the path.
   * @returns the application's navigation path, or the supplied heading when this dialog is outside it.
   */
  renderTrail(id?: string, heading?: ReactNode): ReactNode
}

/** Optional application breadcrumb integration for the shared Modal and Sheet components. */
export const DialogTrailContext = createContext<DialogTrail | undefined>(undefined)
