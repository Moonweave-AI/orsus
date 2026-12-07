/**
 * Message formatting helpers shared by the provider modules: RFC 5322 drafts, address lists, and text bounds.
 * @module @moonweaveai/cantilune-experimental-connectors/mail
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { ConnectorError } from './errors.ts'
import type { MailDraftInput } from './types.ts'

const HEADER_VALUE_FORBIDDEN = /[\r\n\0]/
const ADDRESS = /^[^\s<>@,;"()[\]\\]+@[^\s<>@,;"()[\]\\]+$/

/**
 * Check one address.
 * @param address - candidate address, without a display name.
 * @returns the trimmed address.
 * @throws ConnectorError `CONNECTOR_INVALID_INPUT` when it is not a plain `local@domain` address.
 */
export function requireAddress(address: string): string {
  const trimmed = address.trim()
  if (!ADDRESS.test(trimmed)) throw new ConnectorError('an address is not a plain local@domain address', 'CONNECTOR_INVALID_INPUT')
  return trimmed
}

/**
 * Cut text to a bound.
 * @param text - source.
 * @param max - longest result in UTF-16 code units.
 * @returns the text, ending in an ellipsis when it was cut.
 */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

/**
 * Split an address header into bare addresses.
 * @param header - header value such as `Ann <ann@example.com>, bob@example.com`.
 * @returns the addresses found, in order.
 */
export function addressesOf(header: string): string[] {
  return header.split(',').flatMap((part) => {
    const angle = /<([^<>]+)>/.exec(part)
    const candidate = (angle?.[1] ?? part).trim()
    return candidate.includes('@') ? [candidate] : []
  })
}

/**
 * Reduce HTML to readable text.
 * @param html - markup.
 * @returns text without tags, scripts, or styles, with collapsed whitespace.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function encodeHeader(name: string, value: string): string {
  if (HEADER_VALUE_FORBIDDEN.test(value)) throw new ConnectorError(`header ${name} contains a line break`, 'CONNECTOR_INVALID_INPUT')
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

/**
 * Serialize a draft as an RFC 5322 message with a base64 UTF-8 plain-text body.
 * @param draft - draft content.
 * @returns the message text with CRLF line endings.
 * @throws ConnectorError `CONNECTOR_INVALID_INPUT` when an address or header value contains a line break.
 */
export function buildRfc822(draft: MailDraftInput): string {
  const lines = [
    `To: ${draft.to.map(requireAddress).join(', ')}`,
    ...draft.cc.length === 0 ? [] : [`Cc: ${draft.cc.map(requireAddress).join(', ')}`],
    `Subject: ${encodeHeader('Subject', draft.subject)}`,
    ...draft.inReplyTo === undefined ? [] : [
      `In-Reply-To: ${encodeHeader('In-Reply-To', draft.inReplyTo)}`,
      `References: ${encodeHeader('References', draft.inReplyTo)}`,
    ],
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(Buffer.from(draft.body, 'utf8').toString('base64').match(/.{1,76}/g) ?? []),
  ]
  return lines.join('\r\n')
}

/**
 * Digest content for the approval check that a sent draft or created event equals what the approver saw.
 * @param parts - content fields in a fixed order.
 * @returns a hex digest.
 */
export function contentDigest(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/**
 * Compare two secrets without leaking their length or content through timing.
 * @param left - first value.
 * @param right - second value.
 * @returns whether they are equal.
 */
export function secretsEqual(left: string, right: string): boolean {
  const a = createHash('sha256').update(left).digest()
  const b = createHash('sha256').update(right).digest()
  return timingSafeEqual(a, b)
}
