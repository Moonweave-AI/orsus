/** Read-only workspace API transport and feed item normalization. */
const MAX_BYTES = 2 * 1024 * 1024

/** Reject malformed provider data without echoing its contents. */
export function invalidWorkspaceResponse() {
  return new Response(null, { status: 502 })
}

/**
 * Create a bounded JSON requester for fixed provider endpoints.
 * @param {string} token - Existing provider access token.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @param {Record<string, string>} extraHeaders - Provider-specific read headers.
 * @param {Parameters<typeof JSON.parse>[1]} [revive] - Provider-specific JSON value conversion.
 * @returns {(url: URL, body?: object) => Promise<object>} JSON requester.
 */
export function workspaceRequest(token, fetcher, extraHeaders = {}, revive) {
  const signal = AbortSignal.timeout(10_000)
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Cantilune-Feeds', ...extraHeaders }
  return async (url, body) => {
    const response = await fetcher(url, {
      signal,
      ...(body ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers }),
    })
    if (!response.ok) {
      const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502
      const retry = status === 429 && response.headers.get('retry-after')
      await response.body?.cancel().catch(error => {
        void error // Preserve the provider status if cancellation fails.
      })
      throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
    }
    return readWorkspaceJson(response, revive)
  }
}

/**
 * Decode a bounded successful response using the caller's authenticated transport.
 * @param {Response} response - Response whose status has been checked.
 * @param {Parameters<typeof JSON.parse>[1]} [revive] - Provider-specific JSON value conversion.
 * @returns {Promise<unknown>} Parsed provider data.
 */
export async function readWorkspaceJson(response, revive) {
  const reader = response.body?.getReader()
  if (!reader) throw invalidWorkspaceResponse()
  const decoder = new TextDecoder()
  let result = ''
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_BYTES) throw invalidWorkspaceResponse()
      result += decoder.decode(value, { stream: true })
    }
    return JSON.parse(result + decoder.decode(), revive)
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidWorkspaceResponse()
    throw error
  } finally {
    await reader.cancel().catch(error => {
      void error // The read outcome owns stream failures.
    })
    reader.releaseLock()
  }
}

/**
 * Validate a provider list before applying a local limit.
 * @param {unknown} rows - Provider response field.
 * @param {number} [limit] - Maximum number of values to return.
 * @returns {unknown[]} The bounded rows.
 */
export function workspaceRows(rows, limit = 30) {
  if (!Array.isArray(rows)) throw invalidWorkspaceResponse()
  return rows.slice(0, limit)
}

/**
 * Normalize a provider item and bound optional text and HTML.
 * @param {string} id - Stable source identity.
 * @param {string} title - Display text.
 * @param {string | undefined} url - Optional HTTPS provider link.
 * @param {string | undefined} publishedAt - Native timestamp.
 * @param {string | undefined} body - Optional body or event content.
 * @param {'text'|'html'} [format] - Body format.
 * @returns {object} Normalized feed item.
 */
export function workspaceItem(id, title, url, publishedAt, body, format = 'text') {
  if (typeof id !== 'string' || !id || typeof title !== 'string' || !title.trim()) throw invalidWorkspaceResponse()
  const link = typeof url === 'string' && URL.parse(url)
  return {
    id, title: title.trim().slice(0, 512),
    ...(link && link.protocol === 'https:' && !link.username && !link.password && !link.port && { url: link.href }),
    ...(typeof publishedAt === 'string' && Number.isFinite(Date.parse(publishedAt)) && { publishedAt }),
    ...(typeof body === 'string' && body.trim() && { content: { text: body.slice(0, 8192), format, ...(body.length > 8192 && { truncated: true }) } }),
  }
}

/**
 * Build an API URL from an owning module's fixed endpoint and query fields.
 * @param {string} url - Fixed provider endpoint.
 * @param {Record<string, string>} params - Query fields.
 * @returns {URL} Encoded API URL.
 */
export function workspaceUrl(url, params) {
  const result = new URL(url)
  result.search = new URLSearchParams(params).toString()
  return result
}
