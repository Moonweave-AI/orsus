/** A scripted workspace store for the Docs specs: kinds the spec sets, actions it records, and a body read it controls. */
import { vi } from 'vitest'
import type { CommentEntity, DocEntity } from '../src/client/types.ts'

type Undo = { id: string; label: { key: string }; undo: () => Promise<unknown> }
type Result = { ok: true; value: unknown; id: string; patches: never[]; undo?: Undo }
  | { ok: false; status: string; reason?: { key: string } }

/**
 * Create the store surface the Docs controller reads.
 * @param docs - initial docs.
 * @param comments - initial comments.
 * @returns the store and the handles a spec uses to change it.
 */
export function fakeStore(docs: readonly DocEntity[], comments: readonly CommentEntity[] = []) {
  const listeners = new Set<() => void>()
  const state = {
    link: 'live' as 'live' | 'reconnecting' | 'connecting',
    doc: { status: 'ready' as string, items: docs, byId: new Map(docs.map(doc => [doc.id as string, doc])) },
    comment: { status: 'ready' as string, items: comments, byId: new Map(comments.map(comment => [comment.id as string, comment])) },
  }
  /** Views of other kinds a page reads, such as projects and goals. */
  const others = new Map<string, { status: 'ready'; items: readonly object[] }>()
  const emit = (): void => { for (const listener of listeners) listener() }
  const store = {
    getSnapshot: () => ({ link: state.link }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    view: (kind: 'doc' | 'comment') => state[kind] ?? others.get(kind),
    find: (kind: string, id: string) => kind === 'doc' || kind === 'comment'
      ? state[kind].byId.get(id)
      : others.get(kind)?.items.find(item => (item as { readonly id?: string }).id === id),
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn(async (_action?: string, _args?: unknown): Promise<Result> => ({ ok: true, value: null, id: 'a1', patches: [] })),
    // The member of the specs is a Space owner, who may share every page.
    read: vi.fn(async (_kind: string, id: string) => {
      const found = state.doc.byId.get(id)
      return { ok: true as const, value: found === undefined ? null : { ...found, mayShare: true as const } }
    }),
    activity: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
  }
  return {
    store,
    emit,
    set: (kind: 'doc' | 'comment', status: string, items: readonly (DocEntity | CommentEntity)[]): void => {
      state[kind] = { status, items: items as never, byId: new Map(items.map(item => [item.id as string, item])) as never }
      emit()
    },
    offer: (kind: string, items: readonly object[]): void => { others.set(kind, { status: 'ready', items }); emit() },
    link: (next: 'live' | 'reconnecting' | 'connecting'): void => { state.link = next; emit() },
  }
}

/**
 * Build a doc for a spec.
 * @param id - doc id.
 * @param over - fields to override.
 * @returns the doc.
 */
export const doc = (id: string, over: Partial<DocEntity> = {}): DocEntity => ({
  id, rev: 1, title: id, kind: 'page', parent: null, order: 0, updated: 1, headRevisionId: `${id}-r1`,
  mentions: { tasks: [], files: [], docs: [] }, shares: [], body: `# ${id}\n\nHello\n`, ...over,
} as DocEntity)

/**
 * Build a comment for a spec.
 * @param id - comment id.
 * @param over - fields to override.
 * @returns the comment.
 */
export const comment = (id: string, over: Partial<CommentEntity> = {}): CommentEntity => ({
  id, rev: 1, on: { kind: 'doc', id: 'plan' }, by: 'ana', text: `text ${id}`, at: 0, ...over,
} as CommentEntity)
