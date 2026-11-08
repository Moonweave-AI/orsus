/** Account-scoped text and attachment capture from an authorized local QQ bridge into the Rust journal. */
import { readSourceCheckpoints, type SourceCheckpoint } from './source-checkpoints.ts'
import { captureQQMedia, type QQMediaConfig } from './qq-media.ts'
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile, lstat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import { createHash } from 'node:crypto'
import type { QQDownloadHealth } from './capture-types.ts'
import type { RustClient } from './rust-client.ts'

/** Deployment limits for the local QQ bridge. */
export interface QQBridgeConfig {
  /** Host-owned preparation paths for an explicit settings action. */
  preparation?: {
    /** Absolute path to a Python interpreter; omission selects Apple Command Line Tools Python. */
    python?: string | undefined
    /** Absolute path to the official QQ application to copy. */
    source: string
    /** Absolute destination path for the separate capture application. */
    output: string
    /** Deadline for preparing the capture application, in milliseconds. */
    timeoutMs: number
    /** Grace period for the preparation process to stop, in milliseconds. */
    stopTimeoutMs: number
  } | undefined
  /** Optional source-file read authorization; absent retains unavailable media descriptors. */
  media?: QQMediaConfig | undefined
  /** When present, the runtime verifies and restores this prepared QQ copy after socket failure. */
  launch?: {
    /** Application mode uses macOS LaunchServices and keeps QQ online across capture disposal; omission selects an owned process. */
    mode?: 'managed' | 'application' | undefined
    /** Absolute path to the prepared QQ executable. */
    executable: string
    /** SHA-256 of the prepared executable. */
    sha256: string
    /** Absolute path to the prepared bridge entry script. */
    entry: string
    /** SHA-256 of the prepared bridge entry script. */
    entrySha256: string
    /** Absolute path to the prepared copy's state directory. */
    stateDirectory: string
    /** Grace period for the owned capture process to stop, in milliseconds. */
    stopTimeoutMs: number
  } | undefined
  /** Start collection for this bridge when the runtime activates. */
  enabled: boolean
  /** QQ account number, also required in accountIds. */
  account: string
  /** Path to the local bridge's Unix socket. */
  socket: string
  /** Delay between polls and between historical sweep batches, in milliseconds. */
  intervalMs: number
  /** Deadline for each socket request, in milliseconds. */
  requestTimeoutMs: number
  /** Maximum number of bytes accepted in a bridge response. */
  responseBytes: number
  /** Maximum number of history pages or attachment retries processed in a batch. */
  historyPages: number
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('qq_bridge_invalid_record')
  return value as Record<string, unknown>
}
function downloadHealth(value: unknown): QQDownloadHealth | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = object(value)
  const { submitted, rejected, expired, callbackWithPath, callbackWithoutPath, pending } = row
  const counter = (count: unknown): count is number => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
  if (counter(submitted) && counter(rejected) && counter(expired)
    && counter(callbackWithPath) && counter(callbackWithoutPath) && counter(pending)) {
    return { submitted, rejected, expired, callbackWithPath, callbackWithoutPath, pending }
  }
  return undefined
}
function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error('qq_bridge_invalid_identity')
  return value
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('qq_bridge_invalid_list')
  return value
}
function label(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || Buffer.byteLength(value) > 4096) throw new Error('qq_bridge_invalid_label')
  return value
}
function directoryEntry(value: unknown) {
  const row = object(value)
  const kind = row.chatType === 1 ? 'private' : row.chatType === 2 ? 'group' : row.chatType === 8 ? 'device' : undefined
  if (kind === undefined) return undefined
  return { conversation: `qq:${kind}:${identity(row.peerUid)}`, sender: identity(row.senderUin || row.senderUid),
    identity: label(row.senderUid), nickname: label(row.sendNickName), remark: label(row.sendRemarkName),
    member_name: label(row.sendMemberName), conversation_name: null }
}
function normalize(value: unknown, account: string, media: boolean) {
  const row = object(value)
  const kind = row.chatType === 1 ? 'private' : row.chatType === 2 ? 'group' : row.chatType === 8 ? 'device' : undefined
  if (kind === undefined || row.sendStatus !== 2) return undefined
  const elements = array(row.elements).map(object)
  if (elements.length === 0 || (!media && elements.some(element => element.elementType !== 1))) return undefined
  const parts = elements.filter(element => element.elementType === 1).map((element) => {
    const text = object(element.textElement)
    if (text.atType === 1) return '@all'
    if (text.atType === 2 || text.atType === 4) return '@' + identity(text.atNtUid || text.atUid)
    if (text.atType !== undefined && text.atType !== 0) return undefined
    return identity(text.content)
  })
  if (parts.some(part => part === undefined)) return undefined
  if (parts.length === 0 && !elements.some(element => element.media !== undefined)) return undefined
  const text = parts.join('')
  const seconds = Number(identity(row.msgTime))
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error('qq_bridge_invalid_time')
  return { platform: 'qq', account, conversation: `qq:${kind}:${identity(row.peerUid)}`,
    native_id: `${identity(row.msgSeq)}:${identity(row.msgId)}`,
    sender: identity(row.senderUin || row.senderUid), text,
    occurred_at: new Date(seconds * 1000).toISOString().replace('.000Z', 'Z') }
}

