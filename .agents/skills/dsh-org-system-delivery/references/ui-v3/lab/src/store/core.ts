/** Store core: state container, persistence, simulated-Remote call wrapper, generic mutation helpers. */
import { useRef, useSyncExternalStore } from 'react'
import { Emitter, shared } from '../shared.ts'
import { firstRunState, seedState, SEED_VERSION } from './seed.ts'
import { RemoteError, type Activity, type CollectionName, type Collections, type Id, type Revision, type State, type Text } from './types.ts'

const KEY = 'cl-v3-store'
export type Item<K extends CollectionName> = Collections[K][number]
interface AnyEntity { id: Id; revision: number; createdAt: number; updatedAt: number; deletedAt?: number; archivedAt?: number; title?: Text; name?: Text | string }

const LATENCY = { instant: [0, 0], fast: [40, 120], normal: [150, 600], slow: [900, 2200] } as const

function entityTitle(e: AnyEntity): Text { return e.title ?? e.name ?? e.id }
function diff(before: object, after: object): { field: string; from: unknown; to: unknown }[] {
  const out: { field: string; from: unknown; to: unknown }[] = []
  const b = before as Record<string, unknown>
  const a = after as Record<string, unknown>
  for (const k of Object.keys(a)) {
    if (k === 'revision' || k === 'updatedAt') continue
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push({ field: k, from: b[k], to: a[k] })
  }
  return out
}

export class StoreCore extends Emitter {
  state: State
  private timer: ReturnType<typeof setTimeout> | undefined
  private undoTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private undoMap = new Map<string, () => void>()

