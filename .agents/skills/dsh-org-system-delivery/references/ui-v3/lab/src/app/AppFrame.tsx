/** App frame (P1): paper canvas, inset content panel, 248 sidebar / 56 rail, drawer < 1024, tab bar ≤ 760. */
import { useEffect } from 'react'
import { IconChevronLeft, IconChevronRight, cx } from '../ds/index.ts'
import { IconWifiOff, IconMenu } from './_pending/icons.tsx'
import { useSyncExternalStore } from 'react'
import { shared } from '../shared.ts'
import { useLang, useT } from '../i18n/index.ts'
import { Sidebar } from './Sidebar.tsx'
import { CommandPalette } from './CommandPalette.tsx'
import { NotBuilt } from './NotBuilt.tsx'
import { ALL_NAV, TAB_BAR, isActive } from './nav.ts'
import { setDrawer, useChrome } from './chrome.ts'
import { matchScreen } from './registry.ts'
import { jumpTrail, popTrail, routeAreaKey, useRoute, useTrail } from './router.ts'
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

function detailLabelForPath(path: string, lang: 'zh' | 'en', fallback: string): string {
  const zh = lang === 'zh'
  if (path.startsWith('/work/project/')) return zh ? '项目详情' : 'Project'
  if (path.startsWith('/work/task/')) return zh ? '任务详情' : 'Task'
  if (path === '/work/projects/new') return zh ? '新建项目' : 'New project'
  if (path.startsWith('/resident/')) return zh ? '智能体档案' : 'Agent profile'
  if (path.startsWith('/members/person/')) return zh ? '成员详情' : 'Member'
  if (path === '/workforce/hire') return zh ? '招聘智能体' : 'Hire agent'
  if (path.startsWith('/workforce/requisition/')) return zh ? '招聘需求单' : 'Requisition'
  if (path.startsWith('/workforce/probation/')) return zh ? '试用期评审' : 'Probation review'
  if (path.startsWith('/org/role/')) return zh ? '岗位详情' : 'Role'
  if (path.startsWith('/org/circle/')) return zh ? '部门详情' : 'Circle'
  if (path.startsWith('/signals/story/')) return zh ? '信号详情' : 'Signal'
  if (path.startsWith('/dashboards/') && path !== '/dashboards/new') return zh ? '仪表盘详情' : 'Dashboard'
  if (path === '/space/files') return zh ? '文件夹与文件预览' : 'Folders & Files'
  if (path.startsWith('/session/')) return zh ? '智能体会话' : 'Session'
  return fallback
}

function ContextTrailBar() {
  const t = useT()
  const lang = useLang()
  const trail = useTrail()
  const route = useRoute()
  if (trail.length === 0 || route.path.startsWith('/settings') || route.path.startsWith('/entry')) return null
  const prev = trail[trail.length - 1]
  if (!prev) return null
  const curKey = routeAreaKey(route.path)
  const curLabel = detailLabelForPath(route.path, lang, t(curKey))
  const prevLabel = detailLabelForPath(prev.path, lang, t(prev.areaKey))
  const showCur = curLabel !== prevLabel
  return (
    <nav className={css.trailBar} aria-label={t('common.back')}>
      <button type="button" className={css.trailBack} onClick={popTrail}>
        <IconChevronLeft size={14} />
        <span>{t('common.back')} {prevLabel}</span>
      </button>
      <div className={css.trailCrumbs}>
        {trail.map((entry, idx) => {
          const lbl = detailLabelForPath(entry.path, lang, t(entry.areaKey))
          const isLast = idx === trail.length - 1
          return (
            <span key={entry.raw + idx} className={css.trailSeg}>
              <button type="button" className={css.trailLink} onClick={() => { jumpTrail(idx) }}>{lbl}</button>
              {(showCur || !isLast) && <IconChevronRight size={12} className={css.trailSep} />}
            </span>
          )
        })}
        {showCur && <span className={css.trailCur}>{curLabel}</span>}
      </div>
    </nav>
  )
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
      <div className={css.shellBar}><button type="button" className={css.menuBtn} aria-label={t('shell.openMenu')} onClick={() => { setDrawer(true) }}><IconMenu size={18} /></button><span>{t('shell.brand')}</span></div>
      <main className={css.panel} id="main" aria-label={t('shell.mainContent')}>
        <OfflineBar />
        <ContextTrailBar />
        <Outlet />
      </main>
      <TabBar />
      <CommandPalette />
    </div>
  )
}
