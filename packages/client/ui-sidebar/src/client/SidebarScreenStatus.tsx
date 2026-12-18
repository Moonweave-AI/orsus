/** Sidebar footer status of a running full-screen session: latest operation and thought, back-to-bar, and stop. */

import { IconFollowsystemOutlineRegular, IconStopFillRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarScreenRunning, SidebarScreenView } from './screen-source.ts'
import css from './SidebarScreenStatus.module.css'

/** Registrant-private injected contract for the `sidebar.footer.action` full-screen status. */
export interface SidebarScreenStatusInjected {
  /** Bring the full-screen bar back in front, expanded from its orb. */
  readonly showScreen: () => void
  /** Stop the running full-screen session. */
  readonly stopScreen: () => void
  /** Reactive full-screen status bound to framework selector hooks. */
  readonly hooks: {
    readonly sidebarScreen: {
      getSnapshot(): SidebarScreenView
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link SidebarScreenStatus} through `sidebar.footer.action`. */
export type SidebarScreenStatusProps =
  PropsRuntime<'sidebar.footer.action'>
  & InjectFace<SidebarScreenStatusInjected>
  & PropsLocale<'sidebar'>

type SidebarTranslate = PropsLocale<'sidebar'>['t']

/**
 * Name the latest computer operation in the sidebar's language.
 * @param operation - Latest operation, or `undefined` before the first one.
 * @param t - Sidebar translator.
 * @returns Localized operation text.
 */
export function describeSidebarScreenOperation(operation: SidebarScreenRunning['operation'], t: SidebarTranslate): string {
  if (operation === undefined) return t('screen.status.noOperation')
  const verb = t(`screen.op.${operation.kind}`)
  return operation.target === undefined ? verb : t('screen.op.target', { verb, target: operation.target })
}

/**
 * Footer status shown while the agent is on this computer, so the session stays visible inside Orsus.
 * Renders nothing in the collapsed rail, where the "Use my screen" button carries the active dot.
 * @param props - Slot width flag, injected status and actions, and sidebar translator.
 * @returns The status block, or `null` when no full-screen session is running.
 */
export function SidebarScreenStatus({ wide, showScreen, stopScreen, useSidebarScreen, t }: SidebarScreenStatusProps) {
  const running = useSidebarScreen(view => view.running)
  if (running === undefined || !wide) return null
  const operation = describeSidebarScreenOperation(running.operation, t)
  const thought = running.thought ?? t('screen.status.thinking')
  return (
    <section
      className={css.container}
      aria-label={t('screen.status.region')}
      data-sidebar-screen-status
      data-phase={running.phase}
    >
      <div className={css.row}>
        <button
          type="button"
          className={css.showButton}
          title={t('screen.status.show')}
          aria-label={`${t(`screen.status.${running.phase}`)} · ${t('screen.status.show')}`}
          onClick={showScreen}
        >
          <span className={css.icon} aria-hidden="true">
            <IconFollowsystemOutlineRegular size={14} />
          </span>
          <span className={css.title}>{t(`screen.status.${running.phase}`)}</span>
        </button>
        <Tooltip label={t('screen.status.stop')} side="top" portal>
          <button
            type="button"
            className={css.stopButton}
            aria-label={t('screen.status.stop')}
            data-screen-status-stop
            onClick={stopScreen}
          >
            <IconStopFillRegular size={12} />
          </button>
        </Tooltip>
      </div>
      <p className={css.line} title={operation} data-screen-status-line="operation">
        {t('screen.status.operation', { text: operation })}
      </p>
      <p className={css.line} title={thought} data-screen-status-line="thought">
        {t('screen.status.thought', { text: thought })}
      </p>
    </section>
  )
}
