/**
 * Count of the panels standing beside the page, kept on the document body.
 * @module @moonweaveai/orsus-client-ui-sidebar-right/client/hold-beside
 */

/**
 * Count one more panel standing beside the page on the body itself; several can stay mounted.
 * @param body - document body that carries the `data-sidebar-right-beside` count.
 * @returns releases this panel's count, removing the attribute when none is left.
 */
export function holdBeside(body: HTMLElement): () => void {
  const change = (by: number): void => {
    const count = Number(body.getAttribute('data-sidebar-right-beside') ?? 0) + by
    if (count > 0) body.setAttribute('data-sidebar-right-beside', String(count))
    else body.removeAttribute('data-sidebar-right-beside')
  }
  change(1)
  return () => { change(-1) }
}
