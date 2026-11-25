/** Hash router with a global contextual navigation trail stack so cross-entity hops always have a clear return path. */
import { useSyncExternalStore } from 'react'

export interface Route { path: string; query: URLSearchParams; raw: string }

/** One entry in the contextual return trail. */
export interface TrailEntry { raw: string; path: string; areaKey: string }

function read(): string { const h = location.hash.replace(/^#/, ''); return h === '' ? '/home' : h }
let cached: { raw: string; route: Route } | null = null
function snapshot(): Route {
  const raw = read()
  if (cached?.raw === raw) return cached.route
  const [path = '/home', qs = ''] = raw.split('?')
  const route = { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(qs), raw }
  cached = { raw, route }
  return route
}
function subscribe(cb: () => void): () => void { window.addEventListener('hashchange', cb); return () => { window.removeEventListener('hashchange', cb) } }

/** Map any route path to its owning top-level nav label key. */
export function routeAreaKey(path: string): string {
  if (path === '/home') return 'shell.nav.home'
  if (path.startsWith('/inbox')) return 'shell.nav.inbox'
  if (path.startsWith('/planner')) return 'shell.nav.planner'
  if (path.startsWith('/chat')) return 'shell.nav.chat'
  if (path.startsWith('/org')) return 'shell.nav.org'
  if (path.startsWith('/members') || path.startsWith('/resident')) return 'shell.nav.members'
  if (path.startsWith('/workforce')) return 'shell.nav.workforce'
  if (path.startsWith('/work')) return 'shell.nav.work'
  if (path.startsWith('/goals')) return 'shell.nav.goals'
  if (path.startsWith('/automations')) return 'shell.nav.automations'
  if (path.startsWith('/signals')) return 'shell.nav.signals'
  if (path.startsWith('/dashboards')) return 'shell.nav.dashboards'
  if (path.startsWith('/plugins')) return 'shell.nav.plugins'
  if (path.startsWith('/settings')) return 'shell.nav.settings'
  if (path.startsWith('/session')) return 'shell.sessions'
  if (path.startsWith('/space')) return 'shell.spaces'
  return 'shell.nav.home'
}

/** Root-level paths that own their own top-level view (clicking them in the sidebar resets the trail). */
const ROOT_PATHS = new Set(['/home', '/inbox', '/planner', '/chat', '/org', '/members', '/workforce', '/work', '/work/projects', '/goals', '/automations', '/signals', '/dashboards', '/plugins', '/space'])

let outside = '/home'
let prevRoute = snapshot()
let trail: readonly TrailEntry[] = []
const trailListeners = new Set<() => void>()
const emitTrail = (): void => { for (const fn of trailListeners) fn() }
let skipNextPush = false

const onHash = (): void => {
  const next = snapshot()
  if (!next.raw.startsWith('/settings')) outside = next.raw
  if (skipNextPush) {
    skipNextPush = false
    prevRoute = next
    return
  }
  if (next.path !== prevRoute.path) {
    // Same top-level list + peek/tab doesn't need a trail unless crossing areas or diving into a full detail page.
    const prevArea = routeAreaKey(prevRoute.path)
    const nextArea = routeAreaKey(next.path)
    const isDetailDive = !ROOT_PATHS.has(next.path) && !next.path.startsWith('/settings') && !next.path.startsWith('/entry')
    const isCrossArea = prevArea !== nextArea && !next.path.startsWith('/settings') && !next.path.startsWith('/entry') && !prevRoute.path.startsWith('/entry')
    if (isDetailDive || isCrossArea) {
      // Avoid duplicating if we're returning to an entry already on the stack.
      const existingIdx = trail.findIndex((e) => e.path === next.path)
      if (existingIdx >= 0) {
        trail = trail.slice(0, existingIdx)
      } else if (prevRoute.path !== '/entry/welcome') {
        const entry: TrailEntry = { raw: prevRoute.raw, path: prevRoute.path, areaKey: prevArea }
        const last = trail[trail.length - 1]
        if (last && last.areaKey === prevArea) {
          // Replace consecutive same-area breadcrumb so it never repeats (e.g. Work > Work > Work).
          trail = [...trail.slice(0, -1), entry]
        } else {
          trail = [...trail.slice(-4), entry]
        }
      }
      emitTrail()
    } else if (ROOT_PATHS.has(next.path) && !isCrossArea) {
      if (trail.length > 0) { trail = []; emitTrail() }
    }
  }
  prevRoute = next
}
if (!prevRoute.raw.startsWith('/settings')) outside = prevRoute.raw
window.addEventListener('hashchange', onHash)

/** Last route outside Settings; the Settings close button returns here. */
export function settingsReturn(): string { return outside }

/** Reset the contextual return trail (called when clicking a top-level sidebar destination). */
export function resetTrail(): void {
  if (trail.length === 0) return
  trail = []
  skipNextPush = true
  emitTrail()
}

/** Pop back one step on the contextual return trail. */
export function popTrail(): void {
  const last = trail[trail.length - 1]
  if (!last) return
  trail = trail.slice(0, -1)
  skipNextPush = true
  emitTrail()
  navigate(last.raw)
}

/** Jump back to a specific index on the contextual return trail. */
export function jumpTrail(index: number): void {
  const target = trail[index]
  if (!target) return
  trail = trail.slice(0, index)
  skipNextPush = true
  emitTrail()
  navigate(target.raw)
}

/** Subscribe to the current contextual return trail. */
export function useTrail(): readonly TrailEntry[] {
  return useSyncExternalStore((cb) => { trailListeners.add(cb); return () => { trailListeners.delete(cb) } }, () => trail)
}

export function useRoute(): Route { return useSyncExternalStore(subscribe, snapshot) }
export function currentRoute(): Route { return snapshot() }

/** Go to a route (`/work?task=t-1`). Pass `replace` to avoid a history entry. */
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const target = '#' + (to.startsWith('/') ? to : '/' + to)
  if (location.hash === target) return
  if (opts.replace) { skipNextPush = true; location.replace(target) } else location.hash = target
}
/** Update one query parameter on the current route. */
export function setQuery(key: string, value: string | null, opts: { replace?: boolean } = {}): void {
  const r = snapshot()
  const q = new URLSearchParams(r.query)
  if (value == null) q.delete(key); else q.set(key, value)
  const s = q.toString()
  navigate(r.path + (s ? '?' + s : ''), opts)
}

/** Match `/work/task/:id` against a path. Returns params or null. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean)
  const b = path.split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < a.length; i++) {
    const p = a[i] as string
    const v = b[i] as string
    if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(v)
    else if (p !== v) return null
  }
  return params
}
