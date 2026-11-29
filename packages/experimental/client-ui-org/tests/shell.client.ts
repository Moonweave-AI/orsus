/** The organization pages mounted into a shell against scripted Remotes and member directory. */
import { vi } from 'vitest'
import { act, cleanup } from '@testing-library/react'
import { brandString } from '@moonweaveai/dsh-brand'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { Crumb, PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SpaceMemberDirectory, UiSpaceMembers } from '@moonweaveai/dsh-client-ui-space/client'
import { pagesInject, registerPages } from '../src/client/pages.ts'
import type { OrgChartPort } from '../src/chart/port.ts'
import type { OrgAssignmentView } from '../src/chart/types.ts'
import type { entityId } from '../src/page/entity.ts'
import { DETAIL_PANEL_ID, ORG_PEEK, PANEL_ID } from '../src/page/mount.ts'
import type { OrgRosterPort } from '../src/page/org-data.ts'
import { chart, members as memberRows, roster } from './org.fixture.client.ts'
import { ok } from './support.client.ts'

interface PeekHandlers {
  crumbs(id: PeekId): ObservableSnapshot<readonly Crumb[]>
  expand(id: PeekId): void
}

const runtimes: SlotTestRuntime[] = []

/** Unmount every view and runtime created by {@link setupShell}. */
export async function disposeShells(): Promise<void> {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
}

