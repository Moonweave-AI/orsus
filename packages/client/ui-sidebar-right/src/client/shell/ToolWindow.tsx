/** The element that holds one sidebar tab's body, moved between the panel and the tab's own window, and the panel's notices. */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, IconCloseOutlineRegular, IconPanelRightOpenOutlineRegular, OverlayDocumentProvider,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './ToolWindow.module.css'

/** Append the body's element to the window, or to its place in the panel, before the body's own effects run. */
function Placement({ host, home, target }: {
  readonly host: HTMLElement
  readonly home: RefObject<HTMLDivElement>
  readonly target: Document | undefined
}): null {
  useLayoutEffect(() => {
    if (target === undefined) {
      // The sibling before this component has attached its element by now.
      (home.current as HTMLDivElement).append(host)
      return () => { host.remove() }
    }
    const frame = target.createElement('main')
    frame.className = css.window as string
    frame.setAttribute('data-sidebar-right-window', '')
    frame.append(host)
    target.body.append(frame)
    return () => { frame.remove() }
  }, [host, home, target])
  return null
}

/**
 * Render a tab body into one element that moves between the panel and the tab's own window, so the body keeps
 * its state. Menus and dialogs inside it open in the document that shows it.
 * @param props - the window's document while the tab is in one, the tab title used as the window title, and the body.
 * @returns the body's place in the panel and the portal into the moving element.
 */
export function TabContainer({ target, title, children }: {
  readonly target: Document | undefined
  readonly title: string
  readonly children: ReactNode
}): ReactNode {
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.style.display = 'contents'
    return element
  })
  const home = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (target !== undefined) target.title = `${title} · Orsus` }, [target, title])
  return <>
    <div ref={home} style={{ display: 'contents' }} />
    <Placement host={host} home={home} target={target} />
    {createPortal(<OverlayDocumentProvider value={target}>{children}</OverlayDocumentProvider>, host)}
  </>
}

/**
 * Say in the panel that the tab is open in its own window.
 * @param props - localized copy and the command that closes the window.
 * @returns the message and its return button.
 */
export function DetachedNotice({ t, onReturn }: PropsLocale<'sidebarRight'> & { readonly onReturn: () => void }): ReactNode {
  return (
    <div className={css.detached} data-sidebar-right-detached="">
      <span>{t('window.detached')}</span>
      <Button variant="secondary" size="sm" icon={<IconPanelRightOpenOutlineRegular size={14} />} onClick={onReturn}>
        {t('menu.windowReturn')}
      </Button>
    </div>
  )
}

/**
 * Report that the browser blocked the window.
 * @param props - localized copy and the dismissal.
 * @returns the alert above the tab body.
 */
export function BlockedNotice({ t, onDismiss }: PropsLocale<'sidebarRight'> & { readonly onDismiss: () => void }): ReactNode {
  return (
    <div role="alert" className={css.blocked}>
      <span>{t('window.blocked')}</span>
      <Button size="xs" aria-label={t('window.dismiss')} onClick={onDismiss} icon={<IconCloseOutlineRegular size={14} />} />
    </div>
  )
}
