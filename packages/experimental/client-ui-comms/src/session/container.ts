/** Inject-face container of the Session chrome panel: reactive sources and the action entry point. */

import {
  readPluginEntity, type EntityBase, type KindName, type KindView, type PluginEntityView, type Source, type WorkspaceStore,
} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'

/** One installed plugin or connector as the unified Session permission popover lists it. */
export interface SessionPluginItem extends PluginEntityView {
  readonly group?: string
}

/** Reactive sources the renderer binds to hooks of the panel host. */
export type SessionHooks = {
  /** All work Sessions, with the load state of the kind. */
  readonly workSessions: Source<KindView<SessionEntity>>
  /** Checkpoints and branches. */
  readonly checkpoints: Source<readonly CheckpointEntity[]>
  /** Allowances in every status. */
  readonly allowances: Source<readonly AllowanceEntity[]>
  /** People, to name agents and members. */
  readonly people: Source<readonly PersonEntity[]>
  /** Installed Customize plugins and connectors for the Session capability matrix. */
  readonly plugins: Source<readonly SessionPluginItem[]>
}

/** Inject face of the Session chrome panel. */
export interface SessionContainer {
  /** Sources bound to hooks by the renderer. */
  readonly hooks: SessionHooks
  /** Run a workspace action through the store. */
  readonly act: WorkspaceStore['act']
}

function readPluginItems(items: readonly EntityBase[] | undefined): readonly SessionPluginItem[] {
  return (items ?? []).map((raw) => {
    const { group } = raw as EntityBase & { readonly group?: unknown }
    return { ...readPluginEntity(raw), ...(typeof group === 'string' ? { group } : {}) }
  })
}

function createPluginsSource(store: WorkspaceStore): Source<readonly SessionPluginItem[]> {
  let lastRaw: readonly EntityBase[] | undefined
  let cached: readonly SessionPluginItem[] = []
  return {
    getSnapshot(): readonly SessionPluginItem[] {
      const kinds: Readonly<Record<string, KindView | undefined>> | undefined = typeof store.getSnapshot === 'function'
        ? store.getSnapshot().kinds
        : undefined
      const currentRaw = kinds?.['plugin']?.items
      if (currentRaw === lastRaw) return cached
      lastRaw = currentRaw
      cached = readPluginItems(currentRaw)
      return cached
    },
    subscribe(listener: () => void): () => void {
      return typeof store.subscribe === 'function' ? store.subscribe(listener) : () => {}
    },
  }
}

/**
 * Build the inject face of the Session chrome panel. The kinds start loading once; the sources keep their snapshot
 * reference until the selected value changes.
 * @param store - the workspace store of the signed-in member.
 * @returns the hooks compartment and the action entry point.
 */
export function createSessionContainer(store: WorkspaceStore): SessionContainer {
  for (const kind of ['session', 'checkpoint', 'allowance', 'person'] as const) void store.load(kind)
  void store.load('plugin' as KindName)
  return {
    hooks: {
      workSessions: store.selectKind('session'),
      checkpoints: store.selectList('checkpoint', () => true),
      allowances: store.selectList('allowance', () => true),
      people: store.selectList('person', () => true),
      plugins: createPluginsSource(store),
    },
    act: (name, input, options) => store.act(name, input, options),
  }
}
