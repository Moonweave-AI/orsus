/** A scripted workspace store and runtime for the Files page specs. */
import { vi } from 'vitest'
import type { WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { FileEntity, NoticeEntity, TabEntity } from '../src/client/kinds.ts'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, type FilesRuntime, type Translate } from '../src/client/runtime.tsx'

type Entity<E> = E & { readonly id: string; readonly rev: number }
export type FileRow = Entity<FileEntity>

/** One file row with defaults; `id` doubles as the name when none is given. */
export function file(id: string, over: Partial<FileEntity> & { rev?: number } = {}): FileRow {
  return { id, rev: 1, name: id, kind: 'text', parent: null, size: 10, mod: 1_700_000_000_000, ...over }
}

export const t: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name] ?? ''))

interface Lists { file: FileRow[]; tab: Array<Entity<TabEntity>>; notice: Array<Entity<NoticeEntity>> }

/** Outcome script of `act`: by action name, a function of the input. */
export type Script = Record<string, (input: Record<string, unknown>, options?: unknown) => unknown>

/** Build an in-memory store; `act` answers from `script` or with an applied empty result. */
export function bench(lists: Partial<Lists> = {}, script: Script = {}, link: 'live' | 'reconnecting' = 'live') {
  const data: Lists = { file: [], tab: [], notice: [], ...lists }
  const listeners = new Set<() => void>()
  const views = new Map<string, unknown>()
  const viewOf = (kind: keyof Lists) => {
    const cached = views.get(kind) as { items: unknown[] } | undefined
    if (cached !== undefined && cached.items === data[kind]) return cached
    const next = { status: 'ready', refreshing: false, items: data[kind], byId: new Map(data[kind].map(e => [e.id, e])) }
    views.set(kind, next)
    return next
  }
  const calls: Array<{ name: string; input: Record<string, unknown>; options?: unknown }> = []
  const snapshot = { link, kinds: {} }
  const ws = {
    view: (kind: keyof Lists) => viewOf(kind),
    all: (kind: keyof Lists) => data[kind],
    getSnapshot: () => snapshot,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    load: vi.fn((_kind: string) => Promise.resolve()),
    refetch: vi.fn((_kind?: string) => Promise.resolve()),
    act: vi.fn((name: string, input: Record<string, unknown>, options?: unknown) => {
      calls.push({ name, input, options })
      const scripted = script[name]
      return Promise.resolve(scripted === undefined ? applied({ id: `new-${calls.length}` }) : scripted(input, options))
    }),
  }
  const set = <K extends keyof Lists>(kind: K, rows: Lists[K]) => {
    data[kind] = rows
    views.delete(kind)
    listeners.forEach((l) => { l() })
  }
  const bodies = new Map<string, string | undefined>()
  const runtime: FilesRuntime = {
    ws: ws as unknown as WorkspaceStore,
    readBody: id => Promise.resolve(bodies.has(id) ? bodies.get(id) : `text of ${id}`),
    openFilesPage: vi.fn(),
    locale: () => 'en',
    t,
  }
  const unbind = bindRuntime(runtime)
  return { ws, runtime, calls, set, bodies, unbind }
}

/** An applied `act` result. */
export function applied(value: unknown, undo?: () => Promise<unknown>) {
  return { ok: true, value, id: 'a1', patches: [], ...undo === undefined ? {} : { undo: { id: 'a1', label: { key: 'x' }, undo } } }
}
/** A refused `act` result. */
export const failure = (status: string, extra: Record<string, unknown> = {}) => (
  { ok: false, status, reason: { key: 'file.exists' }, ...extra }
)