  constructor() {
    super()
    this.state = this.load()
  }
  private load(): State {
    try {
      const raw = localStorage.getItem(KEY)
      if (raw) { const s = JSON.parse(raw) as State; if (s.v === SEED_VERSION) return s }
    } catch (e) { void e /* corrupt snapshot: reseed */ }
    return seedState()
  }
  commit(next: State): void {
    this.state = next
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(this.state)) } catch (e) { void e /* quota: state lives in memory only */ } }, 120)
    this.emit()
  }
  resetDemo(): void { this.commit(seedState()) }
  enterFirstRun(): void { this.commit(firstRunState()) }
  nextId(prefix: string): Id {
    const seq = this.state.seq + 1
    this.state = { ...this.state, seq }
    return `${prefix}-${seq.toString(36)}${Math.random().toString(36).slice(2, 5)}`
  }

  /**
   * Run `fn` as the Remote method `method`, honoring the simulator: latency, offline, one-shot forced error,
   * per-screen forced state, and optional methods reported missing.
   */
  async call<T>(method: string, opts: { write?: boolean }, fn: () => T): Promise<T> {
    const sim = shared.sim.state
    const [lo, hi] = LATENCY[sim.latency]
    const wait = lo + Math.random() * (hi - lo)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    if (sim.missing.includes(method)) throw new RemoteError('missing', `Host does not implement ${method}`)
    if (sim.offline) throw new RemoteError('offline', 'The Host is not reachable')
    const forced = sim.forceNext ?? this.screenForcedError(opts.write === true)
    if (sim.forceNext) shared.sim.set({ forceNext: null })
    if (forced === 'offline') throw new RemoteError('offline', 'The Host is not reachable')
    if (forced === 'forbidden') throw new RemoteError('forbidden', 'Your role does not allow this action')
    if (forced === 'conflict') throw new RemoteError('conflict', 'Someone else changed this item')
    if (forced === 'error' || forced === 'missing') throw new RemoteError('error', 'The Host returned an error')
    return fn()
  }
  private screenForcedError(write: boolean): 'offline' | 'forbidden' | 'conflict' | 'error' | null {
    const st = shared.sim.state.screenStates[shared.lab.state.screenId]
    if (st === 'offline') return 'offline'
    if (st === 'error') return 'error'
    if (write && st === 'forbidden') return 'forbidden'
    if (write && st === 'conflict') return 'conflict'
    return null
  }
  /** False when the simulator pretends the Host lacks this optional method. */
  hasMethod(method: string): boolean { return !shared.sim.state.missing.includes(method) }

  private list<K extends CollectionName>(coll: K): AnyEntity[] { return this.state.c[coll] as AnyEntity[] }
  private put<K extends CollectionName>(coll: K, list: AnyEntity[]): void { this.state = { ...this.state, c: { ...this.state.c, [coll]: list } } }

  log(verb: string, entityType: string, entity: AnyEntity, summary?: Text): void {
    const a: Activity = { id: this.nextId('ac'), at: Date.now(), actorId: this.state.meId, verb, entityType, entityId: entity.id, title: entityTitle(entity), ...(summary ? { summary } : {}), ...(this.state.currentSpaceId ? { spaceId: this.state.currentSpaceId } : {}) }
    this.state = { ...this.state, activity: [a, ...this.state.activity].slice(0, 400) }
  }
  private pushRevision(type: string, before: AnyEntity, after: AnyEntity, summary: Text): void {
    const r: Revision = { id: this.nextId('rev'), entityId: after.id, entityType: type, rev: after.revision, at: Date.now(), actorId: this.state.meId, summary, changes: diff(before, after), before: JSON.parse(JSON.stringify(before)) }
    this.state = { ...this.state, revisions: { ...this.state.revisions, [after.id]: [r, ...(this.state.revisions[after.id] ?? [])].slice(0, 60) } }
  }
  get<K extends CollectionName>(coll: K, id: Id): Item<K> | undefined { return this.list(coll).find((e) => e.id === id) as Item<K> | undefined }

  insert<K extends CollectionName>(coll: K, entity: Item<K>, type: string, summary: Text = { en: 'Created', zh: '已创建' }): Item<K> {
    const e = entity as AnyEntity
    this.put(coll, [...this.list(coll), e])
    this.pushRevision(type, { ...e, revision: 0 }, e, summary)
    this.log('created', type, e, summary)
    this.commit(this.state)
    return entity
  }
  /** Patch an entity, recording a revision. `expectedRevision` enables optimistic concurrency. */
  update<K extends CollectionName>(coll: K, id: Id, patch: Partial<Item<K>>, type: string, summary: Text, opts: { expectedRevision?: number; verb?: string; quiet?: boolean } = {}): Item<K> {
    const cur = this.list(coll).find((e) => e.id === id)
    if (!cur) throw new RemoteError('error', `${type} ${id} not found`)
    if (opts.expectedRevision != null && opts.expectedRevision !== cur.revision) throw new RemoteError('conflict', `${type} changed`, cur)
    const next: AnyEntity = { ...cur, ...(patch as object), revision: cur.revision + 1, updatedAt: Date.now() }
    if (diff(cur, next).length === 0) return cur as Item<K>
    this.put(coll, this.list(coll).map((e) => (e.id === id ? next : e)))
    this.pushRevision(type, cur, next, summary)
    if (!opts.quiet) this.log(opts.verb ?? 'updated', type, next, summary)
    this.commit(this.state)
    return next as Item<K>
  }
  private registerUndo(fn: () => void): string {
    const token = this.nextId('undo')
    // Outlives the 8s undo toast so a click on its last frame still works.
    this.undoTimers.set(token, setTimeout(() => { this.undoTimers.delete(token); this.undoMap.delete(token) }, 12000))
    this.undoMap.set(token, fn)
    return token
  }
  /** Soft delete into the trash; the returned token undoes it for 8 seconds (the item stays restorable from the trash). */
  softDelete<K extends CollectionName>(coll: K, id: Id, type: string): { undoToken: string; expiresAt: number } {
    this.update(coll, id, { deletedAt: Date.now() } as Partial<Item<K>>, type, { en: 'Moved to trash', zh: '已移到回收站' }, { verb: 'deleted' })
    return { undoToken: this.registerUndo(() => { this.restore(coll, id, type) }), expiresAt: Date.now() + 8000 }
  }
  archive<K extends CollectionName>(coll: K, id: Id, type: string): { undoToken: string } {
    this.update(coll, id, { archivedAt: Date.now() } as Partial<Item<K>>, type, { en: 'Archived', zh: '已归档' }, { verb: 'archived' })
    return { undoToken: this.registerUndo(() => { this.restore(coll, id, type) }) }
  }
  /** Run the undo registered by softDelete/archive. Returns false once the 8s window has passed. */
  undo(token: string): boolean {
    const fn = this.undoMap.get(token)
    if (!fn) return false
    clearTimeout(this.undoTimers.get(token))
    this.undoTimers.delete(token); this.undoMap.delete(token)
    fn()
    return true
  }
  restore<K extends CollectionName>(coll: K, id: Id, type: string): void {
    const cur = this.list(coll).find((e) => e.id === id)
    if (!cur) return
    const next: AnyEntity = { ...cur, revision: cur.revision + 1, updatedAt: Date.now() }
    delete next.deletedAt
    delete next.archivedAt
    this.put(coll, this.list(coll).map((e) => (e.id === id ? next : e)))
    this.pushRevision(type, cur, next, { en: 'Restored', zh: '已恢复' })
    this.log('restored', type, next)
    this.commit(this.state)
  }
  purge<K extends CollectionName>(coll: K, id: Id): void {
    this.put(coll, this.list(coll).filter((e) => e.id !== id))
    this.commit(this.state)
  }
  patchRoot(patch: Partial<State>): void { this.commit({ ...this.state, ...patch }) }
}

const g = shared.extra as { store?: StoreCore }
export const store: StoreCore = (g.store ??= new StoreCore())

/** Shallow compare so selectors returning fresh arrays/objects do not loop. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return false
}
/** Subscribe a component to a slice of the store. Selectors may return fresh arrays; results are shallow-compared. */
export function useStore<T>(selector: (s: State) => T): T {
  const last = useRef<{ v: T } | null>(null)
  /* Re-render when the simulator's missing-method list changes, so store.hasMethod() read during render stays current. */
  useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.missing)
  return useSyncExternalStore(store.subscribe, () => {
    const v = selector(store.state)
    if (last.current && same(last.current.v, v)) return last.current.v
    last.current = { v }
    return v
  })
}
