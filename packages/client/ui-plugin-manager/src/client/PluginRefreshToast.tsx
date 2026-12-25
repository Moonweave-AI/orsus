/** Management feedback hosted outside the Plugins panel's lifetime. */
import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { UNINSTALL_UNDO_MS, type PluginManagerFace } from './manager-store.ts'
import { noticeText, packageText } from './presentation.ts'

/** The controller's shared notice source and dismissal action. */
export type PluginRefreshToastFace = Pick<PluginManagerFace, 'dismissNotice' | 'undoUninstall' | 'resolveText'> & {
  hooks: Pick<PluginManagerFace['hooks'], 'pluginManager'>
}

/** Render inputs bound from the shared controller and plugin dictionary. */
export type PluginRefreshToastProps = InjectFace<PluginRefreshToastFace> & PropsLocale<'pluginManager'>

/**
 * Display refresh and pending uninstall feedback after navigation leaves the Plugins panel.
 * @param props - shared notice hook, dismissal action, and locale seat.
 * @returns the refresh failure toast, or null for other notices.
 */
export function PluginRefreshToast({ usePluginManager, dismissNotice, undoUninstall, resolveText, t }: PluginRefreshToastProps): ReactNode {
  const state = usePluginManager(value => value)
  const pending = state.pendingUninstall
  if (pending != null) {
    const name = packageText(state.packages.find(pkg => pkg.name === pending) ?? { name: pending }, resolveText).title
    return <Toast key={pending} text={t('uninstallPending', { name })} holdMs={UNINSTALL_UNDO_MS}
      actions={[{ label: t('undoUninstall'), onClick: undoUninstall }]} onDone={undoUninstall} />
  }
  if (state.notice?.kind === 'uninstalled') return <Toast key={state.notice.seq} text={noticeText(state.notice, t)} tone="success" onDone={dismissNotice} />
  if (state.notice?.kind !== 'refresh-failed' && !(state.notice?.kind === 'failed' && state.notice.action === 'uninstall')) return null
  return <Toast key={state.notice.seq} text={noticeText(state.notice, t)} icon={<IconWarningOutlineRegular />} onDone={dismissNotice} />
}
