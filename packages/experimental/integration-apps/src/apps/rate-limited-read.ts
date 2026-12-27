/** Preserve Retry-After without letting repeatable reads retry a provider's 429. */
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { retryAfter } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppHttp } from '@moonweaveai/orsus-experimental-integrations/types'

/**
 * Keep the underlying request limits and handle rate limits before JSON validation.
 * @param http - bounded client for this connection.
 * @returns client with non-retrying 429 handling for send and json.
 */
export function rateLimitedRead(http: AppHttp): AppHttp {
  const send: AppHttp['send'] = async (request) => {
    const response = await http.send({ ...request, accept: [...request.accept ?? [], 429] })
    if (response.status !== 429) return response
    const retryAfterMs = retryAfter(response.headers['retry-after'], Date.now())
    const local = { en: 'Request limit reached. Wait before trying again.', zh: '已达到请求频率限制，请稍后再试。' }
    throw new IntegrationError(local.en, 'INTEGRATION_FAILED', {
      local, problem: 'rate-limited', status: 429, ...retryAfterMs === undefined ? {} : { retryAfterMs },
    })
  }
  return {
    ...http, send,
    async json(schema, request) {
      const response = await send(request)
      try {
        const result = schema.safeParse(JSON.parse(response.text()))
        if (result.success) return result.data
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error
      }
      throw new IntegrationError('Invalid provider response.', 'INTEGRATION_BAD_ANSWER', {
        problem: 'bad-answer', status: response.status,
      })
    },
  }
}
