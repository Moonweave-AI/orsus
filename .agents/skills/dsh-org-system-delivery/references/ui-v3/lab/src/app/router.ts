/** Hash router (clean hierarchical routing; chronological history trail removed). */
import { useSyncExternalStore } from 'react'

export interface Route { path: string; query: URLSearchParams; raw: string }

function read(): string {
  const h = location.hash.replace(/^#/, '')
  return h === '' ? '/home' : h
}

let cached: { raw: string; route: Route } | null = null
function snapshot(): Route {
  const raw = read()
  if (cached?.raw === raw) return cached.route
  const [path = '/home', qs = ''] = raw.split('?')
  const route = { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(qs), raw }
  cached = { raw, route }
  return route
}

function subscribe(cb: () => void): () => void {
  window.addEventListener('hashchange', cb)
  return () => { window.removeEventListener('hashchange', cb) }
}

let outside = '/home'
const onHash = (): void => {
  const next = snapshot()
  if (!next.raw.startsWith('/settings')) outside = next.raw
}
if (!snapshot().raw.startsWith('/settings')) outside = snapshot().raw
window.addEventListener('hashchange', onHash)

/** Last route outside Settings; the Settings close button returns here. */
export function settingsReturn(): string { return outside }

/** Retained no-op for sidebar links; top bar uses true route hierarchy instead of browsing history. */
export function resetTrail(): void { /* no-op */ }

export function useRoute(): Route { return useSyncExternalStore(subscribe, snapshot) }
export function currentRoute(): Route { return snapshot() }

/** Go to a route (`/work?task=t-1`). Pass `replace` to avoid a history entry. */
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const target = '#' + (to.startsWith('/') ? to : '/' + to)
  if (location.hash === target) return
  if (opts.replace) location.replace(target)
  else location.hash = target
}

/** Update one query parameter on the current route. */
export function setQuery(key: string, value: string | null, opts: { replace?: boolean } = {}): void {
  const r = snapshot()
  const q = new URLSearchParams(r.query)
  if (value == null) q.delete(key)
  else q.set(key, value)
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
