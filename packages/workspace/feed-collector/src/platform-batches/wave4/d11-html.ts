/** HTML traversal and text extraction shared by the travel and news readers. */
import { defaultTreeAdapter, type DefaultTreeAdapterTypes } from 'parse5'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

/** Read a named attribute from a parsed HTML element.
 * @param node - Element containing the attributes.
 * @param name - Attribute name.
 * @returns Attribute value, if present.
 */
export function attribute(node: Element, name: string): string | undefined {
  return node.attrs.find(attr => attr.name === name)?.value
}

/** Match one HTML class name.
 * @param node - Element whose classes are searched.
 * @param name - Exact class name.
 * @returns Whether the class is present.
 */
export function hasClass(node: Element, name: string): boolean {
  return attribute(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function* nodes(root: Node, skip: (node: Element) => boolean = () => false): Iterable<Node> {
  const remaining = [root]
  while (remaining.length) {
    const node = remaining.pop()
    if (!node || (defaultTreeAdapter.isElementNode(node) && skip(node))) continue
    yield node
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (child) remaining.push(child)
      }
    }
  }
}

/** Walk HTML elements in document order.
 * @param root - Root of the subtree.
 * @returns The subtree's elements, including the root if it is an element.
 */
export function* elements(root: Node): Iterable<Element> {
  for (const node of nodes(root)) if (defaultTreeAdapter.isElementNode(node)) yield node
}

/** Find the first element that satisfies a predicate.
 * @param root - Root of the subtree.
 * @param match - Predicate for matching elements.
 * @returns The first matching element, if present.
 */
export function element(root: Node, match: (node: Element) => boolean): Element | undefined {
  for (const node of elements(root)) if (match(node)) return node
  return undefined
}

/** Read normalized HTML text with script and style content excluded.
 * @param root - Root of the subtree.
 * @param omit - Optional class name whose subtrees are excluded.
 * @returns Text with whitespace collapsed.
 */
export function text(root: Node, omit?: string): string {
  const parts: string[] = []
  for (const node of nodes(root, node => ['style', 'script'].includes(node.tagName) || (omit !== undefined && hasClass(node, omit)))) {
    if (defaultTreeAdapter.isTextNode(node)) parts.push(node.value)
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** Read the text of the first element with the selected class.
 * @param root - Root of the subtree.
 * @param name - Exact class name.
 * @returns Normalized text, or an empty string when the element is absent.
 */
export function classText(root: Node, name: string): string {
  const node = element(root, node => hasClass(node, name))
  return node ? text(node) : ''
}
