/**
 * The Host's side of the memory storage thread. It has the storage's asynchronous operations, sends them one
 * at a time in the order they were called, and reports a thread that stopped answering or died.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/worker-client
 */

import { MessageChannel, Worker, type MessagePort, type WorkerOptions } from 'node:worker_threads'
import { resolveEmbeddedMemoryConfig, type ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import type { LegacyMigrationOptions, LegacyMigrationReport } from './legacy-migration.ts'
import { EmbeddedMemoryStorage, type EmbeddedMemoryStorageOptions } from './storage.ts'
import {
  deserializeFailure,
  type CallbackReply,
  type FunctionSlot,
  type StorageRequest,
  type StorageThreadData,
  type StorageThreadMessage,
} from './worker-protocol.ts'

/** Bounds on the calls waiting for the storage thread. */
export interface EmbeddedStorageThreadLimits {
  /** Calls that may wait at once; a further call is refused. */
  readonly queueLimit: number
  /** Time a call may take from being made to being answered. */
  readonly callTimeoutMs: number
  /** Told about a thread that failed, with what the next call will do. */
  readonly onFailure?: ((error: Error) => void) | undefined
}

/** Operations that rewrite the whole database and take as long as it is large. */
const UNTIMED = new Set(['$migrate', 'backupToFile', 'rebuildSearchIndexes', 'closeForRestore'])
/** Operations the Host answers itself, or that need the database handle. */
const LOCAL = new Set(['constructor', 'getDatabasePath', 'getResolvedSpec', 'close', 'runInTransaction'])
/** A thread that fails this often within a minute is not started again until the minute has passed. */
const FAILURES_PER_MINUTE = 3

/** What the operations that the Host calls by their name settle with. */
interface NamedResults {
  readonly $migrate: LegacyMigrationReport
  readonly closeForRestore: ReturnType<EmbeddedMemoryStorage['closeForRestore']>
}
type ResultOf<Method extends string> = Method extends keyof NamedResults ? NamedResults[Method] : unknown

interface Call {
  readonly request: StorageRequest
  readonly callbacks: readonly ((...args: never[]) => unknown)[]
  resolve(value: unknown): void
  readonly reject: (error: unknown) => void
  timer?: NodeJS.Timeout | undefined
  callbackError?: unknown
}

interface Thread {
  readonly worker: Worker
  readonly replies: MessagePort
  readonly flag: Int32Array
  opened: boolean
}

/* jscpd:ignore-start -- tsx and the worker file must resolve from the package that owns the worker. */
function workerSpawn(): { readonly entry: URL; readonly options: WorkerOptions } {
  /* v8 ignore next -- built-artifact runs own the bundled path. */
  if (!import.meta.url.endsWith('.ts')) return { entry: new URL('./worker.cjs', import.meta.url), options: { execArgv: [] } }
  const bootstrap = [
    `import { register as registerEsm } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}`,
    `import { register as registerCjs } from ${JSON.stringify(import.meta.resolve('tsx/cjs/api'))}`,
    'registerCjs()',
    'registerEsm()',
    `await import(${JSON.stringify(new URL('./worker.ts', import.meta.url).href)})`,
  ].join('\n')
  return { entry: new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), options: { execArgv: [] } }
}
/* jscpd:ignore-end */

const unavailable = (message: string): EmbeddedMemoryError => new EmbeddedMemoryError('STORAGE_UNAVAILABLE', message)

/** Take the functions out of the arguments; a structured clone cannot carry them. */
function detachFunctions(args: readonly unknown[]): {
  readonly args: unknown[]
  readonly functions: FunctionSlot[]
  readonly callbacks: ((...values: never[]) => unknown)[]
} {
  const functions: FunctionSlot[] = []
  const callbacks: ((...values: never[]) => unknown)[] = []
  const plain = args.map((value, argument) => {
    if (typeof value === 'function') {
      functions.push({ argument })
      callbacks.push(value as (...values: never[]) => unknown)
      return undefined
    }
    if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value
    const entries = Object.entries(value)
    if (!entries.some(([, field]) => typeof field === 'function')) return value
    return Object.fromEntries(entries.filter(([property, field]) => {
      if (typeof field !== 'function') return true
      functions.push({ argument, property })
      callbacks.push(field as (...values: never[]) => unknown)
      return false
    }))
  })
  return { args: plain, functions, callbacks }
}

type RemoteOperations = Omit<
  EmbeddedMemoryStorage,
  'getDatabasePath' | 'getResolvedSpec' | 'close' | 'runInTransaction' | 'rebuildSearchIndexes' | 'closeForRestore'
>

/** The storage's asynchronous operations, each run by the storage thread. */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- the operations are installed on the prototype below.
export interface WorkerEmbeddedStorage extends RemoteOperations {}

