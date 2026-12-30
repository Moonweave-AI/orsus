/** Root-scoped controller for the workspace right Sidebar and independent Assistant sidebar. */
import { useLayoutEffect } from 'react'
import type { HostObservable, InjectFace, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionReference } from '@moonweaveai/orsus-api-session-controller/client'
import type { SidebarSessionViewSnapshot } from '../session-views.ts'
import type {} from '../contract/slots.ts'
import css from './SidebarRight.module.css'

/** Root-only retained Session targets and their committed mount lifetimes. */
export interface RightbarRootInjected {
  readonly hooks: {
    readonly views: HostObservable<readonly SidebarSessionViewSnapshot[]>
    readonly assistantViews: HostObservable<readonly SidebarSessionViewSnapshot[]>
    readonly assistant: HostObservable<{ readonly open: boolean }>
  }
  readonly mountView: (reference: SessionReference) => () => void
  readonly mountAssistantView: (reference: SessionReference) => () => void
}

type RootProps = PropsRuntime<'rightbar'> & PropsRenderSlots<'rightbar.session' | 'rightbar.assistant'> & InjectFace<RightbarRootInjected>

function SessionView({ view, visible, SessionProvider, renderSlot, mountView, width, below }:
  Pick<RootProps, 'SessionProvider' | 'renderSlot' | 'mountView' | 'width' | 'below'>
  & { readonly view: SidebarSessionViewSnapshot; readonly visible: boolean }) {
  useLayoutEffect(() => mountView(view.reference), [mountView, view.reference])
  const active = visible && view.selected
  return <div className={css.session} hidden={!active} data-sidebar-right-session={view.sessionId}>
    <SessionProvider session={view.reference}>
      {renderSlot('rightbar.session', { width, below, active, retainTab: view.retainTab })}
    </SessionProvider>
  </div>
}

function AssistantView({ view, open, SessionProvider, renderSlot, mountAssistantView, width, below }:
  Pick<RootProps, 'SessionProvider' | 'renderSlot' | 'mountAssistantView' | 'width' | 'below'>
  & { readonly view: SidebarSessionViewSnapshot; readonly open: boolean }) {
  useLayoutEffect(() => mountAssistantView(view.reference), [mountAssistantView, view.reference])
  const active = open && view.selected
  return <div className={css.session} hidden={!active} data-sidebar-right-assistant-session={view.sessionId}>
    <SessionProvider session={view.reference}>
      {renderSlot('rightbar.assistant', { width, below, open: active })}
    </SessionProvider>
  </div>
}

/**
 * Render route-scoped workspace right Sidebars (hidden on non-workspace pages and while the
 * independent Assistant sidebar is open) alongside the standalone Assistant sidebar layer.
 * @param props - frame geometry, view targets, route state, and the authorized Session renderer.
 * @returns the workspace right Sidebars and the independent Assistant sidebar.
 */
export function RightbarRoot({ useViews, useAssistantViews, useAssistant, usePanelInfo, ...props }: RootProps) {
  const views = useViews(value => value)
  const assistantViews = useAssistantViews(value => value)
  const assistantOpen = useAssistant(value => value.open)
  const onPage = usePanelInfo(info => info.activePanelId !== null)
  const workspaceVisible = !onPage && !assistantOpen
  return (
    <>
      {views.map(view => <SessionView key={view.sessionId} {...props} view={view} visible={workspaceVisible} />)}
      {assistantViews.map(view => <AssistantView key={`assistant:${view.sessionId}`} {...props} view={view} open={assistantOpen} />)}
    </>
  )
}
