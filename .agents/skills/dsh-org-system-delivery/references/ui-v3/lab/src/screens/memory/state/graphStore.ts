/**
 * Graph Scope, Camera Preservation & Appearance/Physics Preferences Store (`graphStore.ts`).
 * Keeps Global and Local cameras independently saved so transitioning Global <-> Local
 * preserves exact camera coordinates and never disorients spatial memory.
 */
import { useSyncExternalStore } from 'react'

export type GraphScope = 'global' | 'local'
export type GraphColorMode = 'community' | 'neutral'
export type GraphNodeScale = 'degree' | 'uniform'

export interface CameraSnapshot {
  readonly tx: number
  readonly ty: number
  readonly zoom: number
}

export interface GraphAppearancePrefs {
  readonly colorMode: GraphColorMode
  readonly nodeScale: GraphNodeScale
  readonly edgeOpacity: number
}

export interface GraphPhysicsPrefs {
  readonly repulsion: number
  readonly linkDistance: number
  readonly collisionGap: number
}

export interface GraphCommand {
  readonly seq: number
  readonly kind: 'focus-node' | 'fit' | 'zoom-by' | 'reheat'
  readonly nodeId?: string | undefined
  readonly factor?: number | undefined
}

export interface GraphStoreState {
  readonly scope: GraphScope
  readonly localFocusId: string | null
  readonly localHops: 1 | 2 | 3
  readonly expandedIds: readonly string[]
  readonly savedGlobalCamera: CameraSnapshot | null
  readonly savedLocalCamera: CameraSnapshot | null
  readonly fullscreen: boolean
  readonly appearance: GraphAppearancePrefs
  readonly physics: GraphPhysicsPrefs
  readonly command: GraphCommand | null
}

let seq = 0

let state: GraphStoreState = {
  scope: 'global',
  localFocusId: null,
  localHops: 1,
  expandedIds: [],
  savedGlobalCamera: null,
  savedLocalCamera: null,
  fullscreen: false,
  appearance: {
    colorMode: 'community',
    nodeScale: 'degree',
    edgeOpacity: 0.72,
  },
  physics: {
    repulsion: 1.0,
    linkDistance: 1.0,
    collisionGap: 1.0,
  },
  command: null,
}

const listeners = new Set<() => void>()
const emit = (): void => { for (const fn of listeners) fn() }

function patch(partial: Partial<GraphStoreState>): void {
  state = { ...state, ...partial }
  emit()
}

export const graphStore = {
  getState: (): GraphStoreState => state,
  subscribe: (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  },

  enterLocal: (nodeId: string, currentGlobalCamera?: CameraSnapshot): void => {
    patch({
      scope: 'local',
      localFocusId: nodeId,
      localHops: 1,
      expandedIds: [],
      ...(state.scope === 'global' && currentGlobalCamera ? { savedGlobalCamera: currentGlobalCamera } : {}),
      savedLocalCamera: null,
    })
  },

  returnToGlobal: (): void => {
    if (state.scope === 'global') return
    patch({
      scope: 'global',
      expandedIds: [],
    })
  },

  setScope: (scope: GraphScope, fallbackFocusId?: string | null, currentCamera?: CameraSnapshot): void => {
    if (scope === state.scope) return
    if (scope === 'local') {
      const target = state.localFocusId ?? fallbackFocusId ?? null
      if (!target) return
      patch({
        scope: 'local',
        localFocusId: target,
        ...(currentCamera ? { savedGlobalCamera: currentCamera } : {}),
      })
    } else {
      patch({
        scope: 'global',
        ...(currentCamera ? { savedLocalCamera: currentCamera } : {}),
      })
    }
  },

  setLocalHops: (hops: 1 | 2 | 3): void => {
    patch({ localHops: hops })
  },

  expandNodeNeighbors: (nodeId: string, neighborIds: readonly string[]): void => {
    const next = new Set(state.expandedIds)
    next.add(nodeId)
    for (const id of neighborIds) next.add(id)
    patch({ expandedIds: [...next] })
  },

  saveCamera: (scope: GraphScope, cam: CameraSnapshot): void => {
    if (scope === 'global') {
      state = { ...state, savedGlobalCamera: cam }
    } else {
      state = { ...state, savedLocalCamera: cam }
    }
  },

  resetCameras: (): void => {
    patch({ savedGlobalCamera: null, savedLocalCamera: null })
  },

  setFullscreen: (fullscreen: boolean): void => { patch({ fullscreen }) },
  toggleFullscreen: (): void => { patch({ fullscreen: !state.fullscreen }) },

  setAppearance: (partial: Partial<GraphAppearancePrefs>): void => {
    patch({ appearance: { ...state.appearance, ...partial } })
  },

  setPhysics: (partial: Partial<GraphPhysicsPrefs>): void => {
    patch({ physics: { ...state.physics, ...partial } })
  },

  focusNode: (nodeId: string): void => {
    patch({ command: { seq: ++seq, kind: 'focus-node', nodeId } })
  },

  fitToCanvas: (): void => {
    patch({ command: { seq: ++seq, kind: 'fit' } })
  },

  zoomBy: (factor: number): void => {
    patch({ command: { seq: ++seq, kind: 'zoom-by', factor } })
  },

  reheatLayout: (): void => {
    patch({ command: { seq: ++seq, kind: 'reheat' } })
  },
}

export function useGraphStore<T>(selector: (s: GraphStoreState) => T): T {
  return useSyncExternalStore(
    graphStore.subscribe,
    () => selector(graphStore.getState()),
  )
}
