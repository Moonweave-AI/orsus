/** Visibility tracking for content that loads only near the visible document. */

/**
 * Report whether an element is within 240px of the viewport.
 * @param element - observed element.
 * @param setVisible - receives each visibility change; called once with true when the platform cannot observe.
 * @returns the observer to disconnect, or undefined when the platform cannot observe.
 */
export function observeNearViewport(element: Element, setVisible: (visible: boolean) => void): IntersectionObserver | undefined {
  if (typeof IntersectionObserver === 'undefined') { setVisible(true); return undefined }
  const observer = new IntersectionObserver((entries) => {
    setVisible(entries.some(entry => entry.isIntersecting))
  }, { rootMargin: '240px' })
  observer.observe(element)
  return observer
}