/** An embedded memory store whose SQLite handle lives on its own thread. */
export class WorkerEmbeddedStorage {
  /** Whether a set of facts can be read from one consistent snapshot. */
  readonly supportsFactReadSnapshots = true as const
  readonly #options: EmbeddedMemoryStorageOptions
  readonly #spec: ResolvedEmbeddedMemorySpec
  readonly #limits: EmbeddedStorageThreadLimits
  readonly #queue: Call[] = []
  #thread: Thread | undefined
  #active: Call | undefined
  #failures: number[] = []
  #nextId = 0
  #closing: Promise<void> | undefined
  readonly #opened = Promise.withResolvers<undefined>()

  /**
   * Start the thread and open the database on it.
   * @param options - the same file path and storage config the in-thread store takes.
   * @param limits - queue length, call deadline and failure report.
   * @throws EmbeddedMemoryError `VALIDATION_FAILED` for options the store would not accept.
   */
  constructor(options: EmbeddedMemoryStorageOptions, limits: EmbeddedStorageThreadLimits) {
    this.#options = options
    this.#spec = resolveEmbeddedMemoryConfig(options)
    this.#limits = limits
    // A failed open is reported by `ready()` and by every call; nobody has to await it.
    this.#opened.promise.catch((_error: unknown) => undefined)
    this.#start()
  }

  /**
   * Wait for the database.
   * @returns settles when the database first opened, and rejects when it could not be.
   */
  ready(): Promise<void> {
    return this.#opened.promise
  }

  /**
   * Name the database file.
   * @returns configured SQLite database path.
   */
  getDatabasePath(): string {
    return this.#spec.dbPath
  }

  /**
   * Read the configuration in effect.
   * @returns resolved storage configuration.
   */
  getResolvedSpec(): ResolvedEmbeddedMemorySpec {
    return this.#spec
  }

  /**
   * Import a legacy database on the storage thread.
   * @param sourcePath - the legacy `memory.sqlite`.
   * @param options - import options.
   * @returns the import report.
   */
  migrateLegacy(sourcePath: string, options: LegacyMigrationOptions): Promise<LegacyMigrationReport> {
    return this.call('$migrate', [sourcePath, options])
  }

  /** Rebuild every search index of the database. */
  async rebuildSearchIndexes(): Promise<void> {
    await this.call('rebuildSearchIndexes', [])
  }

  /**
   * Read the deletion records, close the database and stop the thread, ahead of a restore.
   * @returns what the store's own `closeForRestore` returns.
   */
  async closeForRestore(): Promise<ReturnType<EmbeddedMemoryStorage['closeForRestore']>> {
    const latest = await this.call('closeForRestore', [])
    await this.close()
    return latest
  }

