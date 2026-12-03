/** Containers: read the workspace store, run actions with undo, and pass props to the prop-driven pages. */

import { useCallback, useEffect, useMemo } from 'react'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-store'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { KindName, StoreResult, WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { CalendarPage } from './calendar/Calendar.tsx'
import type { Translate } from './locales.ts'
import { dayOf } from './model.ts'
import { ProjectsPage } from './projects/Projects.tsx'
import { WorkProvider, buildModel, type Call, type WorkModel } from './projects/model.tsx'
import type { PageState } from './types.ts'

/** Props both containers receive: the store state through the renderer's `hooks` compartment, plus bound callbacks. */
export interface ContainerProps {
  /** Selector hook the renderer synthesizes from the `snapshot` source; the identity selector returns the whole state. */
  readonly useSnapshot: SnapshotSelectorHook<WorkspaceState>
  /** Request a kind once; the store keeps it current. */
  readonly load: (kind: KindName) => void
  /** Run a workspace action. */
  readonly act: (name: string, input: JsonValue, options?: { readonly force?: boolean }) => Promise<StoreResult>
  /** Read one page of the activity log. */
  readonly activity: WorkModel['activity']
  /** Undo one applied activity entry. */
  readonly undo: WorkModel['undo']
  /** Reload every loaded kind. */
  readonly refetch: () => void
  readonly t: Translate
  readonly locale: string
  /** Current time in epoch milliseconds. */
  readonly now: () => number
  /** Optional external subscription to open the New Task or New Project dialog. */
  readonly onCreateRequest?: ((listener: (kind: 'task' | 'project') => void) => () => void) | undefined
  /** Optional callback updating the active project breadcrumb segment. */
  readonly onProjectCrumb?: ((projectName: string | null) => void) | undefined
  /** Optional callback to open an Inbox approval item. */
  readonly openInboxItem?: ((id: string) => void) | undefined
  /** Optional callback to navigate to the Projects panel. */
  readonly openProjects?: (() => void) | undefined
  /** Optional callback to navigate to the Calendar panel. */
  readonly openCalendar?: (() => void) | undefined
  /** Optional callback to open a workspace document by id or title. */
  readonly openDoc?: ((ref: string) => void) | undefined
  /** Optional callback to create/bind and open a Conversation Session for a task run. */
  readonly openTaskSession?: WorkModel['openTaskSession'] | undefined
}

/**
 * Request each kind once and derive the page load state from the required kinds.
 * @param props - container props.
 * @param snapshot - current store state.
 * @param kinds - required kinds that gate page readiness.
 * @param optional - optional cross-area kinds loaded without blocking readiness.
 * @returns `error` when any required kind failed, `loading` until all required kinds are ready, else `ready`.
 */
export function useKinds(
  { load }: ContainerProps,
  snapshot: WorkspaceState,
  kinds: readonly string[],
  optional: readonly string[] = [],
): PageState {
  const key = [...kinds, ...optional].join(',')
  useEffect(() => { for (const kind of key.split(',') as KindName[]) load(kind) }, [load, key])
  const kindsRecord = snapshot.kinds as Readonly<Record<string, { readonly status: string } | undefined>>
  const views = kinds.map(kind => kindsRecord[kind]?.status)
  if (views.includes('error')) return 'error'
  return views.every(status => status === 'ready') ? 'ready' : 'loading'
}

/**
 * Projects page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
export function ProjectsContainer(props: ContainerProps) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['project', 'task', 'label', 'view', 'milestone', 'person'], ['comment', 'attachment', 'run', 'inbox', 'doc'])
  const { act, t, locale, now, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession } = props
  const run =
    useCallback((call: Call, force: boolean):
    Promise<StoreResult> => act(call.action, call.input as JsonValue, force ? { force } : undefined), [act])
  const { activity, undo } = props
  const model = useMemo(
    () => buildModel(snapshot, dayOf(now()), run, t, locale, {
      activity,
      undo,
      ...(openInboxItem === undefined ? {} : { openInboxItem }),
      ...(openProjects === undefined ? {} : { openProjects }),
      ...(openCalendar === undefined ? {} : { openCalendar }),
      ...(openDoc === undefined ? {} : { openDoc }),
      ...(openTaskSession === undefined ? {} : { openTaskSession }),
    }),
    [snapshot, now, run, t, locale, activity, undo, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession],
  )
  return (
    <WorkProvider model={model}>
      <ProjectsPage
        state={state}
        onRetry={props.refetch}
        onCreateRequest={props.onCreateRequest}
        onProjectCrumb={props.onProjectCrumb}
        openDoc={openDoc}
      />
    </WorkProvider>
  )
}

/**
 * Calendar page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
export function CalendarContainer(props: ContainerProps) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['block', 'task', 'project', 'label', 'milestone', 'person'], ['inbox', 'run', 'comment', 'attachment', 'doc'])
  const { act, t, locale, now, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession } = props
  const run = useCallback((call: Call, force: boolean): Promise<StoreResult> => (
    act(call.action, call.input as JsonValue, force ? { force } : undefined)
  ), [act])
  const model = useMemo(
    () => buildModel(snapshot, dayOf(now()), run, t, locale, {
      activity: props.activity,
      undo: props.undo,
      ...(openInboxItem === undefined ? {} : { openInboxItem }),
      ...(openProjects === undefined ? {} : { openProjects }),
      ...(openCalendar === undefined ? {} : { openCalendar }),
      ...(openDoc === undefined ? {} : { openDoc }),
      ...(openTaskSession === undefined ? {} : { openTaskSession }),
    }),
    [snapshot, now, run, t, locale, props.activity, props.undo, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession],
  )
  return (
    <WorkProvider model={model}>
      <CalendarPage state={state} onRetry={props.refetch} openDoc={openDoc} />
    </WorkProvider>
  )
}
