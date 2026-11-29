/**
 * Browser page for the organization view benchmark: mounts the shipped Inbox page and organization page on
 * synthetic data behind in-memory ports and samples animation-frame intervals. The Node orchestration bundles this
 * module and drives it with trusted keyboard and pointer input.
 */

import { createRoot, type Root } from 'react-dom/client'
import { useState, type ReactNode } from 'react'
import { createSnapshotStore } from '../../packages/client/store/src/index.ts'
import type { PeekId } from '../../packages/client/ui-layout/src/client/index.ts'
import { bindSnapshotSelector } from '../../packages/client/ui-renderer/src/client/bind.ts'
import type { SpaceMemberDirectory, UiSpaceMembers } from '../../packages/client/ui-space/src/client/member-directory.ts'
import { Inbox } from '../../packages/experimental/client-ui-home-inbox/src/inbox/Inbox.tsx'
import { en as inboxEn } from '../../packages/experimental/client-ui-home-inbox/src/inbox/locales.ts'
import { createPendingDecisions } from '../../packages/experimental/client-ui-home-inbox/src/inbox/pending-decisions.ts'
import type { InboxPort } from '../../packages/experimental/client-ui-home-inbox/src/inbox/port.ts'
import type { InboxRow } from '../../packages/experimental/client-ui-home-inbox/src/inbox/types.ts'
import type { OrgChartPort } from '../../packages/experimental/client-ui-org/src/chart/port.ts'
import { OrgDrawer } from '../../packages/experimental/client-ui-org/src/page/drawers/OrgDrawer.tsx'
import { createOrgDrafts } from '../../packages/experimental/client-ui-org/src/page/drawers/shared.tsx'
import { entityId, type OrgEntity } from '../../packages/experimental/client-ui-org/src/page/entity.ts'
import { en as orgEn } from '../../packages/experimental/client-ui-org/src/page/locales.ts'
import type {} from '../../packages/experimental/client-ui-org/src/page/mount.ts'
import { createOrgData, type OrgDataStore, type OrgRosterPort } from '../../packages/experimental/client-ui-org/src/page/org-data.ts'
import { INITIAL_VIEW, OrgPage, type OrgViewState } from '../../packages/experimental/client-ui-org/src/page/OrgPage.tsx'
import { GENERATED_AT, syntheticChart, syntheticDirectory, syntheticInbox, syntheticRoster } from './synthetic-views.client.ts'

function translator(dictionary: Readonly<Record<string, string>>): (key: string, params?: Record<string, unknown>) => string {
  return (key: string, params?: Record<string, unknown>) =>
    (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => name in (params ?? {}) ? String(params?.[name]) : match)
}

/**
 * One completed batch decision: wall time from the decide call to the second animation frame after the list reload,
 * and the ids the controller sent to the port.
 */
interface DecideRecord { readonly commitMs: number; readonly ids: readonly string[] }

const decisions: DecideRecord[] = []
let frames: number[] = []
let frameHandle = 0
let last = 0
let root: Root | null = null

/** In-memory Inbox port: `decide` removes the settled rows, and the next `list` call reports the commit time. */
function inboxPort(initial: readonly InboxRow[]): InboxPort {
  let rows = [...initial]
  let decidedAt: number | undefined
  let decidedIds: readonly string[] = []
  return {
    list: () => {
      const view = { generatedAt: GENERATED_AT, viewer: { spaceId: 'bench-space', principalId: 'bench-member' }, items: rows, truncated: false }
      const started = decidedAt
      const ids = decidedIds
      decidedAt = undefined
      if (started !== undefined) {
        // The list answers before React commits; two frames later the reloaded rows are on screen.
        requestAnimationFrame(() => { requestAnimationFrame(() => { decisions.push({ commitMs: performance.now() - started, ids }) }) })
      }
      return Promise.resolve({ ok: true, value: view })
    },
    decide: (request) => {
      decidedAt = performance.now()
      decidedIds = request.ids
      const settled = new Set(request.ids)
      rows = rows.filter(row => !settled.has(row.id))
      return Promise.resolve({ ok: true, value: { settled: request.ids, failed: [] } })
    },
  }
}

/** The Inbox page with the owner its registration gives it. */
function inboxPage(): ReactNode {
  const port = inboxPort(syntheticInbox())
  const access = { signal: new AbortController().signal }
  const pending = createPendingDecisions({
    send: (request, signal) => port.decide(request, signal),
    memberAccess: { getSnapshot: () => access, getIdentity: () => access.signal, subscribe: () => () => {} },
    onSettled: () => {},
    page: window,
  })
  return <Inbox port={port} decisions={pending} t={translator(inboxEn)} />
}

/** The measured interactions only read; a write means the workload left the reading path. */
function unmeasured(): Promise<never> {
  return Promise.reject(new Error('the organization benchmark does not write'))
}

