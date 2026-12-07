/** Optional message settings and source health Remote contribution for Web and Desktop. */
import type { Context } from '@moonweaveai/cordis'
import messageRemote from '@moonweaveai/cantilune-experimental-api-messages/remote'
import { mountMessages } from './mount.ts'

/** Services owning the Remote connection, dictionaries, and page contributions. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mounts the generated management namespace and its settings page.
 * @param ctx - browser plugin owner.
 * @returns joined contribution cleanup.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> { return mountMessages(ctx, messageRemote) }
