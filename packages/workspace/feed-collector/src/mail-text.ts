/** Plain text projection shared by mailbox readers. */
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'

/** Convert a decoded alert body into inert display text without mail action links.
 * @param plain - Decoded plain text MIME part.
 * @param html - Decoded HTML MIME part.
 * @returns Text with block boundaries and hidden content removed.
 */
export function readableAlertText(plain: string | undefined, html: string | undefined): string | undefined {
  const visible = plain?.trim() || (html ? alertHtmlText(html) : undefined)
  return visible?.replace(/\b(?:https?:\/\/|mailto:)[^\s<>"\]]+/giu, '').trim()
}

function alertHtmlText(html: string): string {
  const pending: DefaultTreeAdapterTypes.Node[] = [parseFragment(html)]
  const text: string[] = []
  while (true) {
    const node = pending.pop()
    if (node === undefined) break
    if (node.nodeName === '#text' && 'value' in node) text.push(node.value)
    if ('tagName' in node) {
      if (/^(?:script|style|template|head|noscript|svg)$/i.test(node.tagName)
        || node.attrs.some(attr => attr.name === 'hidden' || (attr.name === 'aria-hidden' && attr.value === 'true'))) continue
      if (/^(?:br|p|div|tr|li|h[1-6])$/i.test(node.tagName)) text.push('\n')
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes.toReversed()) pending.push(child)
    }
  }
  return text.join('').replace(/[ \t]+/g, ' ').replace(/(?:\s*\n){2,}/g, '\n\n')
}
