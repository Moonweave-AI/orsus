/**
 * Unsaved agent edits and the unfinished creation, owned by the plugin registration so that closing a side peek,
 * switching panels, or a failed call never discards them.
 */

import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { CreateAgentRequest } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { ResidentProfilePort } from '../client/port.ts'
import { failureMessage, TRANSPORT_FAILURE, type FailureMessage } from '../profile/model.ts'
import { changedFields, EMPTY_VALUES, rebaseValues, sameValues, type AgentValues } from './values.ts'

/** Editing state of one stored agent. */
export interface AgentEdit {
  /** Stored configuration the draft is over; undefined for an agent stored without one. */
  readonly base: AgentValues | undefined
  /** Charter revision of `base`, the `expectedRevision` of the next save. */
  readonly revision: number
  readonly draft: AgentValues
  readonly saving: boolean
  readonly failure?: FailureMessage | undefined
  /** Revision that refused the last save. The draft is unchanged. */
  readonly conflict?: number | undefined
  /** Whether an unsaved draft was moved onto a newer revision. */
  readonly rebased: boolean
  /** Whether the draft shown is the one the last save committed. */
  readonly saved: boolean
}

/**
 * Whether an editor holds unsaved changes.
 * @param edit - editing state.
 * @returns whether the draft differs from the stored configuration.
 */
export function isDirty(edit: AgentEdit): boolean {
  return !sameValues(edit.base ?? EMPTY_VALUES, edit.draft)
}

/** The agent being created. */
export interface AgentCreation {
  readonly requestId: string
  readonly name: string
  /** Chosen vacant role, empty for none. */
  readonly roleId: string
  readonly values: AgentValues
  /**
   * The submitted request while the Host may hold part of its work. A retry sends it unchanged, so the fields
   * cannot be edited until it succeeds or the member starts over.
   */
  readonly pending?: CreateAgentRequest | undefined
  readonly busy: boolean
  readonly failure?: FailureMessage | undefined
  /** The stored, still refused agent of the pending request, when the Host named it. */
  readonly storedResidentId?: string | undefined
}

function emptyCreation(roleId = ''): AgentCreation {
  return { requestId: randomUUID(), name: '', roleId, values: EMPTY_VALUES, busy: false }
}

/** Whether the Host guarantees this refusal stored no agent, or abandoned the creation, so the form can change. */
function releasesRequest(error: RemoteFailure): boolean {
  switch (error.code) {
    case 'gateway/bad-request':
    case 'resident-profile/request-conflict': return true
    // A `charter` refusal can follow the stored agent; every other field is refused before anything is written.
    case 'resident-profile/invalid-agent': return error.details.field !== 'charter'
    case 'resident-profile/role-unavailable': return error.details.residentId === undefined
    case 'resident-profile/lifecycle-conflict': return error.details.reason === 'archived'
    default: return false
  }
}

/** Draft owner shared by the profile, the side peek, and the creation form. */
export class AgentDrafts {
  private readonly edits = new Map<string, SnapshotStore<AgentEdit | null>>()
  private readonly creationStore = createSnapshotStore<AgentCreation>(emptyCreation())
  private readonly listeners = new Set<() => void>()

  /** The creation form's state. */
  readonly creation: ObservableSnapshot<AgentCreation> = this.creationStore

  /**
   * Observe agents created, changed, archived, or restored through these pages.
   * @param listener - called after a committed operation, or one whose outcome is unknown.
   * @returns the disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Tell every subscriber to reread agents. */
  changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * The editing state for one agent. It survives view unmounts while this owner lives.
   * @param residentId - agent.
   * @returns the agent's editing state, null until {@link AgentDrafts.adopt}.
   */
  edit(residentId: string): ObservableSnapshot<AgentEdit | null> {
    return this.editStore(residentId)
  }

  /**
   * Take a freshly read stored configuration, keeping unsaved edits over it. An older read is ignored.
   * @param residentId - agent.
   * @param config - stored configuration, if any.
   * @param revision - its charter revision.
   */
  adopt(residentId: string, config: AgentValues | undefined, revision: number): void {
    const store = this.editStore(residentId)
    const current = store.getSnapshot()
    if (current === null) {
      store.set({ base: config, revision, draft: config ?? EMPTY_VALUES, saving: false, rebased: false, saved: false })
      return
    }
    if (current.saving || revision < current.revision) return
    const unchanged = revision === current.revision
      && sameValues(current.base ?? EMPTY_VALUES, config ?? EMPTY_VALUES)
      && (current.base === undefined) === (config === undefined)
    if (unchanged) return
    const dirty = isDirty(current)
    store.set({
      base: config, revision, saving: false, saved: false, rebased: dirty,
      draft: dirty ? rebaseValues(current.base ?? EMPTY_VALUES, current.draft, config ?? EMPTY_VALUES) : config ?? EMPTY_VALUES,
    })
  }

