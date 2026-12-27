/**
 * Marks an element by what it holds, for styles that would otherwise ask with `:has()`. Blink re-checks a `:has()`
 * anchor on every DOM change below it; an observer on the element runs only when that element's own content changes.
 */
import { useLayoutEffect, type RefObject } from 'react'

/** Which changes below a watched element are re-read. */
export interface ContentWatch {
  /** Follow the whole subtree; without it the element and its element children (slot anchors) are followed. */
  readonly subtree?: boolean
  /** Attribute names whose changes matter, when the question reads attributes. */
  readonly attributeFilter?: readonly string[]
}

/**
 * Run `read` now and again after each relevant change of the element's content.
 * @param element - watched element.
 * @param read - reads the content and records the answer; it runs before the next paint.
 * @param watch - how deep to follow and which attributes count.
 * @returns the disposer.
 */
export function watchContent(element: Element, read: () => void, watch: ContentWatch = {}): () => void {
  const options: MutationObserverInit = {
    childList: true,
    subtree: watch.subtree === true,
    ...watch.attributeFilter === undefined ? {} : { attributes: true, attributeFilter: [...watch.attributeFilter] },
  }
  const follow = (observer: MutationObserver): void => {
    observer.observe(element, options)
    if (watch.subtree === true) return
    for (const child of element.children) observer.observe(child, options)
  }
  const observer = new MutationObserver((_records, self) => { follow(self); read() })
  follow(observer)
  read()
  return () => { observer.disconnect() }
}

/**
 * Keep `attribute` on the referenced element exactly while `selector` finds something inside it. The answer matches
 * `:has()` with the same argument; write a leading combinator as `:scope > …`.
 * @param ref - the element to mark; nothing happens while it is not mounted.
 * @param attribute - presence attribute that the stylesheet selects.
 * @param selector - selector run with `querySelector` on the element.
 * @param watch - how deep to follow and which attributes count.
 */
export function useContentMark(ref: RefObject<Element | null>, attribute: string, selector: string, watch?: ContentWatch): void {
  // Every commit, because the element itself may appear, leave, or be replaced between renders.
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    return watchContent(element, () => { element.toggleAttribute(attribute, element.querySelector(selector) !== null) }, watch)
  })
}

/** One attribute kept on every element below a root that answers to `target`. */
export interface ContentMark {
  /** Elements the question is asked of, as a `querySelectorAll` selector. */
  readonly target: string
  /** The question, as a `querySelector` selector on the marked element; without it every one is marked. */
  readonly has?: string
  /** Ask about and mark the target's parent instead of the target. */
  readonly parent?: boolean
  /** Presence attribute that the stylesheet selects. */
  readonly attribute: string
}

/**
 * Keep a set of marks on elements that other components draw inside the referenced element. The work runs when
 * that element's subtree changes, never for changes elsewhere on the page.
 * @param ref - the element that contains the marked ones.
 * @param marks - what to ask and which attribute records the answer.
 * @param attributeFilter - attributes that the questions read.
 */
export function useContentMarks(
  ref: RefObject<Element | null>,
  marks: readonly ContentMark[],
  attributeFilter?: readonly string[],
): void {
  useLayoutEffect(() => {
    const root = ref.current
    if (root === null) return
    return watchContent(root, () => {
      for (const { target, has, parent, attribute } of marks) {
        for (const element of root.querySelectorAll(target)) {
          const marked = parent === true ? element.parentElement : element
          marked?.toggleAttribute(attribute, has === undefined || marked.querySelector(has) !== null)
        }
      }
    }, { subtree: true, ...attributeFilter === undefined ? {} : { attributeFilter } })
  })
}
