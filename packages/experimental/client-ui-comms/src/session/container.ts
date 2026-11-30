/** Inject-face container of the Session chrome panel: reactive sources and the action entry point. */

import type { KindView, Source, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'

/** Reactive sources the renderer binds to hooks of the panel host. */
export type SessionHooks = {
  /** All work Sessions, with the load state of the kind. */
  readonly workSessions: Source<KindView<SessionEntity>>
  /** Checkpoints and branches. */
  readonly checkpoints: Source<readonly CheckpointEntity[]>
  /** Allowances in every status. */
  readonly allowances: Source<readonly AllowanceEntity[]>
  /** People, to name agents and members. */
  readonly people: Source<readonly PersonEntity[]>
}

/** Inject face of the Session chrome panel. */
export interface SessionContainer {
  /** Sources bound to hooks by the renderer. */
  readonly hooks: SessionHooks
  /** Run a workspace action through the store. */
  readonly act: WorkspaceStore['act']
}

/**
 * Build the inject face of the Session chrome panel. The four kinds start loading once; the sources keep their snapshot
 * reference until the selected value changes.
 * @param store - the workspace store of the signed-in member.
 * @returns the hooks compartment and the action entry point.
 */
export function createSessionContainer(store: WorkspaceStore): SessionContainer {
  for (const kind of ['session', 'checkpoint', 'allowance', 'person'] as const) void store.load(kind)
  return {
    hooks: {
      workSessions: store.selectKind('session'),
      checkpoints: store.selectList('checkpoint', () => true),
      allowances: store.selectList('allowance', () => true),
      people: store.selectList('person', () => true),
    },
    act: (name, input, options) => store.act(name, input, options),
  }
}
