/** Sidebar (native ui-sidebar): space row, ⌘K row, panel navigation, work tree (Spaces, workspaces with nested Sessions), account launcher. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Menu } from '../ds/index.ts'
import { Avatar, IconChevronDown, IconChevronRight, IconFilter, IconMore, IconPlus, IconSearch, IconSend, IconSettings, IconSidebar, cx, toast } from '../ds/index.ts'
import { IconFolder } from './_pending/icons.tsx'
import { getSp } from '../store/domains/space.ts'
import { shared } from '../shared.ts'
import { actions, useCurrentSpace, useStore } from '../store/index.ts'
import { useFormat, useLoc, useT } from '../i18n/index.ts'
import { NAV_FOOTER, NAV_GROUPS, isActive, type NavItem } from './nav.ts'
import { navigate, resetTrail, useRoute } from './router.ts'
import { ROUTES } from './routes.ts'
import { openPalette, setDrawer } from './chrome.ts'
import { SpaceSwitcher } from './SpaceSwitcher.tsx'
import { usePrefs } from './usePrefs.ts'
import css from './Sidebar.module.css'

const GROUP_KEY = 'cl-v3-navgroups'
function readClosed(): string[] { try { return JSON.parse(localStorage.getItem(GROUP_KEY) ?? '[]') as string[] } catch { return [] } }

function useNarrow(): boolean {
  return useSyncExternalStore((cb) => { const mq = window.matchMedia('(max-width: 1023px)'); mq.addEventListener('change', cb); return () => { mq.removeEventListener('change', cb) } }, () => window.matchMedia('(max-width: 1023px)').matches)
}

function useBadges(): Record<string, number> {
  const needs = useStore((s) => s.c.inbox.filter((i) => !i.deletedAt && i.state === 'open' && i.needsYou).length)
  const chat = useStore((s) => s.c.channels.reduce((n, c) => n + c.unread, 0))
  const workforce = useStore((s) => s.c.requisitions.filter((r) => r.state === 'pending' && !r.deletedAt).length + s.c.offboardings.filter((o) => o.state === 'proposal').length)
  return { needs, chat, workforce }
}

function NavRow({ item, collapsed, badges, path, onGo }: { item: NavItem; collapsed: boolean; badges: Record<string, number>; path: string; onGo: () => void }) {
  const t = useT()
  const Icon = item.icon
  const n = item.badge ? badges[item.badge] ?? 0 : 0
  const active = isActive(item, path)
  const label = t(item.labelKey)
  return (
    <a className={cx(css.item, active && css.active)} href={'#' + item.route} aria-current={active ? 'page' : undefined} title={collapsed ? label : undefined}
      aria-label={n > 0 && collapsed ? `${label}, ${n}` : undefined}
      onClick={() => { resetTrail(); onGo() }}>
      <span className={css.itemIcon}><Icon size={16} /></span>
      <span className={css.itemLabel}>{label}</span>
      {n > 0 && <span className={cx(css.count, item.badge === 'needs' && css.countNeeds)} aria-hidden={collapsed ? undefined : true}>{n}</span>}
    </a>
  )
}

const TREE_KEY = 'cl-v3-spacetree'
const TREE_LIMIT = 6

/** Space tree (`sidebar.workspaces`, Space on top): current Space's pages (one nesting level) and databases. */
function SpaceTree({ onGo }: { onGo: () => void }) {
  const t = useT()
  const loc = useLoc()
  const route = useRoute()
  const space = useCurrentSpace()
  const sid = useStore((s) => s.currentSpaceId)
  const allPages = useStore((s) => s.c.pages)
  const sp = useStore((s) => s.sp)
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(TREE_KEY) === 'open' } catch { return false } })
  useEffect(() => { try { localStorage.setItem(TREE_KEY, open ? 'open' : 'closed') } catch (e) { void e /* storage unavailable: state is per-session */ } }, [open])
  if (!space) return null
  const pages = allPages.filter((p) => p.spaceId === sid && !p.deletedAt)
  const roots = pages.filter((p) => !p.parentId || !pages.some((q) => q.id === p.parentId)).sort((a, b) => b.updatedAt - a.updatedAt)
  const rows = roots.flatMap((p) => [{ page: p, depth: 0 }, ...pages.filter((c) => c.parentId === p.id).map((c) => ({ page: c, depth: 1 }))]).slice(0, TREE_LIMIT)
  const dbs = getSp(sp).databases.filter((d) => d.spaceId === sid)
  const row = (key: string, href: string, icon: string, label: string, depth: number) => (
    <a key={key} className={cx(css.sessionRow, route.path === href && css.active)} href={'#' + href} data-depth={depth} onClick={onGo}>
      <span className={css.treeIcon} aria-hidden="true">{icon}</span><span className={css.sessionTitle}>{label}</span>
    </a>
  )
  return (
    <section className={css.recent} aria-label={loc(space.name)}>
      <div className={css.recentLabel}>{t('shell.spaces')}</div>
      <div className={css.recentHead}>
        <button type="button" className={css.recentToggle} aria-expanded={open} onClick={() => { setOpen(!open) }}>
          {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          <span>{loc(space.name)}</span>
        </button>
        <a className={css.iconBtn} href={'#/space'} aria-label={t('space.home.title')} title={t('space.home.title')} onClick={() => { resetTrail(); onGo() }}><IconFolder size={14} /></a>
      </div>
      {open && (
        <div className={css.recentBody}>
          <div className={css.recentLabel}>{t('space.home.pages')}</div>
          {rows.map(({ page, depth }) => row(page.id, `/space/page/${page.id}`, page.icon, loc(page.title), depth))}
          {pages.length > TREE_LIMIT && <a className={css.treeMore} href={'#/space/pages'} onClick={onGo}>{t('space.home.all', { n: pages.length })}</a>}
          {dbs.length > 0 && <div className={css.recentLabel}>{t('space.home.databases')}</div>}
          {dbs.map((d) => row(d.id, `/space/db/${d.id}`, d.icon, loc(d.name), 0))}
        </div>
      )}
    </section>
  )
}

