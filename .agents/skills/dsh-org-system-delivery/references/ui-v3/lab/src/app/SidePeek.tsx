/**
 * Notion-style Side Peek (`SidePeekHost` + `openPeek`):
 * Cross-module cards (e.g. clicking Inbox / Planner / Org / Tasks / Goals / Dashboards from Home, Inbox, or Dashboards)
 * open in a right-hand sliding Side Peek panel over the current page without losing context.
 * Clicking the top-right Fullscreen icon (`⤢`) navigates into the target screen as a full page.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { IconChevronLeft, IconChevronRight, IconClose } from '../ds/index.ts'
import { IconMaximize } from '../domain/ui-conversation/icons.tsx'
import { useLang } from '../i18n/index.ts'
import { NotBuilt } from './NotBuilt.tsx'
import { matchScreen } from './registry.ts'
import { navigate } from './router.ts'
import { ScreenIdContext } from './screenState.tsx'
import { InSidePeekContext, sidePanelCoordinator } from './sidePanelCoordinator.ts'
import css from './SidePeek.module.css'

let peekStack: string[] = []
const listeners = new Set<() => void>()
const emit = (): void => { for (const fn of listeners) fn() }

export function openPeek(targetRoute: string): void {
  const clean = targetRoute.startsWith('#') ? targetRoute.slice(1) : targetRoute
  const norm = clean.startsWith('/') ? clean : '/' + clean
  if (peekStack.length === 0) {
    sidePanelCoordinator.onPeekOpening()
    peekStack = [norm]
  } else if (peekStack[peekStack.length - 1] !== norm) {
    peekStack = [...peekStack, norm]
  }
  emit()
}

export function stepBackPeek(): void {
  if (peekStack.length > 1) {
    peekStack = peekStack.slice(0, -1)
    emit()
  } else {
    closePeek()
  }
}

export function closePeek(): void {
  if (peekStack.length === 0) return
  peekStack = []
  emit()
}

export function expandPeek(): void {
  const target = peekStack[peekStack.length - 1]
  if (!target) return
  peekStack = []
  emit()
  navigate(target)
}

sidePanelCoordinator.registerPeekCloser(closePeek)

export function usePeekRoute(): string | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => peekStack[peekStack.length - 1] ?? null,
  )
}

export function usePeekDepth(): number {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => peekStack.length,
  )
}

/** Deterministic hierarchical breadcrumb segments for any route path (shared by TopBar and SidePeek). */
export interface HierarchyCrumb {
  label: string
  to?: string | undefined
}

export function buildHierarchyCrumbs(
  path: string,
  lang: 'zh' | 'en',
  lookup: {
    spaceName: string
    pageTitle: (id: string) => string | undefined
    dbName: (id: string) => string | undefined
    projectName: (id: string) => string | undefined
    taskKey: (id: string) => string | undefined
    channelLabel: (id: string) => string | undefined
    sessionTitle: (id: string) => string | undefined
    dashboardName: (id: string) => string | undefined
    residentName: (id: string) => string | undefined
    filePath?: string | undefined
  },
): HierarchyCrumb[] {
  const zh = lang === 'zh'
  const wsGroup: HierarchyCrumb = { label: zh ? '协作与组织' : 'Workspace' }
  const featGroup: HierarchyCrumb = { label: zh ? '团队功能' : 'Team features' }

  if (path === '/home') return [wsGroup, { label: zh ? '首页' : 'Home' }]
  if (path.startsWith('/inbox')) {
    const base: HierarchyCrumb[] = [wsGroup, { label: zh ? '收件箱' : 'Inbox', to: '/inbox' }]
    if (path !== '/inbox') base.push({ label: zh ? '事项详情' : 'Item' })
    return base
  }
  if (path.startsWith('/chat')) {
    const base: HierarchyCrumb[] = [wsGroup, { label: zh ? '消息（频道与私聊）' : 'Messages', to: '/chat' }]
    const id = path.slice('/chat/'.length)
    if (id && id !== 'new') {
      const ch = lookup.channelLabel(id)
      if (ch) base.push({ label: ch })
    }
    return base
  }
  if (path.startsWith('/org')) {
    return [wsGroup, { label: zh ? '组织与智能体' : 'Org & agents', to: '/org' }]
  }
  if (path.startsWith('/memory')) {
    return [wsGroup, { label: zh ? '记忆' : 'Memory', to: '/memory' }]
  }
  if (path.startsWith('/resident/')) {
    const rid = path.slice('/resident/'.length)
    const rName = lookup.residentName(rid) ?? rid
    return [wsGroup, { label: zh ? '组织与智能体' : 'Org & agents', to: '/org' }, { label: rName }]
  }
  if (path.startsWith('/work')) {
    const base: HierarchyCrumb[] = [featGroup, { label: zh ? '项目与任务' : 'Projects & tasks', to: '/work' }]
    if (path === '/work/projects') base.push({ label: zh ? '项目总览' : 'Projects' })
    else if (path.startsWith('/work/project/')) {
      const pid = path.slice('/work/project/'.length)
      base.push({ label: pid === 'new' ? (zh ? '新建项目' : 'New project') : (lookup.projectName(pid) ?? pid) })
    } else if (path.startsWith('/work/task/')) {
      const tid = path.slice('/work/task/'.length)
      base.push({ label: lookup.taskKey(tid) ?? tid })
    } else if (path === '/work/trash') {
      base.push({ label: zh ? '回收站' : 'Trash' })
    }
    return base
  }
  if (path.startsWith('/planner')) return [featGroup, { label: zh ? '日历与排期' : 'Calendar & plan' }]
  if (path.startsWith('/goals')) return [featGroup, { label: zh ? '目标' : 'Goals', to: '/goals' }]
  if (path.startsWith('/automations')) return [featGroup, { label: zh ? '自动化' : 'Automations', to: '/automations' }]
  if (path.startsWith('/dashboards')) {
    const base: HierarchyCrumb[] = [featGroup, { label: zh ? '仪表盘' : 'Dashboards', to: '/dashboards' }]
    const did = path.slice('/dashboards/'.length)
    if (did && did !== 'new') base.push({ label: lookup.dashboardName(did) ?? did })
    return base
  }
  if (path.startsWith('/plugins')) return [{ label: zh ? '插件中心' : 'Plugins', to: '/plugins' }]
  if (path.startsWith('/space')) {
    const base: HierarchyCrumb[] = [
      { label: 'Space', to: '/space' },
      ...(lookup.spaceName ? [{ label: lookup.spaceName, to: '/space' }] : []),
    ]
    if (path.startsWith('/space/page/')) {
      const pid = path.slice('/space/page/'.length)
      base.push({ label: lookup.pageTitle(pid) ?? (zh ? '未命名文档' : 'Untitled') })
    } else if (path.startsWith('/space/db/')) {
      const did = path.slice('/space/db/'.length)
      base.push({ label: lookup.dbName(did) ?? (zh ? '数据库' : 'Database') })
    } else if (path.startsWith('/space/settings')) {
      base.push({ label: zh ? 'Space 设置' : 'Space settings' })
    } else if (path === '/space/trash') {
      base.push({ label: zh ? '回收站' : 'Trash' })
    } else if (path === '/space/all') {
      base.push({ label: zh ? '全部 Space' : 'All Spaces' })
    }
    return base
  }
  if (path.startsWith('/files')) {
    const base: HierarchyCrumb[] = [{ label: zh ? '文件' : 'Files', to: '/files' }]
    if (lookup.filePath) {
      for (const seg of lookup.filePath.split('/').filter(Boolean)) {
        base.push({ label: seg })
      }
    }
    return base
  }
  if (path.startsWith('/session')) {
    const base: HierarchyCrumb[] = [{ label: zh ? '工作会话' : 'Work sessions' }]
    if (path === '/session/new') base.push({ label: zh ? '新建工作会话' : 'New work session' })
    else {
      const sid = path.slice('/session/'.length)
      base.push({ label: lookup.sessionTitle(sid) ?? sid })
    }
    return base
  }
  return [{ label: zh ? '首页' : 'Home', to: '/home' }]
}

