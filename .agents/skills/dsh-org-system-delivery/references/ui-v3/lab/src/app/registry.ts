/**
 * Screen registry (LAB-ARCH). Domain builders call `registerScreen` from `src/screens/<area>/index.ts(x)`.
 * Canonical routes live in `routes.ts`.
 */
import type { ComponentType } from 'react'
import { matchPath } from './router.ts'

export type ScreenArea = 'personal' | 'entry' | 'space' | 'work' | 'collab' | 'org' | 'automation' | 'insight' | 'system' | 'foundation'
export interface ScreenMeta {
  flows: string[]
  /** Owning package, e.g. `ui-space`. */
  package: string
  /** Slot / panel id, e.g. `main#teams`. */
  slot: string
  files: { change: string[]; add: string[] }
  remotes: string[]
  status: 'live' | 'ui-gap' | 'be-gap'
  i18nNs: string
  notes?: string
}
export interface ScreenProps { params: Record<string, string>; query: URLSearchParams }
export interface ScreenDef {
  id: string
  /** Route pattern, `/work/task/:id`. */
  route: string
  area: ScreenArea
  /** i18n key (`work.title`) of the screen name shown in the lab index, palette and inspector. */
  title: string
  component: ComponentType<ScreenProps>
  meta: ScreenMeta
  /** Concrete route the lab index opens for parameterized routes (`/work/task/t-1`). */
  sampleRoute?: string
  /** Hide from the lab index (e.g. overlay-only routes). */
  hidden?: boolean
  /** `none` renders the screen full-window, outside the app frame (welcome, sign-in, onboarding). Default `app`. */
  chrome?: 'app' | 'none'
}

const screens = new Map<string, ScreenDef>()
let version = 0
const listeners = new Set<() => void>()
export function registerScreen(def: ScreenDef): void { screens.set(def.id, def); version++; for (const l of listeners) l() }
export function getScreens(): ScreenDef[] { return [...screens.values()] }
export function getScreen(id: string): ScreenDef | undefined { return screens.get(id) }
export function registryVersion(): number { return version }
export function subscribeRegistry(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb) } }

function specificity(route: string): number { return route.split('/').filter(Boolean).reduce((n, seg) => n + (seg.startsWith(':') ? 1 : 10), 0) }
/** Most specific registered screen for a path. */
export function matchScreen(path: string): { screen: ScreenDef; params: Record<string, string> } | null {
  let best: { screen: ScreenDef; params: Record<string, string>; score: number } | null = null
  for (const screen of screens.values()) {
    const params = matchPath(screen.route, path)
    if (!params) continue
    const score = specificity(screen.route)
    if (!best || score > best.score) best = { screen, params, score }
  }
  return best
}
