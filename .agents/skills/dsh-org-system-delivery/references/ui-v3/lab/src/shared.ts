/**
 * Process-wide singletons shared between the lab bar (top window) and the app (device iframe).
 * The first window to load creates them on `window.__CL__`; the iframe reuses the parent's.
 */
import type { Accent, ErrorKind, ScreenState } from './store/types.ts'

type Listener = () => void
export class Emitter {
  private ls = new Set<Listener>()
  subscribe = (l: Listener): (() => void) => { this.ls.add(l); return () => { this.ls.delete(l) } }
  emit(): void { for (const l of [...this.ls]) l() }
}

export type Theme = 'light' | 'dark' | 'system'
export type Density = 'compact' | 'default' | 'comfortable'
export type Lang = 'zh' | 'en'
export type Device = 'fit' | 'desktop' | 'laptop' | 'tablet' | 'phone'
export interface Prefs { theme: Theme; accent: Accent; density: Density; lang: Lang; device: Device; inspector: boolean; sidebarCollapsed: boolean; recentOpen: boolean }
export const DEVICE_SIZES: Record<Exclude<Device, 'fit'>, [number, number]> = { desktop: [1440, 900], laptop: [1280, 800], tablet: [1024, 768], phone: [390, 844] }

const PREFS_KEY = 'cl-v3-prefs'
export class PrefsCore extends Emitter {
  state: Prefs = { theme: 'light', accent: 'indigo', density: 'default', lang: 'zh', device: 'fit', inspector: false, sidebarCollapsed: false, recentOpen: false }
  constructor() {
    super()
    try { const raw = localStorage.getItem(PREFS_KEY); if (raw) this.state = { ...this.state, ...(JSON.parse(raw) as Partial<Prefs>) } } catch (e) { void e /* unreadable prefs: keep defaults */ }
  }
  set(patch: Partial<Prefs>): void {
    this.state = { ...this.state, ...patch }
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(this.state)) } catch (e) { void e /* storage unavailable: prefs last for the session only */ }
    this.emit()
  }
}

export type Latency = 'instant' | 'fast' | 'normal' | 'slow'
export interface SimState { latency: Latency; offline: boolean; forceNext: ErrorKind | null; missing: string[]; screenStates: Record<string, ScreenState> }
export class SimCore extends Emitter {
  state: SimState = { latency: 'normal', offline: false, forceNext: null, missing: [], screenStates: {} }
  set(patch: Partial<SimState>): void { this.state = { ...this.state, ...patch }; this.emit() }
  setScreenState(id: string, s: ScreenState): void {
    const next = { ...this.state.screenStates }
    if (s === 'normal') delete next[id]; else next[id] = s
    this.set({ screenStates: next })
  }
}

export interface LabBusState { screenId: string; route: string; flowId: string | null; flowStep: number }
export class LabBus extends Emitter {
  state: LabBusState = { screenId: '', route: '', flowId: null, flowStep: 0 }
  private goers = new Set<(path: string) => void>()
  patch(p: Partial<LabBusState>): void { this.state = { ...this.state, ...p }; this.emit() }
  onGo(cb: (path: string) => void): () => void { this.goers.add(cb); return () => { this.goers.delete(cb) } }
  go(path: string): void { for (const g of [...this.goers]) g(path) }
}

export interface Shared { prefs: PrefsCore; sim: SimCore; lab: LabBus; extra: Record<string, unknown> }
declare global { interface Window { __CL__?: Shared } }

function resolveHost(): Window {
  try { if (window.parent !== window && window.parent.__CL__) return window.parent } catch (e) { void e /* cross-origin parent: act standalone */ }
  return window
}
const host = resolveHost()
if (!host.__CL__) host.__CL__ = { prefs: new PrefsCore(), sim: new SimCore(), lab: new LabBus(), extra: {} }
export const shared: Shared = host.__CL__
/** True when this document is the app running inside the lab's device iframe (or standalone with ?embed=1). */
export const isEmbed = new URLSearchParams(location.search).has('embed') || location.pathname.endsWith('/app.html')
/** URL of the bare app document: the same page with ?embed=1 in dev, the sibling app.html in a static build. */
export function appUrl(hash: string): string {
  return import.meta.env.PROD ? `./app.html?embed=1${hash}` : `${location.pathname}?embed=1${hash}`
}
