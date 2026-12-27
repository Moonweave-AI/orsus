/** A scripted workspace store and runtime for the Files page specs. */
import { vi } from 'vitest'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { FileAccessEntity, FileEntity, NoticeEntity, TabEntity } from '../src/client/kinds.ts'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, type FilesRuntime, type Translate } from '../src/client/runtime.tsx'

type Entity<E> = E & { readonly id: string; readonly rev: number }
export type FileRow = Entity<FileEntity>

/** One file row with defaults; `id` doubles as the name when none is given. */
export function file(id: string, over: Partial<FileEntity> & { rev?: number } = {}): FileRow {
  return { id, rev: 1, name: id, kind: 'text', parent: null, size: 10, mod: 1_700_000_000_000, ...over }
}

export const t: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name] ?? ''))

interface Lists {
  file: FileRow[]
  tab: Array<Entity<TabEntity>>
  notice: Array<Entity<NoticeEntity>>
  file_access: Array<Entity<FileAccessEntity>>
  doc: Array<Entity<{ readonly title: string; readonly mentions: { readonly files: readonly string[] } }>>
}

/** Outcome script of `act`: by action name, a function of the input. */
export type Script = Record<string, (input: Record<string, unknown>, options?: unknown) => unknown>

/** Build an in-memory store; `act` answers from `script` or with an applied empty result. */
export function bench(
  lists: Partial<Lists> = {},
  script: Script = {},
  link: 'live' | 'reconnecting' | 'connecting' = 'live',
  fileStatus: 'ready' | 'loading' | 'error' = 'ready',
  accessStatus: 'ready' | 'loading' | 'error' = 'ready',
) {
  const data: Lists = { file: [], tab: [], notice: [], file_access: [{ id: 'me', rev: 1, role: 'owner' }], doc: [], ...lists }
  let status = fileStatus
  let accStatus = accessStatus
  const listeners = new Set<() => void>()
  const views = new Map<string, unknown>()
  const viewOf = (kind: keyof Lists) => {
    const cached = views.get(kind) as { items: unknown[]; status: string } | undefined
    const wantedStatus = kind === 'file' ? status : kind === 'file_access' ? accStatus : 'ready'
    if (cached !== undefined && cached.items === data[kind] && cached.status === wantedStatus) return cached
    const next = { status: wantedStatus, refreshing: false, items: data[kind], byId: new Map(data[kind].map(e => [e.id, e])) }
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
  const setFileStatus = (next: 'ready' | 'loading' | 'error') => {
    status = next
    views.delete('file')
    listeners.forEach((l) => { l() })
  }
  const setAccessStatus = (next: 'ready' | 'loading' | 'error') => {
    accStatus = next
    views.delete('file_access')
    listeners.forEach((l) => { l() })
  }
  const bodies = new Map<string, string | undefined>()
  const runtime: FilesRuntime = {
    ws: ws as never as WorkspaceStore,
    readBody: id => Promise.resolve(bodies.has(id) ? bodies.get(id) : `text of ${id}`),
    openFilesPage: vi.fn(),
    locale: () => 'en',
    t,
  }
  const unbind = bindRuntime(runtime)
  return { ws, runtime, calls, set, setFileStatus, setAccessStatus, bodies, unbind }
}

/** Install jsdom stubs needed by Files UI components. */
export function stubDomGlobals() {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }))
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  }
}

/** Create a minimal DataTransfer mock for drag-and-drop tests. */
export function makeDataTransfer(initial: Record<string, string> = {}, files: File[] = [], types?: string[]) {
  const data = new Map<string, string>(Object.entries(initial))
  return {
    setData: (key: string, val: string) => { data.set(key, val) },
    getData: (key: string) => data.get(key) ?? '',
    types: types ?? [...data.keys(), ...(files.length ? ['Files'] : [])],
    files,
    items: files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    effectAllowed: '',
  }
}

/** Stub a 100x100 bounding box on an element for drag-zone tests. */
export function stubBox(el: Element) {
  el.getBoundingClientRect = () => ({
    left: 0, width: 100, top: 0, right: 100, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}),
  })
}

/** An applied `act` result. */
export function applied(value: unknown, undo?: () => Promise<unknown>) {
  return { ok: true, value, id: 'a1', patches: [], ...undo === undefined ? {} : { undo: { id: 'a1', label: { key: 'x' }, undo } } }
}
/** A refused `act` result. */
export const failure = (status: string, extra: Record<string, unknown> = {}) => (
  { ok: false, status, reason: { key: 'file.exists' }, ...extra }
)
