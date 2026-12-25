/** Breadcrumbs for restorable selections in the main panel and its tools. */
import { useMemo, useState, type ReactNode } from 'react'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, Tooltip, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { DialogTrailSnapshot, DialogTrailTarget, NavigationDestination } from './navigation-trail.ts'
import type { MainPanelId } from './service.ts'
import css from './AppFrame.module.css'

/** Observable selection history and the command to return to an ancestor. */
export interface ContextTrailBarProps {
  readonly useTrail: SnapshotSelectorHook<readonly NavigationDestination[]>
  /** Restore an ancestor. @param id - Its destination identity. @returns Completion of the restoration. */
  readonly returnTo: (id: string) => Promise<void>
  readonly trailText: PropsLocale<'shortcuts.layout'>['t']
}

/** Frame services required to project the active dialog path. */
export interface DialogContextTrailProps extends Pick<ContextTrailBarProps, 'useTrail' | 'trailText'>,
  Pick<PropsRuntime<'root'>, 'usePanelInfo' | 'useSessions'> {
  readonly useDialogTrail: SnapshotSelectorHook<DialogTrailSnapshot>
  /** Find the active panel's localized label. @param id - selected panel. @returns Its available label. */
  readonly getPanelTrailLabel: (id: MainPanelId) => string | undefined
  /** Execute the selected dialog crumb. @param target - earlier dialog or source page. */
  readonly returnFromDialog: (target: DialogTrailTarget) => Promise<void>
  readonly dialogId: string | undefined
  /** The dialog's visible heading, supplied for its default header. */
  readonly heading: ReactNode
}

/**
 * Present the foreground dialog's return path, including its underlying page.
 * @param props - Committed page and dialog state with the actual dismiss command.
 * @returns Breadcrumbs inside the active dialog.
 */
export function DialogContextTrail({
  dialogId, heading, useTrail, useDialogTrail, usePanelInfo, useSessions, getPanelTrailLabel, returnFromDialog, trailText,
}: DialogContextTrailProps) {
  const pages = useTrail(entries => entries)
  const dialogs = useDialogTrail(state => state)
  const panelId = usePanelInfo(state => state.activePanelId)
  const session = useSessions((state) => {
    const raw = Object.values(state.byId).find(summary => (summary.retainedBy.mainView ?? 0) > 0)?.displayTitle
    return raw !== undefined && raw.trim() !== '' ? raw : undefined
  })
  const panelLabel = panelId === null ? session ?? trailText('trail.conversation') : getPanelTrailLabel(panelId) ?? trailText('trail.source')
  const trail = useMemo(() => {
    const sources = pages.length === 0 ? [{ id: 'page', label: panelLabel }] : pages.map(page => ({ id: `page:${page.id}`, label: page.label }))
    return [...sources, ...dialogs.entries.map(dialog => ({ id: `dialog:${dialog.id}`, label: dialog.label }))]
  }, [pages, dialogs.entries, panelLabel])
  const active = dialogs.entries.at(-1)
  if (active === undefined || (dialogId !== undefined && active.id !== dialogId)) return heading
  if (dialogs.entries.length <= 1 && pages.length === 0 && !dialogs.blocked) return heading
  return <TrailBar trail={trail} trailText={trailText} dialog heading={heading} blocked={dialogs.blocked}
    returnTo={id => returnFromDialog(id === 'page'
      ? { kind: 'page' }
      : id.startsWith('page:') ? { kind: 'page', id: id.slice(5) } : { kind: 'dialog', id: id.slice(7) })} />
}

/**
 * Show and restore previously visited destinations.
 * @param props - History source, restoration command and localized labels.
 * @returns A navigation landmark when an ancestor exists.
 */
export function ContextTrailBar({ useTrail, returnTo, trailText, useDialogTrail, actions, hideEmpty = false }:
  ContextTrailBarProps & Pick<DialogContextTrailProps, 'useDialogTrail'> & { readonly actions?: ReactNode; readonly hideEmpty?: boolean }) {
  const trail = useTrail(entries => entries)
  const blocked = useDialogTrail(state => state.blocked && state.entries.length === 0)
  return <TrailBar trail={trail} returnTo={returnTo} trailText={trailText} blocked={blocked} actions={actions} hideEmpty={hideEmpty} />
}

function TrailBar({ trail, returnTo, trailText: t, dialog = false, heading, blocked, actions, hideEmpty = false }: Pick<ContextTrailBarProps, 'returnTo' | 'trailText'> & {
  readonly actions?: ReactNode
  readonly hideEmpty?: boolean
  readonly trail: readonly Pick<NavigationDestination, 'id' | 'label'>[]
  readonly dialog?: boolean
  readonly heading?: ReactNode
  readonly blocked: boolean
}) {
  const [returning, setReturning] = useState(false)
  const [failure, setFailure] = useState<typeof trail>()
  const inline = heading !== undefined
  const current = trail.at(-1)
  const previous = trail.at(-2)
  if (previous === undefined || current === undefined) {
    if (blocked) return <p className={css.standaloneTrailFailure} role="alert">{t('trail.unavailable')}</p>
    if (hideEmpty) return null
    // A page without a path keeps the top bar so the actions never overlay its header.
    return <div className={css.trailBar} data-window-drag>{actions}</div>
  }

  const restore = async (id: string): Promise<void> => {
    setReturning(true)
    setFailure(undefined)
    try {
      await returnTo(id)
    } catch (_error: unknown) {
      setFailure(trail)
    } finally {
      setReturning(false)
    }
  }

  const back = (
    <Button size="sm" className={css.trailBack} aria-label={inline ? t('trail.back') : undefined}
      disabled={returning} onClick={() => { void restore(previous.id) }}>
      <IconChevronLeftOutlineRegular size={12} className={css.trailArrow} aria-hidden="true" />
      {!inline && t('trail.back')}
    </Button>
  )
  return (
    <nav className={css.trailBar} data-dialog-trail={inline ? 'heading' : dialog || undefined}
      data-window-drag={inline || dialog ? undefined : true}
      aria-label={t('trail.label')} aria-busy={returning}>
      {inline ? <Tooltip label={t('trail.back')} side="bottom" portal>{back}</Tooltip> : back}
      <ol className={css.trailCrumbs}>
        {trail.slice(0, -1).map(entry => (
          <li key={entry.id} className={css.trailSegment}>
            <button type="button" className={css.trailLink} disabled={returning}
              onClick={() => { void restore(entry.id) }}>{entry.label}</button>
            <IconChevronRightOutlineRegular size={12} className={css.trailArrow} aria-hidden="true" />
          </li>
        ))}
        {!inline && <li className={css.trailCurrent} aria-current="page">{current.label}</li>}
      </ol>
      {inline && <div className={css.dialogTrailHeading} aria-current="page">{heading}</div>}
      {(failure === trail || blocked) && <span className={css.trailFailure} role="alert">{t('trail.unavailable')}</span>}
      {actions}
    </nav>
  )
}
