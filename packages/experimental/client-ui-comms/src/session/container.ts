/** Inject-face container of the Session chrome panel: reactive sources and the action entry point. */

import type { EntityBase, KindName, KindView, Source, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'

/** Minimal installed-plugin projection read by the unified Session permission popover. */
export interface SessionPluginItem {
  readonly id: string
  readonly name: string
  readonly titleLocalized?: { readonly en?: string; readonly zh?: string }
  readonly kind?: 'plugin' | 'connector'
  readonly installed?: boolean
  readonly on?: boolean
  readonly group?: string
  readonly grantable?: boolean
  readonly grantLevels?: readonly ('read' | 'ask' | 'write')[]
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
  if (items === undefined || items.length === 0) return []
  const out: SessionPluginItem[] = []
  for (const raw of items) {
    const rec = raw as EntityBase & {
      readonly name?: unknown
      readonly titleLocalized?: unknown
      readonly kind?: unknown
      readonly installed?: unknown
      readonly on?: unknown
      readonly group?: unknown
      readonly grantable?: unknown
      readonly grantLevels?: unknown
    }
    const name = typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name : String(rec.id)
    const rawTitle = rec.titleLocalized
    const titleLocalized = typeof rawTitle === 'object' && rawTitle !== null
      ? {
        ...('en' in rawTitle && typeof rawTitle.en === 'string' ? { en: rawTitle.en } : {}),
        ...('zh' in rawTitle && typeof rawTitle.zh === 'string' ? { zh: rawTitle.zh } : {}),
      }
      : undefined
    const grantLevels = Array.isArray(rec.grantLevels)
      ? rec.grantLevels.filter((lvl): lvl is 'read' | 'ask' | 'write' => lvl === 'read' || lvl === 'ask' || lvl === 'write')
      : undefined
    out.push({
      id: String(rec.id),
      name,
      ...(titleLocalized !== undefined && (titleLocalized.en !== undefined || titleLocalized.zh !== undefined) ? { titleLocalized } : {}),
      ...(rec.kind === 'plugin' || rec.kind === 'connector' ? { kind: rec.kind } : {}),
      ...(typeof rec.installed === 'boolean' ? { installed: rec.installed } : {}),
      ...(typeof rec.on === 'boolean' ? { on: rec.on } : {}),
      ...(typeof rec.group === 'string' ? { group: rec.group } : {}),
      ...(typeof rec.grantable === 'boolean' ? { grantable: rec.grantable } : {}),
      ...(grantLevels !== undefined && grantLevels.length > 0 ? { grantLevels } : {}),
    })
  }
  return out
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
