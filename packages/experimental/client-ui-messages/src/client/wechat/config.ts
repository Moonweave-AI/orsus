/** Deployment choices of the WeChat page. */
import z from '@moonweaveai/schemastery'
import type { WechatLimits } from './controller.ts'

/** Config fields; absent values take the schema defaults. */
export type Config = Partial<WechatLimits>

/** Validated page sizes and timing. The Host accepts pages of 1 to 1000 entries. */
export const Config: z<Config> = z.object({
  listPageSize: z.natural().min(1).max(1000).default(50),
  messagePageSize: z.natural().min(1).max(1000).default(50),
  memberPageSize: z.natural().min(1).max(1000).default(100),
  catchUpPages: z.natural().min(1).max(100).default(4),
  reconnectInitialMs: z.natural().min(100).max(600000).default(1000),
  reconnectMaxMs: z.natural().min(100).max(600000).default(30000),
  searchDebounceMs: z.natural().max(5000).default(250),
  imageCacheEntries: z.natural().max(1000).default(100),
})

/**
 * Fill defaults and refuse settings that contradict each other.
 * @param config - profile values.
 * @returns complete limits.
 * @throws when the first reconnect delay is longer than the longest one.
 */
export function resolveLimits(config: Config): WechatLimits {
  // Schemastery materializes every field default.
  const limits = Config(config) as WechatLimits
  if (limits.reconnectInitialMs > limits.reconnectMaxMs) throw new Error('reconnectInitialMs must not exceed reconnectMaxMs')
  return limits
}
