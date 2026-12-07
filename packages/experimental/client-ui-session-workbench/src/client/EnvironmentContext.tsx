/**
 * One-line notice above a tab body that names the environment the Session's Agent is bound to and whether
 * this tab's commands run there. Registered on `sidebar.right.pane.tab.context` for the Terminal kind.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/EnvironmentContext
 */

import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { WorkbenchFetch } from './api.ts'
import { useSessionEnvironment } from './environment.ts'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

/** Services injected into {@link EnvironmentContext}. */
export interface EnvironmentContextInjected {
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch
}

/** Full props received by {@link EnvironmentContext}. */
export type EnvironmentContextProps =
  & PropsRuntime<'sidebar.right.pane.tab.context'>
  & PropsLocale<typeof NS>
  & InjectFace<EnvironmentContextInjected>

/**
 * Draw the environment line for a Session bound to an isolated environment; draw nothing for the Host world.
 * @param props - Session scope, tab information, localized copy, and the optional HTTP carrier.
 * @returns the notice, or nothing while the lookup is pending or the Session is in the Host world.
 */
export function EnvironmentContext(props: EnvironmentContextProps): ReactNode {
  const { sessionId, useTabInfo, fetcher, t } = props
  const { tab } = useTabInfo()
  const state = useSessionEnvironment(sessionId, tab.visible, fetcher)
  if (state.status === 'error') {
    return <div className={css.contextLine} data-tone="warning" role="status" data-workbench-environment="unreachable">{t('terminal.environment.unreachable')}</div>
  }
  if (state.status === 'not-running') {
    return <div className={css.contextLine} data-tone="warning" role="status" data-workbench-environment="not-running">{t('terminal.environment.notRunning')}</div>
  }
  if (state.status !== 'environment') return null
  const { environment } = state
  const inside = environment.terminal === 'environment'
  return (
    <div className={css.contextLine} data-tone={inside ? 'info' : 'warning'} role="status" data-workbench-environment={inside ? 'inside' : 'outside'}>
      {inside
        ? t('terminal.environment.inside', { provider: environment.provider, path: environment.workspacePath })
        : t('terminal.environment.outside', { provider: environment.provider })}
    </div>
  )
}
