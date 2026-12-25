/**
 * Props vocabulary of the Messages page: the hook-bound views it reads, the action callback it calls, and the
 * translate function it receives. Components take plain data and callbacks only.
 * @module
 */

import type { EntityBase, KindView, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { GroupEntity, MessageEntity, PersonEntity } from '../kinds.ts'
import type { CommsMessagesKey } from './locales.ts'

/** Namespace translate of the page: a dictionary key and optional `{name}` parameters. */
export type MessagesT = (key: CommsMessagesKey, params?: Record<string, unknown>) => string

/** A renderer-bound hook that reads a derived value of one kind's cache view. */
export type UseKindView<E extends EntityBase> = <T>(select: (view: KindView<E>) => T) => T

/** JSON input of a workspace action. */
export type ActInput = Parameters<WorkspaceStore['act']>[1]

/** Reasons an action did not apply, as the store reports them. */
export type ActFailureStatus = 'pending' | 'in-use' | 'refused' | 'invalid' | 'forbidden' | 'unavailable'

/** Reverses one applied action; a refused undo resolves as a failed outcome. */
export interface UndoHandle {
  undo(): Promise<ActOutcome>
}

/** Outcome of one action: the applied value with an optional undo handle, or the failure status. */
export type ActOutcome =
  | { readonly ok: true; readonly value: unknown; readonly undo?: UndoHandle | undefined }
  | {
    readonly ok: false
    readonly status: ActFailureStatus
    readonly reason: { readonly key: string; readonly params?: Readonly<Record<string, unknown>> }
  }

/** Runs a workspace action by name. */
export type ActFn = (name: string, input: ActInput) => Promise<ActOutcome>

/** Entity kinds the page reads. */
export interface MessagesViews {
  readonly group: GroupEntity
  readonly message: MessageEntity
  readonly person: PersonEntity
}
