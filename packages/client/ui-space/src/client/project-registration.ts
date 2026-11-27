/**
 * Registrations that expose linked-project files to the Client.
 * A `/files` main panel belongs here, next to the other consumers of `store.projects`.
 * @module @moonweaveai/dsh-client-ui-space/client/project-registration
 */

import type { Context } from '@moonweaveai/cordis'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { SpaceInjected } from './index.ts'
import { ProjectFileOpenNotice } from './ProjectFileOpenNotice.tsx'
import { provideSpaceFiles } from './space-files.ts'
import type { SpaceScreen, SpaceScreenStore } from './store.ts'

/** The Space values and commands that project surfaces render from. */
export interface ProjectSurfaceFace extends Pick<SpaceInjected, 't' | 'actions'> {
  readonly hooks: { readonly space: HostObservable<SpaceScreen> }
}

/**
 * Provide `ctx.spaceFiles` for the Files trees and mount the frame-wide file-action notice.
 * @param ctx - browser context of this Space instance.
 * @param store - screen that owns mount authority and project state.
 * @param face - Space values and commands shared with the other Space slot entries.
 */
export function registerProjectFiles(ctx: Context, store: SpaceScreenStore, face: ProjectSurfaceFace): void {
  ctx.effect(() => provideSpaceFiles(ctx, store), 'ui-space: file browser')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'space.project-file-notice', locale: 'space', inject: () => face,
  }, ProjectFileOpenNotice))
}