/** Mount the registered pages into a shell with scripted Remotes. */
export async function setupShell(options: { readonly roster?: boolean } = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const assignment: OrgAssignmentView = { roleId: 'reviewer', memberKind: 'human', memberId: 'new', since: 1 }
  const orgChart = {
    getChart: vi.fn<OrgChartPort['getChart']>(async () => ok(chart)),
    createCircle: vi.fn<OrgChartPort['createCircle']>(async () => ok({ id: 'support' })),
    updateCircle: vi.fn<OrgChartPort['updateCircle']>(async () => ok({ id: 'product' })),
    archiveCircle: vi.fn<OrgChartPort['archiveCircle']>(async () => ok({ id: 'product' })),
    restoreCircle: vi.fn<OrgChartPort['restoreCircle']>(async () => ok({ id: 'product' })),
    createRole: vi.fn<OrgChartPort['createRole']>(async () => ok({ id: 'created' })),
    updateRole: vi.fn<OrgChartPort['updateRole']>(async () => ok({ id: 'lead' })),
    assign: vi.fn<OrgChartPort['assign']>(async () => ok(assignment)),
    endAssignment: vi.fn<OrgChartPort['endAssignment']>(async () => ok(assignment)),
    handoffAssignment: vi.fn<OrgChartPort['handoffAssignment']>(async () => ok(assignment)),
    setCoordinator: vi.fn<OrgChartPort['setCoordinator']>(async () => ok({ id: 'product-coordinator' })),
    listAssignmentCandidates: vi.fn<OrgChartPort['listAssignmentCandidates']>(
      async () => ok([{ kind: 'agent', id: 'res-2', name: 'Drifter' }, { kind: 'human', id: 'grace', name: 'Grace' }])),
  }
  const listRoster = vi.fn<OrgRosterPort['listRoster']>(async () => ok(roster))
  const profile = { residentProfile: { listRoster } }
  runtime.remote.provideNamespaces(options.roster === false ? { orgChart } : { orgChart, ...profile })
  /** Mount the agent roster Remote after the pages. */
  const provideRoster = (): void => { runtime.remote.provideNamespaces(profile) }
  let access = { signal: new AbortController().signal as AbortSignal | undefined, revision: 0 }
  const accessListeners = new Set<() => void>()
  runtime.ctx.provide('uiSpaceMemberAccess', {
    getSnapshot: () => access,
    subscribe: (listener: () => void) => {
      accessListeners.add(listener)
      return () => { accessListeners.delete(listener) }
    },
  })
  const setAccess = (signal: AbortSignal | undefined, revision = access.revision + 1): void => {
    access = { signal, revision }
    for (const listener of accessListeners) listener()
  }
  const withdraw = (): void => { setAccess(undefined) }
  const directory = createSnapshotStore<SpaceMemberDirectory>({
    status: 'ready', spaceId: 'studio', spaceTitle: 'Studio', identity: 'studio:ada', signedInName: null,
    members: [...memberRows], canInvite: true, invitableRoles: ['owner', 'admin', 'member', 'guest'], error: null,
  })
  const adopted: (() => void)[] = []
  const spaceMembers = {
    getSnapshot: () => directory.getSnapshot(),
    subscribe: (listener: () => void) => directory.subscribe(listener),
    refresh: vi.fn(async () => {}),
    invite: vi.fn<UiSpaceMembers['invite']>(async () => ({ ok: true, principalId: 'new' })),
    setRole: vi.fn<UiSpaceMembers['setRole']>(async () => true),
    rename: vi.fn<UiSpaceMembers['rename']>(async () => true),
    resetPassword: vi.fn<UiSpaceMembers['resetPassword']>(async () => true),
    remove: vi.fn<UiSpaceMembers['remove']>(async () => true),
    saveDescription: vi.fn<UiSpaceMembers['saveDescription']>(async () => ({ status: 'saved' })),
    openSignIn: vi.fn(),
    adoptPage: vi.fn((open: () => void) => {
      adopted.push(open)
      return () => { adopted.splice(adopted.indexOf(open), 1) }
    }),
  }
  runtime.ctx.provide('uiSpaceMembers', spaceMembers as never)
  const layout = { selectPanel: vi.fn() }
  runtime.ctx.provide('layout', layout as never)
  const peeks: PeekHandlers[] = []
  const sidePeek = {
    register: vi.fn((_kind: string, handlers: PeekHandlers) => {
      peeks.push(handlers)
      return () => {}
    }),
    open: vi.fn<(peek: { readonly kind: string; readonly id: string }) => boolean>(() => true), back: vi.fn(() => true),
  }
  runtime.ctx.provide('sidePeek', sidePeek as never)
  const crumbs = new Map<string, ObservableSnapshot<readonly Crumb[]>>()
  runtime.ctx.provide('breadcrumbs', { register: vi.fn((panel: string, store: ObservableSnapshot<readonly Crumb[]>) => {
    crumbs.set(panel, store)
    return () => { crumbs.delete(panel) }
  }) } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...pagesInject], apply: registerPages })
  const agentListeners = new Set<() => void>()
  const agents = {
    open: vi.fn(() => true), create: vi.fn(() => true),
    subscribe: vi.fn((listener: () => void) => {
      agentListeners.add(listener)
      return () => { agentListeners.delete(listener) }
    }),
  }
  /** Report an agent change the way the agent drawers do. */
  const changeAgents = (): void => { for (const listener of agentListeners) listener() }
  /** Load the agent drawers; the result unloads them. */
  const provideAgents = async (): Promise<() => Promise<void>> => {
    const fiber = runtime.ctx.plugin((scope) => { scope.provide('uiResidentAgents', agents) })
    await act(async () => { await fiber })
    return () => fiber.dispose()
  }
  const page = () => runtime.renderSlot('main', {}, { entryKey: PANEL_ID }).view
  /** Show one drawer; `unmount` closes it by showing an identity without a subject. */
  const drawer = (id: ReturnType<typeof entityId>) => {
    const slot = runtime.renderSlot('shell.peek', { id }, { entryKey: ORG_PEEK })
    return { ...slot.view, unmount: () => { slot.update({ id: brandString<PeekId>('closed') }) } }
  }
  const detail = () => runtime.renderSlot('main', {}, { entryKey: DETAIL_PANEL_ID }).view
  return {
    runtime, handle, directory, orgChart, listRoster, spaceMembers, adopted, layout, sidePeek, agents,
    provideAgents, provideRoster, page, drawer, detail, withdraw, setAccess, peeks, crumbs, locale, changeAgents,
  }
}

/** One shell created by {@link setupShell}. */
export type Shell = Awaited<ReturnType<typeof setupShell>>
