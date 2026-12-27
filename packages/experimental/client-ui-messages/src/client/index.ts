/** Optional message settings and source health Remote contribution for Web and Desktop. */
import type { Context } from '@moonweaveai/cordis'
import messageRemote from '@moonweaveai/orsus-experimental-api-messages/remote'
import { mountMessages } from './mount.ts'
import { resolveLimits, type Config } from './wechat/config.ts'

export { Config } from './wechat/config.ts'

/** Services owning the Remote connection, dictionaries, and page contributions. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mounts the generated management namespace, its settings page and the WeChat page.
 * @param ctx - browser plugin owner.
 * @param config - WeChat page sizes and timing.
 * @returns joined contribution cleanup.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<() => Promise<void>> {
  const limits = resolveLimits(config)
  return mountMessages(ctx, messageRemote, limits)
}
