/** Locate the opening controls of the sidebar's rows, beside which each row keeps its action buttons. */

const CONTROLS = '[data-row-key] > [role="button"], [class*="searchResultRow"] > [role="button"]'

/**
 * List the control of every Workspace, Session, and search-result row in document order.
 * @param root - subtree to search; the document by default.
 * @returns the matching controls.
 */
export function rowControls(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)]
}

/**
 * Find the only row's control.
 * @returns the control; throws when there is not exactly one row.
 */
export function rowControl(): HTMLElement {
  const [control, ...others] = rowControls()
  if (control === undefined || others.length > 0) throw new Error(`expected one row, found ${String(rowControls().length)}`)
  return control
}

/**
 * Find the only row's container, which carries the drag behavior and the row's state classes.
 * @returns the element around the control and its action buttons.
 */
export function rowContainer(): HTMLElement {
  return rowControl().parentElement as HTMLElement
}
