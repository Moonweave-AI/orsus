/** Decode messages from Gmail's read-only Show original view. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import PostalMime, { addressParser } from 'postal-mime'
import { readableAlertText } from './mail-text.ts'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
type DecodedMessage = {
  title: string
  content: string
  text: string | undefined
  html: string | undefined
  recipients: readonly string[]
  links: readonly string[]
  headers: readonly { key: string; value: string }[]
}

function nodes(root: Node, tag: string): Element[] {
  const result: Element[] = []
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (!node) continue
    if ('tagName' in node && node.tagName === tag) result.push(node)
    if ('childNodes' in node) for (const child of node.childNodes) pending.push(child)
  }
  return result
}

function attr(element: Element, key: string): string | undefined {
  return element.attrs.find(value => value.name === key)?.value
}

function text(root: Node): string {
  const pending = [root]
  const parts: string[] = []
  while (pending.length) {
    const node = pending.pop()
    if (!node) continue
    if ('value' in node) parts.push(node.value)
    if ('childNodes' in node) for (const child of [...node.childNodes].reverse()) pending.push(child)
  }
  return parts.join('')
}

/**
 * Decode the exact Gmail original after Gmail reports aligned DKIM authentication.
 * @param html - Bounded HTML from Gmail's Show original request.
 * @param accountUrl - The fixed Gmail account slot.
 * @param messageId - The matching message's legacy hexadecimal ID.
 * @param sender - Expected exact sender mailbox and signing domain.
 * @param accept - Optional publisher-specific check of the decoded message and native MIME headers.
 * @returns Decoded text, or null when the message does not authenticate as the requested sender.
 */
export async function decodeGmailOriginal(html: string, accountUrl: URL, messageId: string, sender: string,
  accept?: (message: DecodedMessage) => boolean,
):
Promise<{ title: string; content: string } | null> {
  const doc = parse(html)
  const links = nodes(doc, 'a').filter(node => attr(node, 'class')?.split(/\s+/).includes('download-buttons'))
  const original = links.map(node => URL.parse(attr(node, 'href') ?? '', accountUrl)).find(link =>
    link?.origin === accountUrl.origin && link.pathname.replace(/\/$/, '') === accountUrl.pathname.replace(/\/$/, '')
    && link.searchParams.get('th')?.toLowerCase() === messageId)
  const pre = nodes(doc, 'pre')
  const raw = pre.find(node => attr(node, 'id') === 'raw_message') ?? (pre.length === 1 ? pre[0] : undefined)
  if (!original || !raw) throw new Error('Gmail did not return the selected original message')
  const verdicts = nodes(doc, 'tr').flatMap((row) => {
    const cells = row.childNodes.filter((node): node is Element => 'tagName' in node && (node.tagName === 'td' || node.tagName === 'th'))
    const [label, value] = cells
    return cells.length === 2 && label && value && /^dkim\s*:?$/i.test(text(label).trim())
      ? [text(value).replace(/\s+/g, ' ').trim()] : []
  })
  const signedDomain = verdicts.length === 1
    ? /^[“"'‘]?PASS[”"'’]? with domain ([a-z0-9.-]+)(?:\s+Learn more)?$/i.exec(verdicts[0] ?? '')?.[1]?.toLowerCase() : undefined
  if (signedDomain !== sender.split('@')[1]) return null
  const mail = await PostalMime.parse(text(raw), {
    rfc822Attachments: true, maxNestingDepth: 12, maxPartCount: 64, maxHeadersSize: Buffer.byteLength(html),
  })
  const from = mail.headers.filter(header => header.key === 'from')
  const header = from[0]
  if (from.length !== 1 || !header) return null
  const addresses = addressParser(header.value)
  const address = addresses[0]
  if (addresses.length !== 1 || !address || !('address' in address) || address.address?.toLowerCase() !== sender) return null
  const title = mail.subject?.trim()
  const content = readableAlertText(mail.text, mail.html)
  if (!title || !content) throw new Error('Google Scholar alert has no readable message body')
  const recipients = (mail.to ?? []).flatMap(address => address.group !== undefined
    ? address.group.map(member => member.address.toLowerCase()) : [address.address.toLowerCase()])
  const bodyLinks = nodes(parse(mail.html ?? ''), 'a').flatMap((anchor) => {
    const href = attr(anchor, 'href')
    return href ? [href] : []
  })
  const message = { title, content, text: mail.text, html: mail.html, recipients, links: bodyLinks, headers: mail.headers }
  if (accept && !accept(message)) return null
  return { title, content }
}
