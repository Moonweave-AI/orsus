/**
 * What pages and the right-panel chrome put inside the frame, written as attributes on the frame's own elements:
 * a `:has()` on the frame or a column would be re-checked for every DOM change on the page.
 */

/** Content that decides a mark; only changes that bring, take, or re-attribute one of these are read. */
const FEATURES = '[data-page-panel-toggle], [data-shell-hide-trail], [data-shell-hide-bottom], [data-page-bar-wraps], [data-sidebar-right-chrome]'
/** Regions whose every change counts. */
const WATCHED = '[data-sidebar-right-chrome], [data-page-panel-seat]'
const CHROME_LEADING = '[data-sidebar-right-chrome] [data-sidebar-right-chrome-leading]'

function matters(record: MutationRecord): boolean {
  if (record.type === 'attributes' && record.attributeName !== 'data-compact') return true
  const target = record.target instanceof Element ? record.target : record.target.parentElement
  // An attribute or a text change counts only inside a watched region.
  if (target !== null && target.closest(WATCHED) !== null) return true
  return [...record.addedNodes, ...record.removedNodes].some(node =>
    node instanceof Element && (node.matches(FEATURES) || node.querySelector(FEATURES) !== null))
}

/**
 * Keep the frame's content marks while the frame is mounted.
 * @param frame - the shell frame.
 * @param column - the center column.
 * @param center - the center column's page wrapper.
 * @returns the disposer.
 */
export function watchFrameMarks(frame: HTMLElement, column: HTMLElement, center: HTMLElement): () => void {
  const has = (root: HTMLElement, selector: string): boolean => root.querySelector(selector) !== null
  const read = (): void => {
    const toggle = has(center, '[data-page-panel-toggle]')
    center.toggleAttribute('data-has-page-toggle', toggle)
    frame.toggleAttribute('data-has-page-toggle', toggle)
    center.toggleAttribute('data-hides-trail', has(center, '[data-shell-hide-trail]'))
    frame.toggleAttribute('data-hides-bottom', has(center, '[data-page-scroll] [data-shell-hide-bottom]'))
    frame.toggleAttribute('data-has-wrapping-bar', has(frame, '[data-page-bar-wraps]'))
    frame.toggleAttribute('data-bare-right-chrome',
      has(frame, `${CHROME_LEADING}:empty, ${CHROME_LEADING} > [data-slot='sidebar.right.chrome.leading']:empty`))
    column.toggleAttribute('data-compact-panel', has(column, "[data-page-panel-seat] > [data-compact='true']"))
  }
  const observer = new MutationObserver((records) => { if (records.some(matters)) read() })
  observer.observe(frame, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-page-panel-toggle', 'data-shell-hide-trail', 'data-shell-hide-bottom', 'data-page-bar-wraps', 'data-compact'],
  })
  read()
  return () => { observer.disconnect() }
}