  /**
   * Finish the calls already made, close the database and stop the thread. Later calls are refused.
   * @returns settles when the thread is gone.
   */
  close(): Promise<void> {
    this.#closing ??= this.#enqueue('$close', [])
      .catch((error: unknown) => { if (error instanceof Error) this.#limits.onFailure?.(error) })
      .then(() => this.#stop())
    return this.#closing
  }

  /**
   * Run one storage operation on the thread.
   * @param method - operation name.
   * @param args - its arguments; functions among them, or among their fields, run on the Host.
   * @returns what the operation returns.
   * @throws EmbeddedMemoryError `STORAGE_UNAVAILABLE` when the store is closed, the queue is full, the
   * deadline passed or the thread failed; otherwise what the operation threw.
   */
  call<Method extends string>(method: Method, args: readonly unknown[]): Promise<ResultOf<Method>> {
    if (this.#closing !== undefined) return Promise.reject(unavailable('Memory storage is closed.'))
    if (this.#queue.length >= this.#limits.queueLimit) {
      return Promise.reject(unavailable(
        `Memory storage has ${String(this.#limits.queueLimit)} operations waiting, so this one was not run. Try again shortly.`,
      ))
    }
    return this.#enqueue(method, args)
  }

  #enqueue<Method extends string>(method: Method, args: readonly unknown[]): Promise<ResultOf<Method>> {
    const { promise, resolve, reject } = Promise.withResolvers<ResultOf<Method>>()
    const { args: plain, functions, callbacks } = detachFunctions(args)
    this.#nextId += 1
    const call: Call = { request: { id: this.#nextId, method, args: plain, functions }, callbacks, resolve, reject }
    if (!UNTIMED.has(method)) call.timer = setTimeout(() => { this.#expire(call) }, this.#limits.callTimeoutMs).unref()
    this.#queue.push(call)
    this.#pump()
    return promise
  }

  #expire(call: Call): void {
    const seconds = String(Math.ceil(this.#limits.callTimeoutMs / 1000))
    const waiting = this.#queue.indexOf(call)
    if (waiting >= 0) {
      this.#queue.splice(waiting, 1)
      call.reject(unavailable(`Memory storage did not get to this operation within ${seconds} seconds, so it was not run.`))
      return
    }
    this.#fail(unavailable(
      `Memory storage did not answer within ${seconds} seconds and was restarted. The last change may or may not have been saved.`,
    ))
  }

  #pump(): void {
    if (this.#active !== undefined || this.#queue.length === 0) return
    if (this.#thread === undefined && !this.#start()) {
      for (const call of this.#queue.splice(0)) {
        clearTimeout(call.timer)
        call.reject(unavailable('Memory storage keeps failing and is not restarted for a minute. Restart Orsus if this continues.'))
      }
      return
    }
    const thread = this.#thread
    if (thread?.opened !== true) return
    const call = this.#queue.shift()
    if (call === undefined) return
    this.#active = call
    thread.worker.ref()
    try {
      thread.worker.postMessage(call.request)
    } catch (error: unknown) {
      // An argument the structured clone algorithm cannot carry fails this call only.
      this.#active = undefined
      clearTimeout(call.timer)
      call.reject(error)
      this.#pump()
    }
  }

  #start(): boolean {
    const now = Date.now()
    this.#failures = this.#failures.filter(at => at + 60_000 > now)
    if (this.#failures.length >= FAILURES_PER_MINUTE) return false
    const { port1, port2 } = new MessageChannel()
    const flag = new SharedArrayBuffer(4)
    const spawn = workerSpawn()
    const data: StorageThreadData = { options: this.#options, replies: port2, flag }
    const worker = new Worker(spawn.entry, { ...spawn.options, workerData: data, transferList: [port2] })
    const thread: Thread = { worker, replies: port1, flag: new Int32Array(flag), opened: false }
    this.#thread = thread
    port1.unref()
    worker.on('message', (message: StorageThreadMessage) => {
      if (this.#thread === thread) this.#receive(thread, message)
    })
    const lost = (reason: string): void => {
      if (this.#thread === thread) {
        this.#fail(unavailable(`The memory storage thread stopped (${reason}). The last change may or may not have been saved.`))
      }
    }
    worker.on('error', (error: Error) => { lost(error.message) })
    worker.on('exit', (code) => { lost(`exit code ${String(code)}`) })
    return true
  }

  #receive(thread: Thread, message: StorageThreadMessage): void {
    switch (message.type) {
      case 'opened':
        thread.opened = true
        this.#opened.resolve(undefined)
        if (this.#queue.length === 0) thread.worker.unref()
        this.#pump()
        break
      case 'open-failed': {
        const error = deserializeFailure(message.error)
        this.#failures.push(Date.now())
        this.#opened.reject(error)
        void this.#stop()
        for (const call of this.#queue.splice(0)) {
          clearTimeout(call.timer)
          call.reject(error)
        }
        this.#limits.onFailure?.(error)
        break
      }
      case 'callback':
        this.#answer(thread, message.slot, message.args)
        break
      case 'result':
      case 'failure': {
        const call = this.#active
        if (call?.request.id !== message.id) return
        this.#active = undefined
        clearTimeout(call.timer)
        if (message.type === 'result') call.resolve(message.value)
        else call.reject(message.error.callback === true ? call.callbackError : deserializeFailure(message.error))
        if (this.#queue.length === 0) thread.worker.unref()
        this.#pump()
        break
      }
    }
  }

  #answer(thread: Thread, slot: number, args: readonly unknown[]): void {
    const call = this.#active
    let reply: CallbackReply
    try {
      const callback = call?.callbacks[slot]
      if (callback === undefined) throw new Error('The storage thread asked for a callback the call does not have.')
      reply = { ok: true, value: Reflect.apply(callback, undefined, args) }
    } catch (error: unknown) {
      if (call !== undefined) call.callbackError = error
      reply = { ok: false }
    }
    thread.replies.postMessage(reply)
    Atomics.store(thread.flag, 0, 1)
    Atomics.notify(thread.flag, 0)
  }

  /** Give up on the thread: the call it was running fails, and waiting calls go to a new one. */
  #fail(error: EmbeddedMemoryError): void {
    const call = this.#active
    this.#active = undefined
    this.#failures.push(Date.now())
    this.#opened.reject(error)
    void this.#stop()
    if (call !== undefined) {
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.#limits.onFailure?.(error)
    this.#pump()
  }

  #stop(): Promise<void> {
    const thread = this.#thread
    this.#thread = undefined
    if (thread === undefined) return Promise.resolve()
    thread.replies.close()
    return thread.worker.terminate().then(() => undefined)
  }
}

for (const name of Object.getOwnPropertyNames(EmbeddedMemoryStorage.prototype)) {
  if (LOCAL.has(name) || Object.hasOwn(WorkerEmbeddedStorage.prototype, name)) continue
  Object.defineProperty(WorkerEmbeddedStorage.prototype, name, {
    configurable: true,
    writable: true,
    value(this: WorkerEmbeddedStorage, ...args: unknown[]): Promise<unknown> {
      return this.call(name, args)
    },
  })
}
