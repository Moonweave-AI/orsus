/** Open bounded MCP sessions for fixed Feed endpoints. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker'

const RESPONSE_BYTES = 1024 * 1024
function failure(status = 502) {
  return new Response(null, { status })
}

function limitedResponse(response) {
  if (!response.body) return response
  let length = 0
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      length += chunk.byteLength
      if (length > RESPONSE_BYTES) throw failure()
      controller.enqueue(chunk)
    },
  })), { status: response.status, headers: response.headers })
}

/**
 * Run an operation in a short-lived, redirect-free provider session.
 * @param {string} endpoint - Fixed official MCP URL.
 * @param {string} token - Broker-held bearer token.
 * @param {typeof fetch} fetcher - Broker transport.
 * @param {Function} operation - Bounded protocol operation.
 * @returns {Promise<unknown>} Operation result.
 */
export async function withMcpFeedClient(endpoint, token, fetcher, operation) {
  if (typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token)) throw failure(401)
  const signal = AbortSignal.timeout(10_000)
  const options = { signal, timeout: 10_000 }
  const validator = new CfWorkerJsonSchemaValidator()
  const client = new Client({ name: 'Cantilune Feeds', version: '1.0.0' }, { jsonSchemaValidator: validator })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    async fetch(input, init) {
      const request = new Request(input, { ...init, redirect: 'manual' })
      if (request.url !== endpoint || !['GET', 'POST', 'DELETE'].includes(request.method)) throw failure()
      const response = await fetcher(request, { redirect: 'manual', signal: AbortSignal.any([request.signal, signal]) })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        throw failure()
      }
      if ([401, 403, 429].includes(response.status)) {
        const retryAfter = response.headers.get('retry-after')
        await response.body?.cancel()
        throw new Response(null, { status: response.status, headers: retryAfter ? { 'retry-after': retryAfter } : undefined })
      }
      return limitedResponse(response)
    },
  })
  try {
    await client.connect(transport, options)
    return await operation(client, validator, options)
  } catch (error) {
    if (error instanceof Response) throw error
    throw failure()
  } finally {
    if (transport.sessionId && !signal.aborted) {
      try {
        await transport.terminateSession()
      } catch (_terminationError) {
        // Session cleanup cannot change the result of the completed MCP read.
      }
    }
    await client.close()
  }
}
