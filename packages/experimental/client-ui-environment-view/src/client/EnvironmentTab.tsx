/** The Environment tab: the live surface of the Session's bound environment with a Take over toggle. @module */

import { useEffect, type ReactNode } from 'react'
import { Button, SegmentedControl } from '@moonweaveai/cantilune-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-sidebar-right/client'
import type { ViewSurface } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import type { NS } from './locales.ts'
import { ScreencastSurface } from './ScreencastSurface.tsx'
import { VncSurface, type VncViewerFactory } from './VncSurface.tsx'
import css from './environment-view.module.css'

/** Values injected per Session into {@link EnvironmentTab}. */
export interface EnvironmentTabInjected {
  /** Commands and byte pipe of this Session's view. */
  readonly model: EnvironmentViewModel
  /** Viewer factory override for tests. */
  readonly createViewer?: VncViewerFactory | undefined
  /** Reactive state read through `useView`. */
  readonly hooks: { readonly view: HostObservable<EnvironmentViewState> }
}

/** Props of {@link EnvironmentTab}. */
export type EnvironmentTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<EnvironmentTabInjected>

/**
 * Render the Environment tab body.
 * @param props - slot runtime props, locale, and the per-Session model.
 * @returns the toolbar and the surface, or the empty, loading, or error state.
 */
export function EnvironmentTab(props: EnvironmentTabProps): ReactNode {
  const { model, createViewer, t } = props
  const state = props.useView(value => value)
  useEffect(() => {
    model.start()
    return () => { model.dispose() }
  }, [model])

  const environment = state.status?.environment ?? null
  const surfaces = environment?.surfaces ?? []
  const { controlling } = state
  const takenOver = state.takeover !== null
  const connected = state.connection === 'live' || state.connection === 'waiting'
  const failed = state.connection === 'failed' || state.connection === 'ended'

  if (state.phase === 'loading') return <Empty title={t('loading')} loading />
  if (state.phase === 'error') {
    return <Empty title={t('error.status')} action={<Button size="sm" variant="ghost" onClick={() => { model.reload() }}>{t('action.retry')}</Button>} />
  }
  const returnError = state.notice === 'return-log-failed' ? t('error.returnLog')
    : state.notice === 'input-release-failed' ? t('error.inputRelease') : undefined
  if (environment === null || surfaces.length === 0) {
    const emptyBody = environment === null ? t('empty.body') : t('noDisplay.body')
    const body = returnError ?? (state.notice === 'takeover-failed' ? t('error.takeover') : emptyBody)
    return <Empty
      title={environment === null ? t('empty.title') : t('noDisplay.title')} body={body}
      action={takenOver ? (
        <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => { void model.giveBack() }}>{t('action.return')}</Button>
      ) : undefined}
    />
  }

  const notice = state.notice === 'refused' ? t('notice.refused')
    : state.notice === 'takeover-failed' ? t('error.takeover')
      : state.notice === 'takeover-active' ? t('error.takeoverActive')
        : returnError ?? (controlling ? t('notice.paused') : undefined)
  const connection = state.connection === 'connecting' ? t('connection.connecting')
    : state.connection === 'waiting' ? t('connection.waiting')
      : state.connection === 'ended' ? t('connection.ended')
        : state.connection === 'failed' ? t('connection.failed')
          : state.connection === 'unavailable' ? t('connection.unavailable') : undefined
  const label = t(state.surface === 'browser' ? 'screen.browser' : 'screen.desktop')

  return (
    <section className={css.tab} data-environment-view="" data-controlling={controlling ? '' : undefined}>
      <header className={css.toolbar}>
        {surfaces.length > 1 && (
          <SegmentedControl<ViewSurface>
            id="environment-surface" className={css.surfaces} label={t('surface.label')} value={state.surface} disabled={takenOver}
            options={surfaces.map(value => ({ value, label: t(value === 'browser' ? 'surface.browser' : 'surface.desktop') }))}
            onChange={(next) => { model.select(next) }}
          />
        )}
        <span className={css.control} role="status" data-state={takenOver ? 'human' : 'agent'}>
          <span className={css.dot} aria-hidden="true" />
          {t(controlling ? 'control.human' : takenOver ? 'control.paused' : 'control.agent')}
        </span>
        {state.takeover?.claimable === true && (
          <Button size="sm" variant="primary" disabled={state.busy || !connected || state.takeover.surface !== state.surface}
            onClick={() => { void model.takeOver() }}
          >
            {t('action.takeover')}
          </Button>
        )}
        <Button
          className={css.toggle} size="sm" variant={takenOver ? 'outline' : 'primary'} aria-pressed={takenOver}
          disabled={state.busy || (!takenOver && !connected)}
          onClick={() => { void (takenOver ? model.giveBack() : model.takeOver()) }}
        >
          {t(takenOver ? 'action.return' : 'action.takeover')}
        </Button>
      </header>
      {notice !== undefined && <p className={css.notice} role="status">{notice}</p>}
      <div className={css.stage}>
        {state.surface === 'browser' || state.vnc === undefined
          ? (
            <ScreencastSurface
              screen={state.screen} label={label} controlling={controlling}
              send={(input) => { model.send(input) }} blocked={() => { model.blocked() }}
            />
          )
          : (
            <VncSurface
              pipe={state.vnc} label={label} controlling={controlling} createViewer={createViewer}
              onReady={() => { model.desktopReady() }} onFailed={() => { model.desktopFailed() }}
            />
          )}
        {(connection !== undefined && !(state.connection === 'waiting' && state.screen !== undefined)) && (
          <div className={css.overlay}>
            <p>{connection}</p>
            {failed && <Button size="sm" variant="ghost" onClick={() => { model.reconnect() }}>{t('action.reconnect')}</Button>}
          </div>
        )}
      </div>
    </section>
  )
}

/** Centered state with a title, optional body and action. */
function Empty({ title, body, action, loading }: { title: string; body?: string; action?: ReactNode; loading?: boolean }): ReactNode {
  return (
    <div className={css.empty} role="status" aria-busy={loading === true ? true : undefined}>
      <p className={css.emptyTitle}>{title}</p>
      {body !== undefined && <p className={css.emptyBody}>{body}</p>}
      {action}
    </div>
  )
}