/** Owns polling and waits for every admitted native commit before disposal. */
export class QQBridgeCapture {
  private readonly abort = new AbortController()
  private readonly task: Promise<void>
  private state: 'scanning' | 'waiting' | 'error' | 'paused' = 'scanning'
  private child: SubprocessHandle | undefined
  private exited: Promise<void> = Promise.resolve()
  private launching: Promise<void> | undefined
  private launchAttempts = 0
  private liveError = false
  private mediaError = false
  private captureGap = false
  private historyWake: (() => void) | undefined
  private forceHistory = false
  private observations = 0
  private readonly mediaTasks = new Map<string, Promise<void>>()
  private mediaRetryOffset = 0
  private readonly pendingMedia = new Set<string>()
  private readonly recentMedia = new Set<string>()
  private readonly mediaSources = new Map<string, string>()
  private readonly freeMediaSources = new Set<string>()
  private mediaProgress: Promise<void> | undefined
  private mediaDownloads: QQDownloadHealth | undefined
  private lastSuccess: string | null = null

  constructor(private readonly config: QQBridgeConfig, private readonly client: Pick<RustClient, 'control'> & { readonly directoryMetadata?: boolean; readonly mediaChunks?: boolean; readonly sourceCheckpointPaging?: boolean }, private readonly grants: readonly string[], private readonly processes?: Pick<SubprocessRuntime, 'spawn'>) {
    if (!isAbsolute(config.socket)) throw new Error('qq_bridge_absolute_socket_required')
    if (config.launch?.mode === 'application' && process.platform !== 'darwin') throw new Error('qq_bridge_application_requires_macos')
    this.task = Promise.all([this.run(), this.live(), this.retryMedia()]).then(() => {})
  }

  /** Returns content-free source health for the accepted account. */
  health() {
    return { id: 'qq-local', enabled: !this.abort.signal.aborted, state: (this.liveError || this.mediaError || this.captureGap) && this.state !== 'paused' ? 'error' as const : this.state,
      observations: this.observations, lastSuccessMs: this.lastSuccess, mediaDownloads: this.mediaDownloads,
      error: this.liveError ? 'qq_bridge_unavailable' : this.state === 'error' ? 'qq_bridge_history_unavailable'
        : this.mediaError ? 'qq_bridge_media_unavailable' : this.captureGap ? 'qq_bridge_capture_gap' : null }
  }

  /** Requests another history round without closing the QQ process or live listener. */
  synchronize(): void {
    if (this.historyWake === undefined) this.forceHistory = true
    else this.historyWake()
  }

  private waitHistory(): Promise<void> {
    if (this.forceHistory) { this.forceHistory = false; return Promise.resolve() }
    return new Promise((resolve) => {
      const stop = () => {
        clearTimeout(timer)
        this.abort.signal.removeEventListener('abort', stop)
        this.historyWake = undefined
        resolve()
      }
      const timer = setTimeout(stop, this.config.intervalMs)
      this.historyWake = stop
      this.abort.signal.addEventListener('abort', stop, { once: true })
      if (this.cancelled()) stop()
    })
  }

  /** Opens the QQ login window or starts a stopped copy for an explicit settings action. */
  async login(): Promise<void> {
    try {
      await this.request('openLogin')
    } catch (error) {
      if (!this.socketUnavailable(error) || this.config.launch === undefined || this.cancelled()) throw error
      if (this.child === undefined && this.launching === undefined) this.launchAttempts = 0
      if (!await this.recover(error)) throw new Error('qq_bridge_launch_unavailable', { cause: error })
    }
  }

