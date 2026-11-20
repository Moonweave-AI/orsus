/** Signal source configuration (be-gap: no Remote stores sources yet). Persisted in localStorage, enabled by default. */
import { useSyncExternalStore } from 'react'

export interface SourceCfg { id: string; muted: boolean; custom?: boolean }
const KEY = 'ui-v3.signals.sources'
let state: SourceCfg[] = (() => { try { const v = localStorage.getItem(KEY); return v ? (JSON.parse(v) as SourceCfg[]) : [] } catch (e) { void e /* storage blocked: start empty */; return [] } })()
const subs = new Set<() => void>()
const emit = (): void => { try { localStorage.setItem(KEY, JSON.stringify(state)) } catch (e) { void e /* storage blocked: keep in memory */ } subs.forEach((f) => { f() }) }
const sub = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f) } }

export const sourcesStore = {
  get: (): SourceCfg[] => state,
  setMuted(id: string, muted: boolean): void { state = state.some((s) => s.id === id) ? state.map((s) => (s.id === id ? { ...s, muted } : s)) : [...state, { id, muted }]; emit() },
  add(id: string): void { if (!state.some((s) => s.id === id)) { state = [...state, { id, muted: false, custom: true }]; emit() } },
  remove(id: string): void { state = state.filter((s) => s.id !== id); emit() },
}
export const useSources = (): SourceCfg[] => useSyncExternalStore(sub, sourcesStore.get)
