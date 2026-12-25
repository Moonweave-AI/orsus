/**
 * The reminders the Host Schedule service keeps for Sessions, as the Automations page lists them: the catalog, who set
 * each reminder, the Session it belongs to, and its deletion. The Host decides who may read and delete them.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/reminders
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-experimental-client-ui-comms/client'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

type Schedule = Context['remote']['schedule']
type CatalogAnswer = Extract<Awaited<ReturnType<Schedule['catalog']>>, { readonly ok: true }>
type CatalogEntry = CatalogAnswer['value'][number]

/** One reminder row. */
export interface ReminderRow {
  readonly id: CatalogEntry['id']
  readonly sessionId: CatalogEntry['sessionId']
  readonly title: string
  readonly instruction: string
  /** The member who set it, or the agent of its Session; `name` is absent when neither is known. */
  readonly setBy: { readonly kind: 'person' | 'agent'; readonly name?: string | undefined }
  /** Next delivery as an ISO instant; for an ended reminder, its last target. */
  readonly nextAt: string
  readonly state: 'active' | 'paused' | 'review' | 'ended'
  /** Absent while no list of the Sessions names it. */
  readonly sessionTitle?: string | undefined
  /** False when the Session cannot be opened. */
  readonly canOpen: boolean
}

/** What the reminders section reads. `refused` means this viewer may not read reminders, so the section is absent. */
export interface ReminderModel {
  readonly status: 'loading' | 'ready' | 'error' | 'refused'
  readonly rows: readonly ReminderRow[]
}

/** The browser's Session list, as far as a reminder row needs it. */
export interface ReminderSessions {
  getSnapshot(): { readonly byId: Readonly<Record<string, { readonly displayTitle?: string | undefined } | undefined>> }
  subscribe(listener: () => void): () => void
}

/** What {@link ReminderSource} reads and writes through. */
export interface ReminderDeps {
  readonly schedule: Pick<Schedule, 'catalog' | 'delete' | 'setTrashed'>
  readonly store: WorkspaceStore
  readonly sessions: () => ReminderSessions | undefined
  /** Follow the Host's `schedule/changed` notices. */
  readonly subscribeChanged: (listener: () => void) => () => void
  /** Follow Host reconnections. */
  readonly subscribeReset: (listener: () => void) => () => void
}

/** A carrier answers a caller the Host does not admit with HTTP 401 or 403. */
const REFUSAL = /HTTP 40[13]\b/

/** Live reminder list; {@link ReminderSource.start} loads it and follows the Host. */
export class ReminderSource {
  private readonly state = createSnapshotStore<ReminderModel>({ status: 'loading', rows: [] })
  private entries: readonly CatalogEntry[] = []
  private status: ReminderModel['status'] = 'loading'
  private read = 0

  /** @param deps - the Schedule Remote, the workspace store, and the Session list. */
  constructor(private readonly deps: ReminderDeps) {}

  /** The observable the page binds. */
  readonly source: Source<ReminderModel> = {
    getSnapshot: () => this.state.getSnapshot(),
    subscribe: listener => this.state.subscribe(listener),
  }

  /**
   * Load the catalog and follow changes of reminders, Sessions, and people.
   * @returns the disposer that stops following.
   */
  start(): () => void {
    void this.deps.store.load('session')
    const stops = [
      this.deps.subscribeChanged(() => { void this.reload() }),
      this.deps.subscribeReset(() => { void this.reload() }),
      this.deps.store.subscribe(() => { this.publish() }),
      this.deps.sessions()?.subscribe(() => { this.publish() }),
    ]
    void this.reload()
    return () => {
      this.read += 1
      for (const stop of stops) stop?.()
    }
  }

  /** Read the catalog again; a later read supersedes an earlier one that answers late. */
  async reload(): Promise<void> {
    const read = ++this.read
    const answer = await this.deps.schedule.catalog()
    if (read !== this.read) return
    if (answer.ok) {
      this.entries = answer.value
      this.status = 'ready'
    } else if (REFUSAL.test(answer.error.message)) {
      this.entries = []
      this.status = 'refused'
    } else {
      this.status = 'error'
    }
    this.publish()
  }

  /**
   * Delete one reminder; a proposal that still waits for approval is discarded.
   * @param id - reminder of the current list.
   * @returns whether the Host removed it; the list is read again either way.
   */
  async remove(id: ReminderRow['id']): Promise<boolean> {
    const entry = this.entries.find(item => item.id === id)
    if (entry === undefined) return false
    const target = { sessionId: entry.sessionId, id }
    try {
      if (entry.reviewRequired === true) {
        const answer = await this.deps.schedule.setTrashed({ ...target, trashed: true, reviewRequired: true })
        return answer.ok && answer.value.stored
      }
      const answer = await this.deps.schedule.delete(target)
      return answer.ok && answer.value.deleted
    } finally {
      await this.reload()
    }
  }

  private publish(): void {
    const sessions = this.deps.sessions()?.getSnapshot().byId ?? {}
    const work = this.deps.store.view('session').items
    const people = this.deps.store.view('person').items
    const rows = this.entries.map((entry): ReminderRow => {
      const record = work.find(item => item.sessionId === entry.sessionId)
      const listed = sessions[entry.sessionId]
      const recorded = record?.title === entry.sessionId ? undefined : record?.title
      const sessionTitle = recorded === undefined || recorded === '' ? listed?.displayTitle : recorded
      const author = entry.reminder?.from
      const setter = author ?? record?.agent
      const name = people.find(person => person.id === setter)?.name
      return {
        id: entry.id,
        sessionId: entry.sessionId,
        title: entry.title,
        instruction: entry.prompt,
        setBy: { kind: author === undefined ? 'agent' : 'person', ...(name === undefined ? {} : { name }) },
        nextAt: entry.scheduledAt,
        state: entry.status === 'inactive' ? 'ended' : entry.reviewRequired === true ? 'review' : entry.paused === true ? 'paused' : 'active',
        ...(sessionTitle === undefined ? {} : { sessionTitle }),
        canOpen: listed !== undefined,
      }
    }).toSorted((a, b) => Number(a.state === 'ended') - Number(b.state === 'ended') || a.nextAt.localeCompare(b.nextAt))
    this.state.set({ status: this.status, rows })
  }
}