  /** Stops socket work and waits for the final journal commit. */
  async close(): Promise<void> {
    this.abort.abort()
    this.child?.terminate()
    await this.task
    await this.launching?.catch(() => { this.liveError = true })
    this.child?.terminate()
    await this.exited
    this.state = 'paused'
  }

  private cancelled(): boolean { return this.abort.signal.aborted }

  private socketUnavailable(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ECONNREFUSED')
  }

  private async recover(error: unknown): Promise<boolean> {
    if (this.config.launch === undefined || this.cancelled() || this.child !== undefined || !this.socketUnavailable(error)) return false
    if (this.launching === undefined) {
      if (this.launchAttempts >= 2) return false
      this.launchAttempts++
      this.launching = this.launch().finally(() => { this.launching = undefined })
    }
    try { await this.launching; return true } catch (_failure) { this.liveError = true; return false }
  }

  private async launch(): Promise<void> {
    const config = this.config.launch
    if (config === undefined || this.processes === undefined) throw new Error('qq_bridge_launch_unavailable')
    for (const file of [config.executable, config.entry, config.stateDirectory]) {
      if (!isAbsolute(file)) throw new Error('qq_bridge_absolute_path_required')
    }
    for (const [file, expected] of [[config.executable, config.sha256], [config.entry, config.entrySha256]] as const) {
      if (createHash('sha256').update(await readFile(file)).digest('hex') !== expected) throw new Error('qq_bridge_hash_mismatch')
    }
    if (dirname(this.config.socket) !== config.stateDirectory) throw new Error('qq_bridge_socket_directory_mismatch')
    const directory = await lstat(config.stateDirectory)
    if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) !== 0) throw new Error('qq_bridge_private_directory_required')
    let application: string | undefined
    if (config.mode === 'application') {
      application = dirname(dirname(dirname(config.executable)))
      if (!application.endsWith('.app') || basename(dirname(config.executable)) !== 'MacOS'
        || basename(dirname(dirname(config.executable))) !== 'Contents'
        || config.entry !== join(application, 'Contents/Resources/app/cantilune-probe.cjs')) throw new Error('qq_bridge_application_path_mismatch')
      const bootstrap = object(JSON.parse(await readFile(join(dirname(config.entry), 'cantilune-bridge.json'), 'utf8')))
      if (bootstrap.account !== this.config.account || bootstrap.stateDirectory !== config.stateDirectory) throw new Error('qq_bridge_application_config_mismatch')
    }
    try {
      const socket = await lstat(this.config.socket)
      if (!socket.isSocket() || socket.uid !== directory.uid) throw new Error('qq_bridge_socket_owner_mismatch')
      await unlink(this.config.socket)
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
    }
    this.abort.signal.throwIfAborted()
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]))
    for (const key of ['PATH', 'HOME', 'TMPDIR']) if (process.env[key] !== undefined) env[key] = process.env[key]
    env.CANTILUNE_QQ_PROBE = config.stateDirectory
    env.CANTILUNE_QQ_ACCOUNT = this.config.account
    const argv = application === undefined ? [config.executable, '--user-data-dir=' + config.stateDirectory]
      : ['/usr/bin/open', '-g', '-a', application]
    const child = this.processes.spawn({ argv,
      cwd: dirname(config.executable), env, graceMs: config.stopTimeoutMs,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
    this.child = child
    child.stdout?.resume()
    child.stderr?.resume()
    this.exited = (async () => {
      try { await child.done } catch (_error) { this.liveError = true }
      child.terminate()
      if (!await child.waitForExit()) { this.liveError = true; return }
      if (this.child === child) this.child = undefined
    })()
    void this.exited.catch(() => { this.liveError = true })
    if (application !== undefined) {
      const outcome = await child.done
      await this.exited
      if (outcome.exitCode !== 0) throw new Error('qq_bridge_application_launch_failed')
    }
  }

  private async request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const directory = await lstat(dirname(this.config.socket))
    if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) !== 0
      || directory.uid !== process.getuid?.()) throw new Error('qq_bridge_private_directory_required')
    const { signal } = this.abort
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const socket = connect(this.config.socket)
      const chunks: Buffer[] = []
      let bytes = 0
      const stop = () => socket.destroy(new Error('qq_bridge_cancelled'))
      signal.addEventListener('abort', stop, { once: true })
      socket.setTimeout(this.config.requestTimeoutMs, () => socket.destroy(new Error('qq_bridge_timeout')))
      socket.on('error', reject)
      socket.on('close', () => { signal.removeEventListener('abort', stop) })
      socket.on('connect', () => { socket.write(JSON.stringify({ ...params, method, account: this.config.account }) + '\n') })
      socket.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > this.config.responseBytes) { socket.destroy(new Error('qq_bridge_response_limit')); return }
        chunks.push(chunk)
      })
      socket.on('end', () => {
        try {
          const reply = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          if ('error' in reply) throw new Error('qq_bridge_request_failed')
          resolve(reply.result)
        } catch (error) { reject(error instanceof Error ? error : new Error('qq_bridge_invalid_reply')) }
        socket.destroy()
      })
    })
  }

  private async ingest(raw: unknown[], delivery?: { source: string; cursor: string }): Promise<void> {
    if (this.client.directoryMetadata === true) {
      const entries = raw.map(directoryEntry).filter(entry => entry !== undefined)
        .filter(entry => entry.nickname !== null || entry.remark !== null || entry.member_name !== null)
        .filter(entry => this.grants.length === 0 || this.grants.includes(entry.conversation))
      if (entries.length > 0) await this.client.control('directory_upsert', { account: this.config.account, entries })
    }
    const records = raw.map(value => normalize(value, this.config.account, this.client.mediaChunks === true))
      .filter(value => value !== undefined)
      .filter(value => this.grants.length === 0 || this.grants.includes(value.conversation))
    if (records.length === 0 && delivery === undefined) return
    const cursor = delivery === undefined ? createHash('sha256').update(JSON.stringify(records)).digest('hex') : delivery.cursor
    const hasMedia = raw.some(value => array(object(value).elements).some(element => object(element).media !== undefined))
    if (this.client.mediaChunks === true && hasMedia) {
      const committed = object(await this.client.control('ingest', { account: this.config.account, source: 'qq-local-media-observations', cursor, messages: records }))
      const suppressed = new Set(Array.isArray(committed.suppressed) ? committed.suppressed : [])
      for (const value of raw) {
        const record = normalize(value, this.config.account, true)
        if (record === undefined || (this.grants.length > 0 && !this.grants.includes(record.conversation))) continue
        const messageId = createHash('sha256').update(JSON.stringify([record.platform, record.account, record.conversation, record.native_id])).digest('hex')
        if (suppressed.has(messageId)) continue
        const previous = this.mediaTasks.get(messageId)
        const task = (async () => {
          if (previous !== undefined) await previous
          await this.captureAttachments(object(value), messageId, delivery === undefined ? 'download'
            : delivery.source === 'qq-local-events:' + this.config.account ? 'live' : 'history')
        })()
        this.mediaTasks.set(messageId, task)
        try { await task } finally {
          if (this.mediaTasks.get(messageId) === task) this.mediaTasks.delete(messageId)
        }
      }
    }
    await this.client.control('ingest', { account: this.config.account, source: delivery?.source ?? 'qq-local-history', cursor, messages: records })
    this.observations += records.length
  }

  private async captureAttachments(message: Record<string, unknown>, messageId: string, mode: 'download' | 'live' | 'history'): Promise<void> {
    if (this.mediaProgress === undefined) {
      this.mediaProgress = readSourceCheckpoints(this.client, this.config.account, 'qq-local-media-retry-', this.abort.signal).then((rows) => {
        this.loadMediaSources(rows)
      }).catch((error: unknown) => { this.mediaProgress = undefined; throw error })
    }
    await this.mediaProgress
    let source = this.mediaSources.get(messageId)
    const inspect = async () => {
      const result = object(await this.client.control('query', {
        account: this.config.account, method: 'get_context', messageId, limit: 1,
      }))
      const item = array(result.items).map(object).find(item => item.messageId === messageId)
      if (item === undefined) throw new Error('qq_media_missing_message')
      return new Set(array(item.attachments).map(object).filter(item => item.state === 'available').map(item => item.mediaId))
    }
    const elements = array(message.elements).map((value, index): Record<string, unknown> & { elementId: string } => {
      const element = object(value)
      return { ...element, elementId: typeof element.elementId === 'string' && element.elementId.length > 0 ? element.elementId : String(index) }
    })
    const missing = (available: Set<unknown>) => elements.filter((element) => {
      if (element.media === undefined || element.media === null) return false
      const id = element.elementId
      const mediaId = createHash('sha256').update(JSON.stringify([messageId, id])).digest('hex')
      return !available.has(mediaId)
    })
    const pending = missing(await inspect())
    if (pending.length > 0) {
      // Completed queue slots can hold later retries without growing one source per attachment forever.
      source ??= this.freeMediaSources.values().next().value ?? `qq-local-media-retry-${messageId}`
      this.freeMediaSources.delete(source)
      this.mediaSources.set(messageId, source)
      // Persist the retry before acknowledging either live delivery or history progress.
      await this.client.control('ingest', { account: this.config.account, source, cursor: JSON.stringify(message), messages: [] })
      this.pendingMedia.add(source)
      if (mode === 'live') this.recentMedia.add(source)
      await captureQQMedia(
        this.client, this.config.account, messageId, pending, this.config.media, this.abort.signal, mode !== 'download' ? undefined : async (elementId) => {
          try {
            const result = object(await this.request('downloadMedia', {
              peer: { chatType: message.chatType, peerUid: message.peerUid }, msgId: message.msgId, elementId,
              maxBytes: this.config.media?.maxBytes, timeoutMs: Math.min(this.config.requestTimeoutMs, 600000),
            }))
            return result.state === 'available' && typeof result.path === 'string' ? result.path : undefined
          } catch (_error) {
            this.abort.signal.throwIfAborted()
            return undefined
          }
        })
    }
    if (source !== undefined && this.pendingMedia.has(source) && (pending.length === 0 || missing(await inspect()).length === 0)) {
      await this.client.control('ingest', { account: this.config.account, source, cursor: 'complete', messages: [] })
      this.pendingMedia.delete(source)
      this.recentMedia.delete(source)
      this.mediaSources.delete(messageId)
      this.freeMediaSources.add(source)
    }
  }

  private loadMediaSources(checkpoints: readonly SourceCheckpoint[]): void {
    for (const checkpoint of checkpoints) {
      if (typeof checkpoint.sourceId !== 'string' || !checkpoint.sourceId.startsWith('qq-local-media-retry-')) continue
      const source = checkpoint.sourceId
      if (checkpoint.checkpoint === 'complete') {
        if (![...this.mediaSources.values()].includes(source)) this.freeMediaSources.add(source)
        continue
      }
      const raw: unknown = JSON.parse(identity(checkpoint.checkpoint))
      const record = normalize(raw, this.config.account, true)
      if (record === undefined) throw new Error('qq_bridge_invalid_media_checkpoint')
      const id = createHash('sha256').update(JSON.stringify([record.platform, record.account, record.conversation, record.native_id])).digest('hex')
      if (![...this.mediaSources.values()].includes(source)) this.mediaSources.set(id, source)
      this.pendingMedia.add(source)
      this.freeMediaSources.delete(source)
    }
  }

  private async recent(peer: { chatType: unknown; peerUid: string }, source: string, checkpoint: unknown): Promise<void> {
    const saved = typeof checkpoint === 'string' ? object(JSON.parse(checkpoint)) : {}
    const high = saved.high === undefined ? '0' : identity(saved.high)
    if (!/^\d+$/.test(high)) throw new Error('qq_bridge_invalid_cursor')
    let before = saved.before === undefined ? '0' : identity(saved.before)
    let top = saved.top === undefined ? high : identity(saved.top)
    if (!/^\d+$/.test(top)) throw new Error('qq_bridge_invalid_cursor')
    const seen = new Set<string>()
    for (let page = 0; page < this.config.historyPages; page++) {
      this.abort.signal.throwIfAborted()
      const response = object(await this.request('history', { peer, before }))
      if (response.result !== 0) throw new Error('qq_bridge_history_failed')
      const messages = array(response.msgList)
      const rows = messages.map(object)
      for (const row of rows) {
        const sequence = identity(row.msgSeq)
        if (!/^\d+$/.test(sequence)) throw new Error('qq_bridge_invalid_cursor')
        if (BigInt(sequence) > BigInt(top)) top = sequence
      }
      const complete = high === '0' || rows.length === 0 || rows.some(row => BigInt(identity(row.msgSeq)) <= BigInt(high))
      const unseen = messages.filter(value => BigInt(identity(object(value).msgSeq)) > BigInt(high))
      if (complete) {
        await this.ingest(unseen, { source, cursor: JSON.stringify({ high: top }) })
        return
      }
      const oldest = rows.reduce((left, right) => BigInt(identity(left.msgSeq)) < BigInt(identity(right.msgSeq)) ? left : right)
      const next = identity(oldest.msgId)
      if (next === before || seen.has(next)) throw new Error('qq_bridge_history_stalled')
      await this.ingest(unseen, { source, cursor: JSON.stringify({ high, top, before: next }) })
      seen.add(next)
      before = next
    }
  }

  private async sweep(): Promise<void> {
    const status = object(await this.request('status'))
    if (status.account !== this.config.account) throw new Error('qq_bridge_account_mismatch')
    const checkpoints = await readSourceCheckpoints(this.client, this.config.account, 'qq-local-history-', this.abort.signal)
    const contacts = object(await this.request('contacts'))
    for (const value of array(object(contacts.info).changedList)) {
      const contact = object(value)
      if (![1, 2, 8].includes(Number(contact.chatType))) continue
      const peer = { chatType: contact.chatType, peerUid: identity(contact.peerUid) }
      const kind = peer.chatType === 1 ? 'private' : peer.chatType === 2 ? 'group' : 'device'
      const conversation = `qq:${kind}:${peer.peerUid}`
      if (this.grants.length > 0 && !this.grants.includes(conversation)) continue
      if (this.client.directoryMetadata === true) await this.client.control('directory_upsert', {
        account: this.config.account, entries: [{ conversation, sender: '', identity: null, nickname: null,
          remark: null, member_name: null, conversation_name: label(contact.remark) ?? label(contact.peerName) }],
      })
      const source = 'qq-local-history-' + createHash('sha256').update(JSON.stringify([this.config.account, peer])).digest('hex')
      const recentSource = source + '-recent'
      const recentCheckpoint = checkpoints.find(item => item.sourceId === recentSource)?.checkpoint
      const recentPosition = typeof recentCheckpoint === 'string' ? object(JSON.parse(recentCheckpoint)) : {}
      const unchanged = typeof contact.msgSeq === 'string' && /^\d+$/.test(contact.msgSeq)
        && typeof recentPosition.high === 'string' && /^\d+$/.test(recentPosition.high)
        && recentPosition.before === undefined && BigInt(contact.msgSeq) <= BigInt(recentPosition.high)
      if (!unchanged) await this.recent(peer, recentSource, recentCheckpoint)
      const savedCursor = checkpoints.find(item => item.sourceId === source)?.checkpoint
      if (savedCursor === 'complete') continue
      let before = typeof savedCursor === 'string' ? savedCursor : '0'
      const seen = new Set<string>()
      for (let page = 0; page < this.config.historyPages; page++) {
        this.abort.signal.throwIfAborted()
        const response = object(await this.request('history', { peer, before }))
        if (response.result !== 0) throw new Error('qq_bridge_history_failed')
        const messages = array(response.msgList)
        if (messages.length === 0) {
          await this.ingest([], { source, cursor: 'complete' })
          break
        }
        const oldest = messages.map(object).reduce((left, right) =>
          BigInt(identity(left.msgSeq)) < BigInt(identity(right.msgSeq)) ? left : right)
        const next = identity(oldest.msgId)
        if (next === before || seen.has(next)) {
          throw new Error('qq_bridge_history_stalled')
        }
        await this.ingest(messages, { source, cursor: next })
        seen.add(next)
        before = next
      }
    }
  }

  private async retryMedia(): Promise<void> {
    if (this.client.mediaChunks !== true || this.config.media === undefined) return
    while (!this.cancelled()) {
      try {
        const rows = await readSourceCheckpoints(this.client, this.config.account, 'qq-local-media-retry-', this.abort.signal)
        this.loadMediaSources(rows)
        const pending = rows.filter(row => row.checkpoint !== 'complete')
        const recent = pending.filter(row => this.recentMedia.has(row.sourceId)).slice(0, this.config.historyPages)
        const selected = new Set(recent.map(row => row.sourceId))
        const historical: SourceCheckpoint[] = []
        const historicalLimit = this.config.historyPages - recent.length
        for (let index = 0; index < Math.min(pending.length, historicalLimit); index++) {
          const row = pending[(this.mediaRetryOffset + index) % pending.length]
          if (row !== undefined && !selected.has(row.sourceId)) historical.push(row)
        }
        this.mediaRetryOffset = pending.length === 0 ? 0 : (this.mediaRetryOffset + historicalLimit) % pending.length
        for (const row of [...recent, ...historical]) {
          this.recentMedia.delete(row.sourceId)
          await this.ingest([JSON.parse(identity(row.checkpoint))])
        }
        this.mediaError = false
      } catch (error) {
        if (this.cancelled()) return
        this.mediaError = true
        await this.recover(error)
      }
      try { await delay(this.config.intervalMs, undefined, { signal: this.abort.signal }) }
      catch (error) { if (this.cancelled()) return; throw error }
    }
  }

  private async live(): Promise<void> {
    let cursor = 0
    let seenFaults = 0
    let epoch: string | undefined
    let loginEpoch: string | undefined
    while (!this.cancelled()) {
      try {
        const status = object(await this.request('status'))
        if (status.account === undefined && status.loginReady !== false) {
          const attemptEpoch = identity(status.epoch)
          if (loginEpoch !== attemptEpoch) {
            loginEpoch = attemptEpoch
            await this.request('login')
          }
        }
        if (status.account !== this.config.account) throw new Error('qq_bridge_account_mismatch')
        this.mediaDownloads = downloadHealth(status.mediaDownloads)
        if (typeof status.events !== 'number') throw new Error('qq_bridge_invalid_status')
        const faults = status.faults ?? 0
        if (typeof faults !== 'number' || !Number.isSafeInteger(faults) || faults < 0) throw new Error('qq_bridge_invalid_status')
        const nextEpoch = identity(status.epoch)
        if (nextEpoch !== epoch) {
          const saved = await readSourceCheckpoints(this.client, this.config.account, 'qq-local-events:' + this.config.account, this.abort.signal)
          const source = saved.find(item => item.sourceId === 'qq-local-events:' + this.config.account)
          const checkpoint = typeof source?.checkpoint === 'string' ? object(JSON.parse(source.checkpoint)) : {}
          if (checkpoint.epoch === nextEpoch && (!Number.isSafeInteger(checkpoint.cursor) || typeof checkpoint.cursor !== 'number' || checkpoint.cursor < 0)) throw new Error('qq_bridge_invalid_cursor')
          cursor = checkpoint.epoch === nextEpoch && typeof checkpoint.cursor === 'number' ? checkpoint.cursor : 0
          epoch = nextEpoch
          seenFaults = 0
        }
        if (faults > seenFaults) {
          seenFaults = faults
          this.captureGap = true
          this.synchronize()
        }
        const events = array(await this.request('events', { after: cursor, epoch: nextEpoch })).map(object)
        for (const event of events) {
          if (!Number.isSafeInteger(event.id) || typeof event.id !== 'number' || event.id <= cursor) throw new Error('qq_bridge_invalid_cursor')
          await this.ingest([event.message], { source: 'qq-local-events:' + this.config.account, cursor: JSON.stringify({ epoch: nextEpoch, cursor: event.id }) })
          cursor = event.id
          await this.acknowledge(cursor, nextEpoch)
        }
        if (events.length === 0) await this.acknowledge(cursor, nextEpoch)
      } catch (error) {
        if (this.cancelled()) return
        this.liveError = true
        this.mediaDownloads = undefined
        await this.recover(error)
      }
      try { await delay(this.config.intervalMs, undefined, { signal: this.abort.signal }) }
      catch (error) { if (this.cancelled()) return; throw error }
    }
  }

  private async acknowledge(cursor: number, epoch: string): Promise<void> {
    await this.request('ack', { cursor, epoch })
    this.liveError = false
    this.lastSuccess = String(Date.now())
  }

  private async run(): Promise<void> {
    while (!this.cancelled()) {
      try {
        this.state = 'scanning'
        await this.sweep()
        this.state = 'waiting'
        this.lastSuccess = String(Date.now())
      } catch (error) {
        if (this.cancelled()) return
        this.state = 'error'
        await this.recover(error)
      }
      await this.waitHistory()
    }
  }
}
