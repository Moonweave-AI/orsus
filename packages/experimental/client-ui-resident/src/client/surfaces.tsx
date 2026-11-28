/** The agent side peek, the agent page, the creation dialog, and the `uiResidentAgents` service. */

import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { Crumb, MainPanelId, PeekId, PeekKind, PeekOwnerProps } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { brandString } from '@moonweaveai/dsh-brand'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import { Modal } from '@moonweaveai/dsh-client-ui-primitives'
import { AgentCreateDialog } from '../agent/AgentCreateDialog.tsx'
import { ResidentProfile, type ResidentProfileInjected } from '../profile/ResidentProfile.tsx'
import type { ProfileTranslate } from '../profile/model.ts'
import { NS } from './locales.ts'
import type { ResidentAgents } from './seam.ts'
import css from '../profile/ResidentProfile.module.css'

/** Peek kind that shows one agent's profile. */
export const AGENT_PEEK = brandString<PeekKind>('resident')

/** Main panel that shows a peek's expanded agent. */
export const AGENT_PANEL = 'resident-agent' as MainPanelId

/** Browser services these surfaces need. */
export const inject = ['slots', 'locale', 'layout', 'sidePeek', 'breadcrumbs', 'uiSpaceMemberAccess']

/** The agent the full page shows. */
interface Selection {
  readonly residentId: string
}

interface SurfaceInjected extends ResidentProfileInjected {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  /** Name an agent in the headings once it has been read. */
  readonly rename: (residentId: string, name: string) => void
  /** Show an agent in the same surface. */
  readonly showAgent: (residentId: string) => void
}

interface SurfaceProps extends SurfaceInjected {
  readonly t: ProfileTranslate
}

/** Mount a body only while the member has Space access, and remount it when that access changes. */
function MemberScope({ memberAccess, t, children }: {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly t: ProfileTranslate
  readonly children: (accessSignal: AbortSignal) => ReactNode
}): ReactNode {
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const access = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  if (access.signal === undefined || access.signal.aborted) {
    return <p className={css.status} role="status">{t('error.unauthenticated')}</p>
  }
  return <div key={access.revision}>{children(access.signal)}</div>
}

function Agent(props: SurfaceProps & { readonly residentId: string }): ReactNode {
  const { rename, residentId } = props
  return (
    <MemberScope memberAccess={props.memberAccess} t={props.t}>
      {accessSignal => <ResidentProfile {...props} accessSignal={accessSignal}
        onName={(name) => { rename(residentId, name) }} />}
    </MemberScope>
  )
}

function AgentPeek({ id, ...props }: SurfaceProps & PeekOwnerProps): ReactNode {
  return <Agent key={id} {...props} residentId={id} />
}

function AgentPage(props: SurfaceProps & { readonly selection: SnapshotStore<Selection | null> }): ReactNode {
  const { selection } = props
  const selected = useSyncExternalStore(
    listener => selection.subscribe(listener), () => selection.getSnapshot(),
  )
  if (selected === null) return <p className={css.status} role="status">{props.t('page.empty')}</p>
  return <Agent key={selected.residentId} {...props} residentId={selected.residentId} />
}

/** The creation dialog while it is open, over any page. */
function CreateOverlay({ dialog, ...props }: SurfaceProps & { readonly dialog: SnapshotStore<boolean> }): ReactNode {
  const { memberAccess, t } = props
  const open = useSyncExternalStore(listener => dialog.subscribe(listener), () => dialog.getSnapshot())
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const access = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  const close = useCallback(() => { dialog.set(false) }, [dialog])
  if (!open) return null
  if (access.signal === undefined || access.signal.aborted) {
    return <Modal open onClose={close} title={t('create.title')} closeLabel={t('create.close')}>
      <p className={css.status} role="status">{t('error.unauthenticated')}</p>
    </Modal>
  }
  return <AgentCreateDialog key={access.revision} port={props.port} roles={props.roles} drafts={props.drafts}
    loadModels={props.loadModels} resolveText={props.resolveText} openModelSettings={props.openModelSettings}
    accessSignal={access.signal} onClose={close} showAgent={props.showAgent} t={t} />
}

/**
 * Register the agent peek, its full page, the creation dialog, and provide `uiResidentAgents`.
 * @param ctx - Client Context carrying the `inject` services.
 * @param shared - the profile services shared with the slot occupants.
 */