  /**
   * Replace an agent's draft.
   * @param residentId - agent with adopted state.
   * @param draft - edited configuration.
   */
  change(residentId: string, draft: AgentValues): void {
    const store = this.editStore(residentId)
    const current = store.getSnapshot()
    if (current !== null && !current.saving) store.set({ ...current, draft, saved: false, failure: undefined })
  }

  /**
   * Drop an agent's unsaved edits, so the next read shows the stored configuration.
   * @param residentId - agent.
   */
  discard(residentId: string): void {
    const store = this.editStore(residentId)
    const current = store.getSnapshot()
    if (current === null || current.saving) return
    store.set({
      base: current.base, revision: current.revision, draft: current.base ?? EMPTY_VALUES,
      saving: false, rebased: false, saved: false,
    })
  }

  /**
   * Save the changed parts at the revision the draft is over. A refusal keeps the draft.
   * @param port - controller Remote.
   * @param residentId - agent with adopted state.
   * @returns when the Host has answered.
   */
  async save(port: ResidentProfilePort, residentId: string): Promise<void> {
    const store = this.editStore(residentId)
    const current = store.getSnapshot()
    if (current === null || current.saving || !isDirty(current)) return
    const { draft, revision } = current
    const settle = (patch: Partial<AgentEdit>): void => { store.set({ ...current, saving: false, ...patch }) }
    store.set({ ...current, saving: true, failure: undefined, conflict: undefined, saved: false })
    try {
      const result = await port.updateAgent({ residentId, expectedRevision: revision, ...changedFields(current.base, draft) })
      if (!result.ok) {
        settle({
          failure: failureMessage(result.error),
          conflict: result.error.code === 'resident-profile/revision-conflict'
            ? result.error.details.currentRevision : undefined,
        })
        return
      }
      settle({ base: draft, revision: result.value.revision, rebased: false, saved: true, failure: undefined, conflict: undefined })
    } catch (_error: unknown) {
      // The call returned no result; the draft stays and the reread below shows what the Host stored.
      settle({ failure: TRANSPORT_FAILURE })
    }
    this.changed()
  }

  /**
   * Preselect a role for the next creation. A pending request is left unchanged.
   * @param roleId - vacant role to preselect, if any.
   */
  prepare(roleId: string | undefined): void {
    const current = this.creationStore.getSnapshot()
    if (roleId !== undefined && current.pending === undefined) this.creationStore.set({ ...current, roleId })
  }

  /**
   * Edit the creation form while no request is pending.
   * @param patch - changed fields.
   */
  editCreation(patch: Partial<Pick<AgentCreation, 'name' | 'roleId' | 'values'>>): void {
    const current = this.creationStore.getSnapshot()
    if (current.pending === undefined) this.creationStore.set({ ...current, ...patch, failure: undefined })
  }

  /**
   * Create the agent, or resume the pending request with its original id and fields.
   * @param port - controller Remote.
   * @returns the created agent's id, or undefined when the Host did not confirm it.
   */
  async submit(port: ResidentProfilePort): Promise<string | undefined> {
    const current = this.creationStore.getSnapshot()
    if (current.busy) return undefined
    const request: CreateAgentRequest = current.pending ?? {
      requestId: current.requestId, name: current.name.trim(),
      ...(current.roleId === '' ? {} : { roleId: current.roleId }), ...current.values,
    }
    const started: AgentCreation = { ...current, pending: request, busy: true, failure: undefined }
    this.creationStore.set(started)
    let created: string | undefined
    try {
      const result = await port.createAgent(request)
      if (result.ok) {
        created = result.value.residentId
        this.creationStore.set(emptyCreation())
      } else {
        const released = releasesRequest(result.error)
        this.creationStore.set({
          ...started, busy: false, failure: failureMessage(result.error),
          ...(released ? { pending: undefined, requestId: emptyCreation().requestId, storedResidentId: undefined } : {}),
          ...(result.error.code === 'resident-profile/role-unavailable' && result.error.details.residentId !== undefined
            ? { storedResidentId: result.error.details.residentId } : {}),
        })
      }
    } catch (_error: unknown) {
      // The outcome is unknown, so only the identical request may follow.
      this.creationStore.set({ ...started, busy: false, failure: TRANSPORT_FAILURE })
    }
    this.changed()
    return created
  }

  /** Abandon the pending request and edit the same fields under a new request id. */
  startOver(): void {
    const { name, roleId, values, busy } = this.creationStore.getSnapshot()
    if (!busy) this.creationStore.set({ ...emptyCreation(roleId), name, values })
  }

  /** Clear the creation form. */
  resetCreation(): void {
    if (!this.creationStore.getSnapshot().busy) this.creationStore.set(emptyCreation())
  }

  private editStore(residentId: string): SnapshotStore<AgentEdit | null> {
    let store = this.edits.get(residentId)
    if (store === undefined) {
      store = createSnapshotStore<AgentEdit | null>(null)
      this.edits.set(residentId, store)
    }
    return store
  }
}
