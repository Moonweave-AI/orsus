/** parse5 tree helpers shared by the HTML feed parsers. */
import { defaultTreeAdapter, type DefaultTreeAdapterTypes } from 'parse5'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

/**
 * Read an element attribute.
 * @param node - Parsed element.
 * @param name - Attribute name.
 * @returns The first matching attribute value.
 */
export function attributeOf(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

/**
 * Test for a whole class token.
 * @param node - Parsed element.
 * @param name - Class name.
 * @returns Whether the element carries the class.
 */
export function hasClass(node: Element, name: string): boolean {
  return attributeOf(node, 'class')?.split(/\s+/).includes(name) ?? false
}

/**
 * Concatenate the text nodes below a node without normalizing whitespace.
 * @param node - Subtree root.
 * @returns The concatenated text.
 */
export function textContent(node: Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(textContent).join('') : ''
}

/**
 * Walk a subtree in document order without recursion.
 * @param root - Subtree root, yielded first.
 * @param skip - Omits a node together with its descendants.
 * @returns Every retained node.
 */
export function* walkNodes(root: Node, skip?: (node: Node) => boolean): Iterable<Node> {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (!node) break
    if (skip?.(node)) continue
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i]
        if (child) pending.push(child)
      }
    }
  }
}

/**
 * Select the elements of a node sequence.
 * @param nodes - Walked nodes.
 * @returns The element nodes in order.
 */
export function elementNodes(nodes: Iterable<Node>): Element[] {
  return [...nodes].filter(node => defaultTreeAdapter.isElementNode(node))
}

/**
 * Walk a subtree and yield the elements a predicate accepts.
 * @param node - Subtree root.
 * @param match - Element predicate.
 * @returns Matching elements in document order.
 */
export function* matchingElements(node: Node, match: (element: Element) => boolean): Generator<Element, void> {
  if (defaultTreeAdapter.isElementNode(node) && match(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* matchingElements(child, match)
}