export function registerAgentSurfaces(ctx: Context, shared: () => ResidentProfileInjected): void {
  const t = ctx.locale.bind(NS)
  const selection = createSnapshotStore<Selection | null>(null)
  const names = new Map<string, string>()
  const headings = new Map<PeekId, SnapshotStore<readonly Crumb[]>>()
  const path = (id: string, label: string): readonly Crumb[] => [
    { id: 'group', label: t('crumb.agents') }, { id: `entity:${id}`, label },
  ]
  const agentPath = (id: string) => path(id, names.get(id) ?? t('profile.label'))
  const pagePath = (): readonly Crumb[] => {
    const selected = selection.getSnapshot()
    if (selected === null) return []
    return agentPath(selected.residentId)
  }
  const pageHeading = createSnapshotStore<readonly Crumb[]>(pagePath())
  const refresh = (): void => {
    for (const [id, store] of headings) store.set(agentPath(id))
    pageHeading.set(pagePath())
  }
  const rename = (residentId: string, name: string): void => {
    if (names.get(residentId) === name) return
    names.set(residentId, name)
    refresh()
  }
  const showPage = (next: Selection): void => {
    selection.set(next)
    refresh()
    ctx.layout.selectPanel(AGENT_PANEL)
  }
  ctx.effect(() => {
    let revision = ctx.uiSpaceMemberAccess.getSnapshot().revision
    const stopSelection = selection.subscribe(refresh)
    const stopLocale = ctx.locale.subscribe(refresh)
    // Names read under one identity are never shown to the next.
    const stopAccess = ctx.uiSpaceMemberAccess.subscribe(() => {
      const next = ctx.uiSpaceMemberAccess.getSnapshot().revision
      if (next === revision) return
      revision = next
      names.clear()
      refresh()
    })
    const withdraw = ctx.breadcrumbs.register(AGENT_PANEL, pageHeading)
    return () => { stopSelection(); stopLocale(); stopAccess(); withdraw() }
  }, 'client-ui-resident: agent headings')

  const dialog = createSnapshotStore<boolean>(false)
  const openAgent = (residentId: string): boolean =>
    ctx.sidePeek.open({ kind: AGENT_PEEK, id: brandString<PeekId>(residentId) })
  const agents: ResidentAgents = {
    open: openAgent,
    create: (request) => {
      shared().drafts.prepare(request?.roleId)
      dialog.set(true)
      return true
    },
    subscribe: listener => shared().drafts.subscribe(listener),
  }
  const injected = (showAgent: (residentId: string) => void): SurfaceInjected => {
    const services = shared()
    const openSession = services.workspaceSession
    const openModels = services.openModelSettings
    return {
      ...services,
      // The settings page replaces the main panel, so the peek closes; the draft owner keeps the form.
      openModelSettings: openModels === undefined ? undefined : () => { ctx.sidePeek.close(); openModels() },
      workspaceSession: openSession === undefined ? undefined : (id) => { ctx.sidePeek.close(); openSession(id) },
      memberAccess: ctx.uiSpaceMemberAccess, rename, showAgent,
    }
  }

  ctx.effect(() => ctx.sidePeek.register(AGENT_PEEK, {
    crumbs: (id) => {
      let store = headings.get(id)
      if (store === undefined) {
        store = createSnapshotStore<readonly Crumb[]>(agentPath(id))
        headings.set(id, store)
      }
      return store
    },
    expand: (id) => { showPage({ residentId: id }) },
  }), 'client-ui-resident: agent peek')
  ctx.slots.inject('shell.peek', () => ctx.slots.register({
    name: 'shell.peek', key: AGENT_PEEK, locale: NS,
    inject: () => injected(openAgent),
  }, AgentPeek))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'resident.create-agent', locale: NS,
    inject: () => {
      const openModels = shared().openModelSettings
      return {
        ...injected((residentId) => {
          // A finished creation leaves the dialog and shows the agent, unless the member already closed it.
          if (dialog.getSnapshot()) { dialog.set(false); openAgent(residentId) }
        }),
        // The settings page replaces the main panel, so the dialog closes; the draft owner keeps the fields.
        openModelSettings: openModels === undefined ? undefined : () => { dialog.set(false); openModels() },
        dialog,
      }
    },
  }, CreateOverlay))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: AGENT_PANEL, locale: NS,
    inject: () => ({ ...injected((residentId) => { showPage({ residentId }) }), selection }),
  }, AgentPage))
  ctx.effect(() => ctx.provide('uiResidentAgents', agents), 'client-ui-resident: agent seam')
}