function chartPort(): OrgChartPort {
  const view = syntheticChart()
  return {
    getChart: () => Promise.resolve({ ok: true, value: view }),
    listAssignmentCandidates: () => Promise.resolve({ ok: true, value: [] }),
    createCircle: unmeasured, updateCircle: unmeasured, archiveCircle: unmeasured, restoreCircle: unmeasured,
    createRole: unmeasured, updateRole: unmeasured, setCoordinator: unmeasured, assign: unmeasured, endAssignment: unmeasured, handoffAssignment: unmeasured,
  }
}

function memberDirectory(): UiSpaceMembers {
  const directory: SpaceMemberDirectory = syntheticDirectory()
  return {
    getSnapshot: () => directory,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
    invite: unmeasured, setRole: unmeasured, rename: unmeasured, resetPassword: unmeasured, remove: unmeasured,
    saveDescription: unmeasured,
    openSignIn: () => {},
    adoptPage: () => () => {},
  }
}

/** Page and drawer sources, created once per mount as the page registration does. */
function organizationSources(): { readonly data: OrgDataStore; readonly members: UiSpaceMembers } {
  const access = { signal: new AbortController().signal, revision: 0 }
  const roster = syntheticRoster()
  const rosterPort: OrgRosterPort = { listRoster: () => Promise.resolve({ ok: true, value: roster }) }
  const port = chartPort()
  const data = createOrgData({
    chart: () => port,
    roster: () => rosterPort,
    access: { getSnapshot: () => access, subscribe: () => () => {} },
  })
  return { data, members: memberDirectory() }
}

/** The organization page on its role list, with the team drawer beside it where the shell shows the side peek. */
function organizationPage(): ReactNode {
  const { data, members } = organizationSources()
  const view = createSnapshotStore<OrgViewState>({ ...INITIAL_VIEW, tab: 'roles' })
  const useOrgData = bindSnapshotSelector(data.state)
  const useOrgDirectory = bindSnapshotSelector(members)
  const useOrgView = bindSnapshotSelector(view)
  const useOrgAccess = bindSnapshotSelector(createSnapshotStore({ signal: new AbortController().signal, revision: 0 }))
  const useOrgAgents = bindSnapshotSelector({ getSnapshot: () => null, subscribe: () => () => {} })
  const drafts = createOrgDrafts()
  const watch = (): (() => void) => data.watch()
  const t = translator(orgEn)
  function Organization(): ReactNode {
    const [selected, setSelected] = useState<PeekId>()
    const show = (entity: OrgEntity): void => { setSelected(entityId(entity)) }
    return <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div style={{ flex: 1, minWidth: 0, overflow: 'auto' }}>
        <OrgPage t={t} watch={watch} reload={() => { void data.reload() }}
          setView={(patch) => { view.set({ ...view.getSnapshot(), ...patch }) }} signIn={() => {}} setupSpace={() => {}} show={show}
          openAgent={() => {}} createAgent={() => {}} renderSlot={() => null}
          useOrgData={useOrgData} useOrgDirectory={useOrgDirectory} useOrgView={useOrgView} useOrgAgents={useOrgAgents}
          useOrgAccess={useOrgAccess} />
      </div>
      {selected !== undefined && <aside style={{ width: 360, overflow: 'auto' }}>
        <OrgDrawer id={selected} t={t} watch={watch} reload={data.reload} write={data.write} candidates={data.candidates}
          members={members} drafts={drafts} show={show} replace={show} dismiss={() => { setSelected(undefined) }}
          openPerson={() => {}} createAgent={() => {}}
          useOrgData={useOrgData} useOrgDirectory={useOrgDirectory} useOrgAgents={useOrgAgents} />
      </aside>}
    </div>
  }
  return <Organization />
}

function tick(now: number): void {
  frames.push(now - last)
  last = now
  frameHandle = requestAnimationFrame(tick)
}

/** Handle the Node orchestration calls through `page.evaluate`. */
export const harness = {
  /** Replace the page content with one shipped page over the seeded data. */
  mount(kind: 'inbox' | 'org-chart'): void {
    root?.unmount()
    root = createRoot(document.getElementById('root') as HTMLElement)
    const page: ReactNode = kind === 'inbox' ? inboxPage() : organizationPage()
    root.render(<div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>{page}</div>)
  },
  /** Begin recording animation-frame intervals; the first interval starts at this call. */
  startFrames(): void {
    frames = []
    decisions.length = 0
    last = performance.now()
    frameHandle = requestAnimationFrame(tick)
  },
  /** Read-only completion probe. @returns how many batch decisions have reached their post-reload frame. */
  decisionCount(): number {
    return decisions.length
  },
  /** Stop recording. @returns frame intervals in milliseconds and the batch decision commit times. */
  stopFrames(): { readonly frames: number[]; readonly decisions: DecideRecord[] } {
    cancelAnimationFrame(frameHandle)
    return { frames: [...frames], decisions: [...decisions] }
  },
}

Object.assign(window, { orgViewsHarness: harness })
