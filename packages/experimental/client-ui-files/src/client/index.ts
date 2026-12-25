/** Browser entry of the Files page. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as mountInject, registerFiles } from './mount.tsx'

export type { FilesKey } from './locales.ts'
export type { FileEntity, NoticeEntity, TabEntity } from './kinds.ts'
export { FILES_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'

/** Services used to register the page. */
export const inject = ['slots', 'locale']

/**
 * Register the Files page once the workspace store and the `workspace` Remote are available.
 * @param ctx - Client Context that owns the panels.
 */
export function apply(ctx: ClientContext): void {
  ctx.inject(mountInject, registerFiles)
}
