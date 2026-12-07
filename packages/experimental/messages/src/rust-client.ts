/** Verified, host-owned Rust sidecar transport. Keys remain in the native process. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { NativeMessageEpoch } from './capture-types.ts'
import { encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from './framing.ts'

/** Deployment settings for one verified native executable and private store. */
export interface RustClientOptions {
  readonly executable: string
  readonly sha256: string
  readonly home: string
  readonly accounts: readonly string[]
  readonly conversations: readonly string[]
  readonly timeoutMs: number
  readonly maxInflight: number
  readonly stopTimeoutMs: number
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** A native request was refused while the process and its IPC remained responsive. */
export class NativeRequestError extends Error {
  constructor(readonly code: string) {
    super(`message_service_request_failed:${code}`)
  }
}

/** Owns the child process, request deadlines, and an awaited shutdown. */
export class RustClient {
  private readonly pending = new Map<number, Pending>()
  private nextId = 0
  private stopped = false
  private readonly exited: Promise<void>
  private closing: Promise<void> | undefined
  private mediaAvailable = false
  /** Whether sealed media chunks can be read from this native process. */
  get mediaChunks(): boolean { return this.mediaAvailable }
  private directoryAvailable = false
  /** Whether this native process supports account-scoped source labels. */
  get directoryMetadata(): boolean { return this.directoryAvailable }
  private deletionAvailable = false
  /** Whether local deletion is durable across later source replay. */
  get deletionSuppression(): boolean { return this.deletionAvailable }

  private archiveAvailable = false

  /** Whether native storage supports atomic text archive import. */
  get archiveImport(): boolean { return this.archiveAvailable }

  private pagingAvailable = false

  /** Whether the connected native process supports chronological query cursors. */
  get queryPaging(): boolean { return this.pagingAvailable }

  private checkpointPagingAvailable = false

  /** Whether durable source progress can be read in bounded prefix-filtered pages. */
  get sourceCheckpointPaging(): boolean { return this.checkpointPagingAvailable }

  private articleQueriesAvailable = false

  /** Whether the connected native process accepts delivered WeChat article queries. */
  get wechatArticles(): boolean { return this.articleQueriesAvailable }

  private articlePublisherAvailable = false

  /** Whether WeChat article pages can be selected by exact publisher before pagination. */
  get wechatArticlePublisher(): boolean { return this.articlePublisherAvailable }

  private connectionEpoch: NativeMessageEpoch | undefined

  /** Immutable authorization and storage identity established by the native handshake. */
  get epoch(): NativeMessageEpoch {
    if (this.connectionEpoch === undefined) throw new Error('message_service_handshake_required')
    return this.connectionEpoch
  }

  private constructor(
    private readonly child: SubprocessHandle, private readonly channels: { stdin: Writable; stdout: Readable; stderr: Readable },
    private readonly options: RustClientOptions,
  ) {
    const decoder = new FrameDecoder()
    this.exited = (async () => {
      try { await child.done; this.fail(new Error('message_service_closed')) }
      catch { this.fail(new Error('message_service_spawn_failed')) }
      if (!await child.waitForExit()) throw new Error('message_service_range_not_empty')
    })()
    void this.exited.catch(() => { this.fail(new Error('message_service_range_unavailable')) })
    channels.stdin.on('error', () => { this.fail(new Error('message_service_write_failed')) })
    channels.stdout.on('error', () => { this.fail(new Error('message_service_read_failed')); child.terminate() })
    channels.stderr.on('error', () => { this.fail(new Error('message_service_read_failed')); child.terminate() })
    channels.stderr.resume()
    channels.stdout.on('data', (chunk: Buffer) => {
      try {
        for (const reply of decoder.push(chunk)) this.receive(reply)
      } catch {
        this.fail(new Error('message_service_invalid_reply'))
        child.terminate()
      }
    })
  }

  /**
   * Verifies executable bytes and completes the protocol handshake before returning.
   * @param options - trusted Host configuration; never model-supplied executable paths.
   * @returns the connected owner; failed startup waits for child teardown.
   */
  static async start(options: RustClientOptions, processes: Pick<SubprocessRuntime, 'spawn'>, signal?: AbortSignal): Promise<RustClient> {
    return RustClient.open(options, processes, signal, false)
  }

  /** Opens the fixed native executable interactively only for an explicit settings authorization action. */
  static async authorize(options: RustClientOptions, processes: Pick<SubprocessRuntime, 'spawn'>, signal: AbortSignal): Promise<void> {
    const client = await RustClient.open(options, processes, signal, true)
    await client.close()
  }

