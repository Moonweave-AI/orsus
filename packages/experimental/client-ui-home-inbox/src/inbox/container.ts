/** Inject face of the Inbox page: reactive sources for the `hooks` compartment and the action runner. */

import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type {
  KindView, Source, StoreResult, WorkspaceStore,
} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity } from './kinds.ts'

/** JSON input of a workspace action. */
export type InboxActionInput = Parameters<WorkspaceStore['act']>[1]

/** One recorded action on an Inbox item. */
export interface InboxEvent {
  readonly id: string
  /** Person id of the actor. */
  readonly actor: string
  /** Dictionary key of the action, such as `inbox.snoozed`. */
  readonly key: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** What the Inbox container injects into the page host. */
export interface InboxContainer {
  /** Sources the renderer binds to selector hooks; each snapshot keeps its reference until the selected value changes. */
  readonly hooks: {
    /** Cache of the `inbox` kind with its load and error state. */
    readonly inbox: Source<KindView<InboxEntity>>
    /** Every cached `inbox` item as the viewing member reads it. */
    readonly items: Source<readonly InboxEntity[]>
    /** The `allowance` cache, for the allowance an approval created. */
    readonly allowances: Source<unknown>
    /** Every cached person, for names and avatars. */
    readonly people: Source<readonly PersonEntity[]>
  }
  /**
   * Run a workspace action as the signed-in member.
   * @param name - action name, such as `allowRequest`.
   * @param input - JSON input of the action.
   * @returns the store result: applied with an undo handle, or the reason it was not.
   */
  readonly act: (name: string, input: InboxActionInput) => Promise<StoreResult>
  /**
   * Run the automation or schedule of a failed-run alert again, at its current revision.
   * @param id - rule named by the alert.
   * @returns the store result of the run.
   */
  readonly runAgain: (id: string) => Promise<StoreResult>
  /**
   * Reload the `inbox` and `person` kinds after an error.
   * @returns after both reloads settled; a failure is on the kind's view.
   */
  readonly refetch: () => Promise<void>
  /**
   * Read the recorded actions on one Inbox item.
   * @param id - Inbox item id.
   * @returns the rows, oldest first; empty when the log cannot be read.
   */
  readonly history: (id: string) => Promise<readonly InboxEvent[]>
  /**
   * @param kind - `task` or `project`.
   * @param id - entity id.
   * @returns the entity's title or name when the workspace store holds it.
   */
  readonly titleOf: (kind: 'task' | 'project', id: string) => string | undefined
}

/** Title or name of one entity in a kind cache of unknown field layout. */
function entityTitle(cache: unknown, id: string): string | undefined {
  if (typeof cache !== 'object' || cache === null || !('byId' in cache) || !(cache.byId instanceof Map)) return undefined
  const entity: unknown = cache.byId.get(id)
  if (typeof entity !== 'object' || entity === null) return undefined
  if ('title' in entity && typeof entity.title === 'string') return entity.title
  return 'name' in entity && typeof entity.name === 'string' ? entity.name : undefined
}

/**
 * Create the inject face of the Inbox page and start loading the `inbox` and `person` kinds once.
 * @param store - the workspace store of the signed-in member.
 * @returns the container; create it once per store and reuse it for every mount.
 */
export function createInboxContainer(store: WorkspaceStore): InboxContainer {
  void store.load('inbox')
  void store.load('person')
  const loose = store as { load(kind: string): Promise<void> }
  void loose.load('task')
  void loose.load('project')
  void loose.load('allowance')
  const slices = {
    task: store.select(state => (state.kinds as Readonly<Record<string, unknown>>).task),
    project: store.select(state => (state.kinds as Readonly<Record<string, unknown>>).project),
  }
  const schedules = store.select(state => (state.kinds as Readonly<Record<string, unknown>>).schedule)
  return {
    runAgain: async (id) => {
      // One action runs both rule kinds, and the alert names only the rule.
      await loose.load('schedule')
      const kind = entityTitle(schedules.getSnapshot(), id) === undefined ? 'automation' : 'schedule'
      return store.act('runNow', { kind, id })
    },
    history: async (id) => {
      const read = await store.activity({ entityKind: 'inbox', entityId: brandString<EntityId>(id), limit: 30 })
      if (!read.ok) return []
      return read.value.items.map(row => ({ id: row.id, actor: row.actor.id, key: row.text.key, at: row.at })).toReversed()
    },
    titleOf: (kind, id) => entityTitle(slices[kind].getSnapshot(), id),
    hooks: {
      inbox: store.selectKind('inbox'),
      items: store.project('inbox', item => item),
      allowances: store.select(state => (state.kinds as Readonly<Record<string, unknown>>).allowance),
      people: store.project('person', person => person),
    },
    act: (name, input) => store.act(name, input),
    refetch: async () => {
      await store.refetch('inbox')
      await store.refetch('person')
    },
  }
}
