/** Registration of the `board` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { en, BOARD_NS, zh, type SpaceBoardKey } from './locales.ts'
import { BoardView } from './BoardView.tsx'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space board view copy. */
    'space-board': SpaceBoardKey
  }
}

/** The kind the board renderer registers under in `space.view`. */
export const BOARD_VIEW_KIND = 'board'

/**
 * Register the board dictionaries and the `board` renderer of the `space.view` slot.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerBoardView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(BOARD_NS, { zh, en }), 'client-ui-space-views: board dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({ name: 'space.view', key: BOARD_VIEW_KIND, locale: BOARD_NS }, BoardView))
}