/** Peer top-level Files & Folders section alongside Space and Sessions (matching native DSH workspace folders + all-type preview). */
function FilesSection({ onGo }: { onGo: () => void }) {
  const t = useT()
  const route = useRoute()
  const space = useCurrentSpace()
  const mounts = space?.mounts ?? []
  return (
    <section className={css.recent} aria-label={t('conv.tab.files')}>
      <div className={css.recentLabel}>{t('conv.tab.files')}</div>
      <div className={css.recentBody}>
        {mounts.length === 0 ? (
          <a className={cx(css.sessionRow, route.path === '/space/files' && css.active)} href="#/space/files" onClick={() => { resetTrail(); onGo() }}>
            <IconFolder size={14} />
            <span className={css.sessionTitle}>{t('conv.tab.files')}</span>
          </a>
        ) : (
          mounts.map((m) => {
            const folderName = m.path.split('/').filter(Boolean).pop() ?? m.path
            return (
              <a key={m.id} className={cx(css.sessionRow, route.path === '/space/files' && css.active)} href="#/space/files" title={m.path} onClick={() => { resetTrail(); onGo() }}>
                <IconFolder size={14} />
                <span className={css.sessionTitle}>{folderName}</span>
                <span className={css.wsCount}>{m.synced ? '✓' : '…'}</span>
              </a>
            )
          })
        )}
      </div>
    </section>
  )
}

const WS_KEY = 'cl-v5-wstree'
const WS_LIMIT = 4
function readWs(): Record<string, boolean> { try { return JSON.parse(localStorage.getItem(WS_KEY) ?? '{}') as Record<string, boolean> } catch { return {} } }

