/** Live Browser tab title from the Browser store. */
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { IconGlobeOutlineRegular, IconSparkleRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/orsus-client-ui-slots'
import type { BrowserInjected } from '../browser/BrowserController.ts'
import type { DesktopFeed, DesktopFeedState } from '../browser/desktop-feed.ts'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import type { BrowserStore } from '../browser/store.ts'

/** Browser title props assembled by the Sidebar title seat. */
export type BrowserTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsStore<BrowserStore>
  & PropsLocale<'sidebarBrowser'> & InjectFace<BrowserInjected>

/**
 * The page's own icon, or the globe when it has none or it cannot load.
 * @param props - icon address reported by the page.
 * @returns a 16px mark.
 */
export function PageIcon({ url }: { readonly url: string | undefined }): ReactNode {
  const [failed, setFailed] = useState<string>()
  if (url === undefined || failed === url) return <IconGlobeOutlineRegular size={16} />
  return <img src={url} alt="" width={16} height={16} referrerPolicy="no-referrer" onError={() => { setFailed(url) }} />
}

/** Page icon and title, with a mark on a tab agents may use. */
export function BrowserTitle({ useTabInfo, useStore, useBrowserState, desktop, t }: BrowserTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const entry = useStore(state => currentBrowserTarget(state.byTab[tab.id]))
  const guest = useBrowserState(tab.id)?.frame.guest
  return <><PageIcon url={entry?.icon} /><span>{entry?.title ?? tab.title}</span>
    {desktop !== undefined && guest !== undefined && <ShareMark desktop={desktop} guest={guest} label={t('share.on')} />}</>
}

function ShareMark({ desktop, guest, label }: {
  readonly desktop: DesktopFeed
  readonly guest: DesktopFeedState['tabs'][number]['lease']
  readonly label: string
}): ReactNode {
  const tabs = useSyncExternalStore(desktop.subscribe, desktop.getSnapshot).tabs
  return tabs.some(row => row.lease === guest)
    ? <span role="img" aria-label={label} title={label}><IconSparkleRegular size={12} /></span> : null
}
