/** App frame (P1): sidebar, strictly hierarchical TopBar breadcrumb (`HierarchyBar`), main outlet, and Notion-style `SidePeekHost`. */
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { IconChevronRight, cx } from '../ds/index.ts'
import { IconWifiOff, IconMenu } from './_pending/icons.tsx'
import { shared } from '../shared.ts'
import { loc, useLang, useT } from '../i18n/index.ts'
import { getSp } from '../store/domains/space.ts'
import { dmPartnerIdOf, isDmChannel } from '../screens/channels/dmHelper.ts'
import { usePeople, useStore } from '../store/index.ts'
import { Sidebar } from './Sidebar.tsx'
import { CommandPalette } from './CommandPalette.tsx'
import { NotBuilt } from './NotBuilt.tsx'
import { ALL_NAV, TAB_BAR, isActive } from './nav.ts'
import { setDrawer, useChrome } from './chrome.ts'
import { matchScreen } from './registry.ts'
import { navigate, useRoute } from './router.ts'
import { ScreenIdContext } from './screenState.tsx'
import { SidePeekHost, buildHierarchyCrumbs, type HierarchyCrumb } from './SidePeek.tsx'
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

function useCrumbsBuilder(): (path: string, fileParam?: string) => HierarchyCrumb[] {
  const lang = useLang()
  const state = useStore((s) => s)
  const people = usePeople()

  return useCallback((path: string, fileParam?: string): HierarchyCrumb[] => {
    const sp = state.c.spaces.find((x) => x.id === state.currentSpaceId)
    const dbs = getSp(state.sp).databases
    return buildHierarchyCrumbs(path, lang, {
      spaceName: sp ? loc(sp.name, lang) : '',
      pageTitle: (id) => { const p = state.c.pages.find((x) => x.id === id); return p ? loc(p.title, lang) : undefined },
      dbName: (id) => { const d = dbs.find((x) => x.id === id); return d ? loc(d.name, lang) : undefined },
      projectName: (id) => { const p = state.c.projects.find((x) => x.id === id); return p ? loc(p.name, lang) : undefined },
      taskKey: (id) => state.c.tasks.find((x) => x.id === id)?.key,
      channelLabel: (id) => {
        if (id.startsWith('dm-')) {
          const pid = id.slice(3)
          const person = people.find((p) => p.id === pid)
          return person ? loc(person.name, lang) : id
        }
        const ch = state.c.channels.find((c) => c.id === id)
        if (!ch) return undefined
        if (isDmChannel(ch)) {
          const pid = dmPartnerIdOf(ch, state.meId)
          const person = people.find((p) => p.id === pid)
          return person ? loc(person.name, lang) : id
        }
        return '#' + loc(ch.name, lang)
      },
      sessionTitle: (id) => { const s = state.c.sessions.find((x) => x.id === id); return s ? loc(s.title, lang) : undefined },
      dashboardName: (id) => { const d = state.c.dashboards.find((x) => x.id === id); return d ? loc(d.name, lang) : undefined },
      residentName: (id) => { const r = state.c.residents.find((x) => x.id === id); return r ? loc(r.name, lang) : undefined },
      filePath: fileParam,
    })
  }, [state, people, lang])
}

/** Strictly hierarchical top bar breadcrumb (e.g. `协作与组织 > 首页`, `协作与组织 > 组织与智能体`, `Space > 月织科技 > ...`). */
function HierarchyBar({ crumbsFor }: { crumbsFor: (path: string, fileParam?: string) => HierarchyCrumb[] }) {
  const route = useRoute()
  const lang = useLang()
  if (route.path.startsWith('/settings') || route.path.startsWith('/entry')) return null
  const fileParam = route.query.get('open') ?? undefined
  const crumbs = crumbsFor(route.path, fileParam)
  if (crumbs.length === 0) return null

  return (
    <nav className={css.trailBar} aria-label={lang === 'zh' ? '层级路径' : 'Breadcrumb'}>
      <div className={css.trailCrumbs}>
        {crumbs.map((c, idx) => {
          const isLast = idx === crumbs.length - 1
          return (
            <span key={idx} className={css.trailSeg}>
              {!isLast && c.to ? (
                <button type="button" className={css.trailLink} onClick={() => { navigate(c.to!) }}>{c.label}</button>
              ) : (
                <span className={isLast ? css.trailCur : undefined}>{c.label}</span>
              )}
              {!isLast && <IconChevronRight size={12} className={css.trailSep} />}
            </span>
          )
        })}
      </div>
    </nav>
  )
}

export function AppFrame() {
  const { drawer } = useChrome()
  const prefs = usePrefs()
  const t = useT()
  const route = useRoute()
  const crumbsFor = useCrumbsBuilder()
  if (matchScreen(route.path)?.screen.chrome === 'none') return <div className={css.full}><Outlet /></div>
  return (
    <div className={css.frame} data-collapsed={prefs.sidebarCollapsed ? '' : undefined} data-drawer={drawer ? '' : undefined}>
      <div className={css.sidebarWrap}><Sidebar /></div>
      {drawer && <div className={css.scrim} onClick={() => { setDrawer(false) }} aria-hidden="true" />}
      <div className={css.shellBar}><button type="button" className={css.menuBtn} aria-label={t('shell.openMenu')} onClick={() => { setDrawer(true) }}><IconMenu size={18} /></button><span>{t('shell.brand')}</span></div>
      <main className={css.panel} id="main" aria-label={t('shell.mainContent')}>
        <OfflineBar />
        <HierarchyBar crumbsFor={crumbsFor} />
        <Outlet />
      </main>
      <SidePeekHost crumbsFor={(p) => crumbsFor(p)} />
      <TabBar />
      <CommandPalette />
    </div>
  )
}