/** Work tree (`sidebar.workspaces`): header with search / filter / new-session icons, then workspaces with their Sessions nested. */
function WorkTree({ onGo }: { onGo: () => void }) {
  const t = useT()
  const loc = useLoc()
  const route = useRoute()
  const sessions = useStore((s) => s.c.sessions.filter((x) => !x.deletedAt && !x.archivedAt))
  const workspaces = useStore((s) => s.c.workspaces.filter((x) => !x.deletedAt))
  const [q, setQ] = useState<string | null>(null)
  const [busyOnly, setBusyOnly] = useState(false)
  const [open, setOpen] = useState<Record<string, boolean>>(readWs)
  const [more, setMore] = useState<Record<string, boolean>>({})
  useEffect(() => { try { localStorage.setItem(WS_KEY, JSON.stringify(open)) } catch (e) { void e /* storage unavailable: state is per-session */ } }, [open])
  const match = (title: string): boolean => q === null || q === '' || title.toLowerCase().includes(q.toLowerCase())
  const visible = (s: (typeof sessions)[number]): boolean => match(loc(s.title)) && (!busyOnly || s.status !== 'idle')
  const rank = (a: (typeof sessions)[number], b: (typeof sessions)[number]): number => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
  const groups = [
    ...workspaces.map((w) => ({ id: w.id, name: w.name, items: sessions.filter((x) => x.workspaceId === w.id).filter(visible).sort(rank) })),
    { id: '__default', name: t('shell.defaultWorkspace'), items: sessions.filter((x) => x.workspaceId === undefined || !workspaces.some((w) => w.id === x.workspaceId)).filter(visible).sort(rank) },
  ].filter((g) => g.items.length > 0 || (q === null && !busyOnly && g.id !== '__default'))
  const filtering = q !== null && q !== '' || busyOnly
  return (
    <section className={css.work} aria-label={t('shell.work')}>
      <div className={css.workHead}>
        <span className={css.workTitle}>{t('shell.work')}</span>
        <button type="button" className={css.iconBtn} aria-label={t('shell.searchWork')} title={t('shell.searchWork')} aria-pressed={q !== null} onClick={() => { setQ(q === null ? '' : null) }}><IconSearch size={14} /></button>
        <button type="button" className={css.iconBtn} aria-label={t('shell.filterWork')} title={t('shell.filterWork')} aria-pressed={busyOnly} onClick={() => { setBusyOnly(!busyOnly) }}><IconFilter size={14} /></button>
        <button type="button" className={css.iconBtn} aria-label={t('shell.newSession')} title={t('shell.newSession')} onClick={() => { navigate(ROUTES.newSession); onGo() }}><IconPlus size={14} /></button>
      </div>
      {q !== null && <input className={css.workSearch} autoFocus value={q} placeholder={t('shell.searchWork')} aria-label={t('shell.searchWork')} onChange={(e) => { setQ(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Escape') setQ(null) }} />}
      <div className={css.recentBody}>
        {groups.length === 0 && <p className={css.recentEmpty}>{filtering ? t('shell.workNoMatch') : t('shell.recentEmpty')}</p>}
        {groups.map((g) => {
          const isOpen = filtering || (open[g.id] ?? true)
          const shown = more[g.id] || filtering ? g.items : g.items.slice(0, WS_LIMIT)
          return (
            <div key={g.id} className={css.wsGroup}>
              <button type="button" className={css.wsRow} aria-expanded={isOpen} onClick={() => { setOpen({ ...open, [g.id]: !isOpen }) }}>
                <IconFolder size={14} /><span className={css.sessionTitle}>{g.name}</span>
                {g.items.length > 0 && <span className={css.wsCount}>{g.items.length}</span>}
              </button>
              {isOpen && shown.map((s) => (
                <a key={s.id} className={cx(css.sessionRow, css.nested, route.path === ROUTES.session(s.id) && css.active)} href={'#' + ROUTES.session(s.id)} onClick={onGo}>
                  <span className={css.dot} data-state={s.status} aria-hidden="true" />
                  <span className={css.sessionTitle}>{loc(s.title)}</span>
                  {s.status !== 'idle' && <span className={css.srOnly}>{s.status === 'running' ? t('shell.running') : t('shell.needsYou')}</span>}
                </a>
              ))}
              {isOpen && !more[g.id] && !filtering && g.items.length > WS_LIMIT && <button type="button" className={cx(css.treeMore, css.nested)} onClick={() => { setMore({ ...more, [g.id]: true }) }}>{t('shell.moreSessions', { n: g.items.length - WS_LIMIT })}</button>}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** Account launcher (`sidebar.settings` seat): the avatar row opens the account menu (Settings, Feedback, Sign out). "More" before sign-in. */
function Identity({ collapsed }: { collapsed: boolean }) {
  const t = useT()
  const f = useFormat()
  const acc = useStore((s) => s.account)
  const [open, setOpen] = useState(false)
  const onSelect = (id: string): void => {
    setOpen(false)
    setDrawer(false)
    if (id === 'settings') navigate(ROUTES.settings)
    else if (id === 'feedback') toast({ title: t('shell.feedback'), body: t('shell.feedbackBody') })
    else if (id === 'signIn') navigate(ROUTES.signIn)
    else if (id === 'out') { void actions.account.signOut().then(() => { navigate(ROUTES.welcome) }) }
  }
  const pct = acc ? Math.min(100, Math.round((acc.used / acc.limit) * 100)) : 0
  const items = [
    ...(acc ? [{ type: 'label' as const, id: 'usage', text: `${t('shell.usageShort', { pct })} · ${t('shell.usageReset', { n: acc.resetsInDays })}` }] : []),
    { id: 'settings', label: t('shell.nav.settings'), icon: <IconSettings size={14} />, shortcut: { keys: ['⌘', ','] } },
    { id: 'feedback', label: t('shell.feedback'), icon: <IconSend size={14} /> },
    { type: 'separator' as const, id: 'sep' },
    acc ? { id: 'out', label: t('shell.signOut'), danger: true } : { id: 'signIn', label: t('shell.signIn') },
  ]
  void f
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} onSelect={onSelect} portal side="top" align="start" className={css.menuAnchor} items={items}
      anchor={(
        <button type="button" className={css.identity} aria-haspopup="menu" aria-expanded={open} aria-label={collapsed ? (acc?.name ?? t('shell.more')) : undefined} onClick={() => { setOpen(!open) }}>
          {acc ? <Avatar kind="human" name={acc.name} size={24} /> : <span className={css.moreIcon}><IconMore size={16} /></span>}
          <span className={css.idName}>{acc ? acc.name : t('shell.more')}</span>
        </button>
      )}
    />
  )
}

/** The app sidebar. `drawer` = rendered as the off-canvas drawer (below 1024px). */
export function Sidebar() {
  const t = useT()
  const route = useRoute()
  const prefs = usePrefs()
  const badges = useBadges()
  const space = useCurrentSpace()
  const [closed, setClosed] = useState<string[]>(readClosed)
  useEffect(() => { try { localStorage.setItem(GROUP_KEY, JSON.stringify(closed)) } catch (e) { void e /* storage unavailable: group state is per-session */ } }, [closed])
  const narrow = useNarrow()
  const collapsed = prefs.sidebarCollapsed && !narrow
  const onGo = () => { setDrawer(false) }
  const toggle = (id: string) => { setClosed((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id])) }
  void space
  return (
    <aside className={css.sidebar} data-collapsed={collapsed ? '' : undefined} aria-label={t('shell.brand')}>
      <div className={css.top}>
        <SpaceSwitcher collapsed={collapsed} />
        <button type="button" className={cx(css.iconBtn, css.collapseBtn)} aria-label={collapsed ? t('shell.expand') : t('shell.collapse')} title={collapsed ? t('shell.expand') : t('shell.collapse')} aria-pressed={collapsed} onClick={() => { shared.prefs.set({ sidebarCollapsed: !collapsed }) }}><IconSidebar size={16} /></button>
      </div>
      <div className={css.quickRow}>
        <button type="button" className={css.search} onClick={() => { setDrawer(false); openPalette() }} aria-label={t('shell.search')} title={collapsed ? t('shell.search') : undefined}>
          <IconSearch size={14} /><span className={css.searchLabel}>{t('shell.search')}</span><kbd className={css.kbd}>⌘K</kbd>
        </button>
        <button type="button" className={cx(css.iconBtn, css.newBtn)} aria-label={t('shell.newSession')} title={t('shell.newSession')} onClick={() => { navigate(ROUTES.newSession); onGo() }}><IconPlus size={15} /></button>
      </div>
      <nav className={css.scroll} aria-label={t('shell.openMenu')}>
        {NAV_GROUPS.map((g) => {
          const isClosed = closed.includes(g.id) && !collapsed && !g.items.some((i) => isActive(i, route.path))
          const single = g.items.length === 1
          return (
            <div key={g.id} className={css.group}>
              {!collapsed && !single && (
                <button type="button" className={css.groupHead} aria-expanded={!isClosed} onClick={() => { toggle(g.id) }}>
                  <span>{t(g.labelKey)}</span><IconChevronDown size={12} className={cx(css.groupChevron, isClosed && css.groupClosed)} />
                </button>
              )}
              {!collapsed && single && <div className={css.groupHead} role="presentation"><span>{t(g.labelKey)}</span></div>}
              {collapsed && <div className={css.railSep} role="presentation" />}
              {!isClosed && g.items.map((item) => <NavRow key={item.id} item={item} collapsed={collapsed} badges={badges} path={route.path} onGo={onGo} />)}
            </div>
          )
        })}
        <div className={css.group}>
          {collapsed ? <div className={css.railSep} role="presentation" /> : <div className={css.divider} role="presentation" />}
          {NAV_FOOTER.map((item) => <NavRow key={item.id} item={item} collapsed={collapsed} badges={badges} path={route.path} onGo={onGo} />)}
        </div>
        {!collapsed && <div className={css.lower}><SpaceTree onGo={onGo} /><FilesSection onGo={onGo} /><WorkTree onGo={onGo} /></div>}
      </nav>
      <div className={css.bottom}>
        <Identity collapsed={collapsed} />
      </div>
    </aside>
  )
}