export function SidePeekHost({
  crumbsFor,
}: {
  crumbsFor: (path: string) => HierarchyCrumb[]
}) {
  const raw = usePeekRoute()
  const depth = usePeekDepth()
  const lang = useLang()
  const zh = lang === 'zh'
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const peekEnv = useMemo(() => ({ inPeek: true, bodyRef }), [])

  useEffect(() => {
    if (!raw) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closePeek()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [raw])

  // Close peek automatically if the main hash changes from sidebar clicks.
  useEffect(() => {
    const onHash = (): void => { closePeek() }
    window.addEventListener('hashchange', onHash)
    return () => { window.removeEventListener('hashchange', onHash) }
  }, [])

  if (!raw) return null
  const [rawPath = '/home', qs = ''] = raw.split('?')
  const path = rawPath.replace(/\/+$/, '') || '/'
  const query = new URLSearchParams(qs)
  const hit = matchScreen(path)
  const crumbs = crumbsFor(path)
  const Comp = hit?.screen.component

  return (
    <>
      <div className={css.scrim} onClick={closePeek} aria-hidden="true" />
      <aside className={css.panel} role="dialog" aria-modal="true" aria-label={crumbs[crumbs.length - 1]?.label ?? 'Peek'}>
        <header className={css.topBar}>
          <div className={css.crumbs}>
            {depth > 1 && (
              <button
                type="button"
                className={css.iconBtn}
                onClick={stepBackPeek}
                style={{ marginRight: 6 }}
                aria-label={zh ? '返回上一级预览' : 'Back'}
              >
                <IconChevronLeft size={13} />
                <span>{zh ? '返回' : 'Back'}</span>
              </button>
            )}
            {crumbs.map((c, idx) => {
              const last = idx === crumbs.length - 1
              return (
                <span key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                  <span className={`${css.crumbText} ${last ? css.crumbCurrent : ''}`}>{c.label}</span>
                  {!last && <IconChevronRight size={12} />}
                </span>
              )
            })}
          </div>
          <div className={css.controls}>
            <button
              type="button"
              className={css.iconBtn}
              onClick={expandPeek}
              title={zh ? '全屏进入此页面' : 'Open as full page'}
              aria-label={zh ? '全屏进入此页面' : 'Open as full page'}
            >
              <IconMaximize size={13} />
              <span>{zh ? '全屏打开' : 'Full page'}</span>
            </button>
            <button
              type="button"
              className={css.iconBtn}
              onClick={closePeek}
              title={zh ? '关闭侧栏 (Esc)' : 'Close peek (Esc)'}
              aria-label={zh ? '关闭侧栏' : 'Close peek'}
            >
              <IconClose size={14} />
            </button>
          </div>
        </header>
        <div ref={bodyRef} className={css.body}>
          <InSidePeekContext.Provider value={peekEnv}>
            {Comp && hit ? (
              <ScreenIdContext.Provider value={hit.screen.id}>
                <Comp key={raw} params={hit.params} query={query} />
              </ScreenIdContext.Provider>
            ) : (
              <NotBuilt route={path} />
            )}
          </InSidePeekContext.Provider>
        </div>
      </aside>
    </>
  )
}
