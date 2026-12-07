/** Extraction of MCP Apps HTML resources from MCP tool results. */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { McpAppMimeType } from './types.ts'

/** Content type of an MCP Apps HTML document. */
export const MCP_APP_MIME_TYPE: McpAppMimeType = 'text/html;profile=mcp-app'

/** URI scheme MCP Apps resources use. */
export const MCP_APP_URI_SCHEME = 'ui://'

/** Canonical RFC 4648 base64, excluding whitespace and URL-safe aliases. */
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** One HTML document taken from an embedded MCP resource block. */
export interface ExtractedUiResource {
  /** Resource URI with the `ui://` scheme. */
  uri: string
  /** Document bytes. */
  bytes: Uint8Array
}

/** Result of scanning one tool result for apps. */
export interface UiResourceScan {
  /** Documents within the byte bound, in content order. */
  resources: ExtractedUiResource[]
  /** Number of `ui://` resource blocks skipped as malformed, unsupported, or oversized. */
  skipped: number
}

function isRecord(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read the HTML document of one embedded resource.
 * @param resource - the `resource` member of an MCP embedded-resource block.
 * @returns document bytes, or undefined when neither `text` nor canonical base64 `blob` is present.
 */
function documentBytes(resource: { [key: string]: JsonValue }): Uint8Array | undefined {
  if (typeof resource.text === 'string') return new TextEncoder().encode(resource.text)
  if (typeof resource.blob === 'string' && CANONICAL_BASE64.test(resource.blob)) return new Uint8Array(Buffer.from(resource.blob, 'base64'))
  return undefined
}

/**
 * Scan MCP content blocks for embedded MCP Apps documents.
 * Only `resource` blocks whose URI uses `ui://` and whose content type is
 * {@link MCP_APP_MIME_TYPE} are accepted; parameters of the media type are compared after trimming
 * and lower-casing.
 * @param content - `content` array of an MCP tool result.
 * @param limits - `maxResourceBytes` bounds each document; `maxResources` bounds how many are kept.
 * @returns accepted documents and the count of skipped candidates.
 */
export function scanUiResources(
  content: readonly JsonValue[],
  limits: { maxResourceBytes: number; maxResources: number },
): UiResourceScan {
  const resources: ExtractedUiResource[] = []
  let skipped = 0
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'resource' || !isRecord(block.resource)) continue
    const { uri, mimeType } = block.resource
    if (typeof uri !== 'string' || !uri.startsWith(MCP_APP_URI_SCHEME)) continue
    const bytes = documentBytes(block.resource)
    const accepted = typeof mimeType === 'string'
      && mimeType.toLowerCase().replaceAll(/\s+/g, '') === MCP_APP_MIME_TYPE
      && bytes !== undefined
      && bytes.byteLength > 0
      && bytes.byteLength <= limits.maxResourceBytes
      && resources.length < limits.maxResources
    if (accepted) resources.push({ uri, bytes })
    else skipped += 1
  }
  return { resources, skipped }
}
