/**
 * XML response parsing for the sources that answer in Atom.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/xml
 */

import { XMLParser } from 'fast-xml-parser'
import type { z } from 'zod'
import { ScholarError } from '../errors.ts'
import type { ScholarSource } from '../ids.ts'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: name => name === 'entry' || name === 'author' || name === 'link',
})

/**
 * Parse an XML response body against a schema.
 * @param schema - schema of the fields the adapter reads; attributes carry the `@_` prefix.
 * @param text - response body.
 * @param source - source for error attribution.
 * @returns the parsed value.
 * @throws {@link ScholarError} with `SCHOLAR_RESPONSE_INVALID` when the markup cannot be parsed or the parsed document does
 *   not match; the error carries no response text.
 */
export function parseXml<T>(schema: z.ZodType<T>, text: string, source: ScholarSource): T {
  let value: unknown
  try {
    value = parser.parse(text)
  } catch {
    // The parser's message quotes the response text, so only that parsing failed is reported.
    throw new ScholarError('response is not well-formed XML', 'SCHOLAR_RESPONSE_INVALID', { source })
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ScholarError('response fields do not match the documented format', 'SCHOLAR_RESPONSE_INVALID', { source, cause: parsed.error })
  return parsed.data
}
