/** App frame (P1): paper canvas, inset content panel, 248 sidebar / 56 rail, drawer < 1024, tab bar ≤ 760. */
import { useEffect } from 'react'
import { cx } from '../ds/index.ts'
import { IconWifiOff, IconMenu } from './_pending/icons.tsx'
import { useSyncExternalStore } from 'react'
import { shared } from '../shared.ts'
import { useT } from '../i18n/index.ts'
import { Sidebar } from './Sidebar.tsx'
import { CommandPalette } from './CommandPalette.tsx'
import { NotBuilt } from './NotBuilt.tsx'
import { ALL_NAV, TAB_BAR, isActive } from './nav.ts'
import { setDrawer, useChrome } from './chrome.ts'
import { matchScreen } from './registry.ts'
import { useRoute } from './router.ts'
import { ScreenIdContext } from './screenState.tsx'
import { usePrefs } from './usePrefs.ts'
import css from './AppFrame.module.css'

const componentKeys = new WeakMap<object, number>()
let componentSeq = 0
function componentKey(c: object): number {
  let k = componentKeys.get(c)
  if (k === undefined) { k = ++componentSeq; componentKeys.set(c, k) }
  return k
}

function Outlet() {
  const route = useRoute()
  const hit = matchScreen(route.path)
  useEffect(() => { shared.lab.patch({ route: route.raw, screenId: hit?.screen.id ?? '' }) }, [route.raw, hit?.screen.id])
  if (!hit) return <NotBuilt route={route.path} />
  const C = hit.screen.component
  // Screens that share one component (list + peek + composer) keep a single mounted instance across their routes.
  return <ScreenIdContext.Provider value={hit.screen.id}><C key={componentKey(C)} params={hit.params} query={route.query} /></ScreenIdContext.Provider>
}

function TabBar() {
  const t = useT()
  const route = useRoute()
  return (
    <nav className={css.tabbar} aria-label={t('shell.openMenu')}>
      {TAB_BAR.map((id) => {
        const n = ALL_NAV.find((x) => x.id === id)
        if (!n) return null
        const Icon = n.icon
        return <a key={id} href={'#' + n.route} className={cx(css.tab, isActive(n, route.path) && css.tabOn)} aria-current={isActive(n, route.path) ? 'page' : undefined}><Icon size={20} /><span>{t(n.labelKey)}</span></a>
      })}
      <button type="button" className={css.tab} onClick={() => { setDrawer(true) }}><IconMenu size={20} /><span>{t('shell.nav.more')}</span></button>
    </nav>
  )
}

function OfflineBar() {
  const t = useT()
  const offline = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.offline)
  if (!offline) return null
  return <div className={css.offline} role="status"><IconWifiOff size={14} />{t('shell.offline')}</div>
}

export function AppFrame() {
  const { drawer } = useChrome()
  const prefs = usePrefs()
  const t = useT()
  const route = useRoute()
  if (matchScreen(route.path)?.screen.chrome === 'none') return <div className={css.full}><Outlet /></div>
  return (
    <div className={css.frame} data-collapsed={prefs.sidebarCollapsed ? '' : undefined} data-drawer={drawer ? '' : undefined}>
      <div className={css.sidebarWrap}><Sidebar /></div>
      {drawer && <div className={css.scrim} onClick={() => { setDrawer(false) }} aria-hidden="true" />}
      <main className={css.panel} id="main" aria-label={t('shell.mainContent')}>
        <div className={css.shellBar}><button type="button" className={css.menuBtn} aria-label={t('shell.openMenu')} onClick={() => { setDrawer(true) }}><IconMenu size={18} /></button><span>{t('shell.brand')}</span></div>
        <OfflineBar />
        <Outlet />
      </main>
      <TabBar />
      <CommandPalette />
    </div>
  )
}