  private static async open(options: RustClientOptions, processes: Pick<SubprocessRuntime, 'spawn'>, signal: AbortSignal | undefined, interactive: boolean): Promise<RustClient> {
    if (!isAbsolute(options.executable) || !isAbsolute(options.home)) throw new Error('message_service_absolute_paths_required')
    const hash = createHash('sha256').update(await readFile(options.executable)).digest('hex')
    signal?.throwIfAborted()
    if (hash !== options.sha256) throw new Error('message_service_hash_mismatch')
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]))
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']) {
      if (process.env[key] !== undefined) env[key] = process.env[key]
    }
    const child = processes.spawn({
      argv: [options.executable, '--home', options.home, '--accounts', JSON.stringify(options.accounts),
        '--conversations', JSON.stringify(options.conversations), '--max-frame', String(MAX_FRAME_BYTES),
        ...(interactive ? ['--authorize-credentials'] : [])],
      cwd: dirname(options.executable), env, graceMs: options.stopTimeoutMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    const { stdin, stdout, stderr } = child
    if (stdin === undefined || stdout === undefined || stderr === undefined) {
      child.terminate()
      await child.waitForExit()
      throw new Error('message_service_stdio_unavailable')
    }
    const client = new RustClient(child, { stdin, stdout, stderr }, options)
    const stop = () => { void client.close().catch(() => { client.fail(new Error('message_service_cleanup_failed')) }) }
    signal?.addEventListener('abort', stop, { once: true })
    const withdraw = () => { signal?.removeEventListener('abort', stop) }
    void client.exited.then(withdraw, withdraw)
    if (signal?.aborted === true) stop()
    try {
      const reply = await client.call('handshake', { protocol_version: 1 })
      if (typeof reply !== 'object' || reply === null || !('protocol_version' in reply) || reply.protocol_version !== 1) throw new Error('message_service_version_mismatch')
      if (!('storage' in reply) || reply.storage !== 'sqlcipher'
        || !('methods' in reply) || !Array.isArray(reply.methods) || !reply.methods.includes('query')) {
        throw new Error('message_service_capabilities_mismatch')
      }
      if (!('epoch' in reply) || typeof reply.epoch !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(reply.epoch)) {
        throw new Error('message_service_epoch_required')
      }
      client.mediaAvailable = 'media_chunks' in reply && reply.media_chunks === 1
      client.directoryAvailable = 'directory_metadata' in reply && reply.directory_metadata === 1
      client.archiveAvailable = 'archive_import' in reply && reply.archive_import === 1
      client.deletionAvailable = 'deletion_suppression' in reply && reply.deletion_suppression === 1
      client.pagingAvailable = 'query_paging' in reply && reply.query_paging === 1
      client.checkpointPagingAvailable = 'source_checkpoint_paging' in reply && reply.source_checkpoint_paging === 1
      client.articleQueriesAvailable = 'wechat_articles' in reply && reply.wechat_articles === 1
      client.articlePublisherAvailable = 'wechat_article_publisher' in reply && reply.wechat_article_publisher === 1
      client.connectionEpoch = brandString<NativeMessageEpoch>(reply.epoch)
      return client
    } catch (error) {
      await client.close()
      throw error
    }
  }

  /**
   * Runs a read-only request; administrative methods are refused before IPC.
   * @param method - a query supported by the native protocol.
   * @param params - query arguments containing the authorized account.
   * @returns the validated JSON response envelope's result.
   */
  query(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (method !== 'get_messages' && method !== 'query') return Promise.reject(new Error('scope_denied'))
    return this.call(method, params)
  }

  /**
   * Runs a Host management operation. This method must never be bound to a model tool.
   * @param method - management method selected by the Host.
   * @param params - management arguments; keys are not accepted by the native protocol.
   * @returns the native operation result.
   */
  control(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    return this.call(method, params)
  }

  /**
   * Execute a Host operation with its separately validated budget, including installation or OS authorization.
   * @param method - fixed management operation selected by the Host.
   * @param params - management fields, never model tool input.
   * @param timeoutMs - positive Node timer budget admitted by the provider configuration schema.
   * @returns native result, without extending other pending requests' deadlines.
   */
  controlWithBudget(method: string, params: Readonly<Record<string, unknown>>, timeoutMs: number): Promise<unknown> {
    return this.send(method, params, timeoutMs)
  }

  /** Ends input, escalates termination on deadline, and waits for actual child exit. */
  close(): Promise<void> { return this.closing ??= this.shutdown() }

  private async shutdown(): Promise<void> {
    this.fail(new Error('message_service_closed'))
    this.channels.stdin.end()
    const timer = setTimeout(() => { this.child.terminate() }, this.options.stopTimeoutMs)
    try { await this.exited } finally { clearTimeout(timer) }
  }

  private call(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    return this.send(method, params, this.options.timeoutMs)
  }

  private send(method: string, params: Readonly<Record<string, unknown>>, timeoutMs: number): Promise<unknown> {
    if (this.stopped) return Promise.reject(new Error('message_service_closed'))
    if (this.pending.size >= this.options.maxInflight) return Promise.reject(new Error('rate_limited'))
    const id = ++this.nextId
    const frame = encodeFrame({ jsonrpc: '2.0', id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('message_service_timeout'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.channels.stdin.write(frame)
    })
  }

  private receive(value: unknown): void {
    if (typeof value !== 'object' || value === null || !('jsonrpc' in value) || value.jsonrpc !== '2.0' || !('id' in value) || typeof value.id !== 'number') throw new Error('invalid_reply')
    const request = this.pending.get(value.id)
    if (request === undefined) return
    this.pending.delete(value.id)
    clearTimeout(request.timer)
    if ('error' in value) {
      const error = value.error
      const code = typeof error === 'object' && error !== null && 'message' in error
        && typeof error.message === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(error.message)
        ? error.message : 'request_failed'
      request.reject(new NativeRequestError(code))
    }
    else if ('result' in value) request.resolve(value.result)
    else { request.reject(new Error('message_service_invalid_reply')); throw new Error('invalid_reply') }
  }

  private fail(error: Error): void {
    this.stopped = true
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error) }
    this.pending.clear()
  }
}
