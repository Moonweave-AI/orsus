/**
 * Browser page for the organization view benchmark: mounts the shipped organization page on
 * synthetic data behind in-memory ports and samples animation-frame intervals. The Node orchestration bundles this
 * module and drives it with trusted keyboard and pointer input.
 */

import { createRoot, type Root } from 'react-dom/client'
import { useState, type ReactNode } from 'react'
import { createSnapshotStore } from '../../packages/client/store/src/index.ts'
import type { PeekId } from '../../packages/client/ui-layout/src/client/index.ts'
import { bindSnapshotSelector } from '../../packages/client/ui-renderer/src/client/bind.ts'
import type { SpaceMemberDirectory, UiSpaceMembers } from '../../packages/client/ui-space/src/client/member-directory.ts'
import type { OrgChartPort } from '../../packages/experimental/client-ui-org/src/chart/port.ts'
import { OrgDrawer } from '../../packages/experimental/client-ui-org/src/page/drawers/OrgDrawer.tsx'
import { createOrgDrafts } from '../../packages/experimental/client-ui-org/src/page/drawers/shared.tsx'
import { entityId, type OrgEntity } from '../../packages/experimental/client-ui-org/src/page/entity.ts'
import { en as orgEn } from '../../packages/experimental/client-ui-org/src/page/locales.ts'
import type {} from '../../packages/experimental/client-ui-org/src/page/mount.ts'
import { createOrgData, type OrgDataStore, type OrgRosterPort } from '../../packages/experimental/client-ui-org/src/page/org-data.ts'
import { INITIAL_VIEW, OrgPage, type OrgViewState } from '../../packages/experimental/client-ui-org/src/page/OrgPage.tsx'
import { syntheticChart, syntheticDirectory, syntheticRoster } from './synthetic-views.client.ts'

function translator(dictionary: Readonly<Record<string, string>>): (key: string, params?: Record<string, unknown>) => string {
  return (key: string, params?: Record<string, unknown>) =>
    (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => name in (params ?? {}) ? String(params?.[name]) : match)
}

let frames: number[] = []
let frameHandle = 0
let last = 0
let root: Root | null = null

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
  mount(_kind: 'org-chart'): void {
    root?.unmount()
    root = createRoot(document.getElementById('root') as HTMLElement)
    const page: ReactNode = organizationPage()
    root.render(<div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>{page}</div>)
  },
  /** Begin recording animation-frame intervals; the first interval starts at this call. */
  startFrames(): void {
    frames = []
    last = performance.now()
    frameHandle = requestAnimationFrame(tick)
  },
  /** Stop recording. @returns frame intervals in milliseconds. */
  stopFrames(): { readonly frames: number[] } {
    cancelAnimationFrame(frameHandle)
    return { frames: [...frames] }
  },
}

Object.assign(window, { orgViewsHarness: harness })
