/** Anonymous public catalogue requests identify Orsus and report provider failures without asking for account sign-in. */
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppHttp, AppRequest, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import type { z } from 'zod'

/**
 * Read one public metadata resource on the app's fixed HTTPS server.
 * @param http - integration client enforcing time, size, retry and redirect bounds.
 * @param provider - public name for the localized failure.
 * @param schema - accepted JSON fields.
 * @param request - relative path and search parameters only.
 * @returns validated public records.
 */
export async function publicRead<T>(
  http: AppHttp, provider: string, schema: z.ZodType<T>, request: Pick<AppRequest, 'path' | 'params' | 'query'>,
): Promise<T> {
  try {
    return await http.json(schema, { ...request, headers: { 'user-agent': 'Orsus/0.2 (https://github.com/Moonweave-AI/orsus)' } })
  } catch (error: unknown) {
    if (!(error instanceof IntegrationError) || error.local) throw error
    let local: LocalText
    switch (error.problem) {
      case 'forbidden':
      case 'signed-out':
        if (error.status === undefined) throw error
        local = {
          en: `${provider} denied anonymous API access (HTTP ${error.status}). Check the provider’s access policy or contact its support team.`,
          zh: `${provider} 拒绝了匿名接口访问（HTTP ${error.status}）。请查看服务商的访问政策或联系其支持团队。`,
        }
        break
      case 'unreachable':
        local = {
          en: `Could not reach ${provider}. Check your network and the service status before retrying.`,
          zh: `无法连接 ${provider}。请检查网络和服务状态后重试。`,
        }
        break
      case 'rate-limited':
      case 'server-error':
        local = {
          en: `${provider} is busy or limiting requests. Wait before trying again.`,
          zh: `${provider} 繁忙或正在限流，请稍后重试。`,
        }
        break
      default:
        throw error
    }
    throw new IntegrationError(local.en, error.code, {
      local, problem: error.problem === 'signed-out' ? 'forbidden' : error.problem, ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    })
  }
}
