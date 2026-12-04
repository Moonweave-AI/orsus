/**
 * XML response parsing for the sources that answer in Atom.
 * @module @moonweaveai/dsh-experimental-scholar/sources/xml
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
 * @throws {@link ScholarError} with `SCHOLAR_RESPONSE_INVALID` when the parsed document does not match;
 *   the parser tolerates malformed markup.
 */
export function parseXml<T>(schema: z.ZodType<T>, text: string, source: ScholarSource): T {
  const value: unknown = parser.parse(text)
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ScholarError('response fields do not match the documented format', 'SCHOLAR_RESPONSE_INVALID', { source, cause: parsed.error })
  return parsed.data
}
