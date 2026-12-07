/** Authenticated management access to the message runtime; no method registers a model tool. */
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { Context, type Volatile } from '@moonweaveai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import z from '@moonweaveai/schemastery'
import { Remote, TypertRemoteService, RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-experimental-messages'
import type { CaptureSnapshot, NativeMessageEpoch, MessageImportJobId } from '@moonweaveai/cantilune-experimental-messages/capture-types'

/** Content-free management observation timing. */
export interface Config {
  /** Delay between source health snapshots; updates apply to the next wait. */
  statusIntervalMs: Volatile<number>
  /** Maximum UTF-8 bytes retained by one memory-only native export or staged import. */
  exportMaxBytes: Volatile<number>
  /** Maximum native jobs of each archive operation type. */
  exportMaxJobs: Volatile<number>
  /** Maximum raw JSONL bytes returned by one native export page. */
  exportPageBytes: Volatile<number>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Content-free message source management for authenticated browser clients. */
    messageController: MessageController
  }
}

/** The runtime owns authorization, storage, and source jobs; this service owns the Remote methods. */
export default class MessageController extends TypertRemoteService {
  static inject = ['messageRuntime', 'typert']
  static Config = z.object({
    statusIntervalMs: z.number().min(1).max(60000).step(1).default(1000).volatile(),
    exportMaxBytes: z.number().min(1).max(1073741824).step(1).default(268435456).volatile(),
    exportMaxJobs: z.number().min(1).max(16).step(1).default(2).volatile(),
    exportPageBytes: z.number().min(1024).max(262144).step(1).default(262144).volatile(),
  })

  constructor(ctx: Context, private readonly config: Config) { super(ctx, 'messageController', { namespace: 'messages' }) }

  /** Authorizes a paused source without accepting executable paths from the browser.
   * @param source - accepted source identifier.
   * @param epoch - current native connection shown by the settings page.
   */
  @Remote
  async authorizeSource(source: string, epoch: NativeMessageEpoch): Promise<void> {
    try { await this.ctx.messageRuntime.authorizeSource(source, epoch) }
    catch { throw new RemoteError('gateway/internal', 'Source authorization failed; pause and save the source before retrying', {}) }
  }

  /** Authorizes the accepted native storage only after a user presses its settings action.
   * @param home - accepted storage directory shown by the settings form.
   * @param sha256 - accepted native executable digest shown by the settings form.
   */
  @Remote
  async authorizeCredentials(home: string, sha256: string): Promise<void> {
    try { await this.ctx.messageRuntime.authorizeCredentials(home, sha256) }
    catch { throw new RemoteError('gateway/internal', 'Native credential authorization failed', {}) }
  }

  /**
   * Read runtime availability and configured source health without reading message bodies.
   * @returns current source states, counts, last-success times, and refusal codes.
   */
  @Remote
  status(): Promise<CaptureSnapshot> { return this.ctx.messageRuntime.health() }

  /**
   * Observe source health independently of model Sessions and source worker lifetimes.
   * @param signal - browser observation or Remote withdrawal lifetime.
   * @returns complete content-free snapshots until cancelled.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<CaptureSnapshot> {
    while (!signal.aborted) {
      yield await this.status()
      try { await delay(this.config.statusIntervalMs.get(), undefined, { signal }) }
      catch (error) { if (aborted(signal)) return; throw error }
    }
  }

  /**
   * Request a bounded historical sweep without granting new accounts or changing automatic capture intent.
   * @param source - configuration name of an already authorized source.
   * @param epoch - current native connection shown by the settings page.
   * @returns after the request is admitted; completion appears in status.
   */
  @Remote
  async sync(source: string, epoch: NativeMessageEpoch): Promise<void> {
    if (!/^[A-Za-z0-9_-]+$/.test(source)) throw new RemoteError('gateway/bad-request', 'Invalid message source name', {})
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'capture_sync', { source_id: source }) }
    catch { throw new RemoteError('gateway/internal', 'Message history synchronization is unavailable', {}) }
  }

  /**
   * Cancel an admitted historical sweep; continuous capture remains controlled by accepted source settings.
   * @param source - configuration name of the authorized source.
   * @param epoch - current native connection shown by the settings page.
   * @returns after pending work is cancelled and a one-shot reader exits.
   */
  @Remote
  async cancelSync(source: string, epoch: NativeMessageEpoch): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(source)) throw new RemoteError('gateway/bad-request', 'Invalid message source name', {})
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'capture_cancel_sync', { source_id: source }) }
    catch { throw new RemoteError('gateway/internal', 'Message history synchronization could not be cancelled', {}) }
  }

  /**
   * Prepare, start, stop, or inspect the profile-owned QQ provider.
   * @param account - account accepted by the QQ provider configuration.
   * @param action - fixed provider operation; QQ sending and arbitrary URLs are unavailable.
   * @param epoch - current native connection shown by the settings page.
   * @returns content-free provider status or an ephemeral login QR image.
   */
  @Remote
  async qq(account: string, epoch: NativeMessageEpoch, action: 'prepare' | 'start' | 'stop' | 'status' | 'login'): Promise<string> {
    if (!['prepare', 'start', 'stop', 'status', 'login'].includes(action)) {
      throw new RemoteError('gateway/bad-request', 'Invalid QQ provider operation', {})
    }
    try { return JSON.stringify(await this.ctx.messageRuntime.provider(action, undefined, { account, epoch })) }
    catch { throw new RemoteError('gateway/internal', 'QQ provider operation failed; check provider configuration and authorization', {}) }
  }

  /**
   * Store the provider signature-service token in the native OS credential store.
   * @param account - account accepted by the QQ provider configuration.
   * @param token - write-only masked input; never part of settings or a response.
   * @param epoch - current native connection shown by the settings page.
   * @returns after native credential storage confirms the write; provider validation is reported by login status.
   */
  @Remote
  async qqAuthorize(account: string, epoch: NativeMessageEpoch, token: string): Promise<void> {
    if (typeof token !== 'string' || token.trim().length === 0 || token.length > 8192) {
      throw new RemoteError('gateway/bad-request', 'Invalid QQ provider credential', {})
    }
    try { await this.ctx.messageRuntime.provider('authorize', token, { account, epoch }) }
    catch { throw new RemoteError('gateway/internal', 'QQ provider credential could not be stored', {}) }
  }

  /** Begin a bounded native text import for an already authorized account.
   * @param account - target account, also required in the archive header.
   * @param records - exact archive row count.
   * @param epoch - accepted native connection.
   * @returns opaque staging job ID; no messages are committed yet.
   */
  @Remote
  async beginImport(account: string, records: number, epoch: NativeMessageEpoch): Promise<MessageImportJobId> {
    if (!Number.isSafeInteger(records) || records < 0) throw new RemoteError('gateway/bad-request', 'Invalid archive record count', {})
    try {
      const result = object(await this.ctx.messageRuntime.controlFenced(epoch, 'data_import_begin', { account, records, max_bytes: this.config.exportMaxBytes.get(), max_jobs: this.config.exportMaxJobs.get() }))
      if (typeof result.job !== 'string' || !/^[a-f0-9-]{36}$/.test(result.job)) throw new Error('invalid_import_job')
      return brandString<MessageImportJobId>(result.job)
    } catch { throw new RemoteError('gateway/internal', 'Text archive staging could not start', {}) }
  }

  /** Stage complete JSONL rows without committing records.
   * @param job - native staging job ID.
   * @param lines - complete rows within the native page limit.
   * @param epoch - native connection which created the job.
   */
  @Remote
  async appendImport(job: MessageImportJobId, lines: string, epoch: NativeMessageEpoch): Promise<void> {
    if (Buffer.byteLength(lines, 'utf8') > 262144) throw new RemoteError('gateway/bad-request', 'Archive page exceeds the native limit', {})
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'data_import_append', { job, lines }) }
    catch { throw new RemoteError('gateway/internal', 'Archive rows were rejected; no import has committed', {}) }
  }

  /** Commit a complete archive; the target's collectors must be paused.
   * @param account - authorized target account.
   * @param job - native staging job ID.
   * @param epoch - native connection which created the job.
   */
  @Remote
  async finishImport(account: string, job: MessageImportJobId, epoch: NativeMessageEpoch): Promise<void> {
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'data_import_finish', { account, job }) }
    catch { throw new RemoteError('gateway/internal', 'Import completion was not confirmed; inspect stored records before retrying', {}) }
  }

  /** Discard uncommitted import rows; committed messages are unaffected.
   * @param job - native staging job ID.
   * @param epoch - native connection which created the job.
   */
  @Remote
  async cancelImport(job: MessageImportJobId, epoch: NativeMessageEpoch): Promise<void> {
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'data_import_cancel', { job }) }
    catch { throw new RemoteError('gateway/internal', 'Import cleanup unavailable; native shutdown discards staging', {}) }
  }

  /**
   * Stream an immutable account-scoped JSONL snapshot; cancellation releases the native memory snapshot.
   * @param account - account already granted by the message runtime.
   * @param signal - browser download or Remote lifetime.
   * @param epoch - current native connection shown by the settings page.
   * @returns a header followed by every captured message, with no credentials or raw inbox envelopes.
   */
  @Remote({ mode: 'stream' })
  async *exportMessages(account: string, epoch: NativeMessageEpoch, signal: AbortSignal): AsyncIterable<string> {
    const runtime = this.ctx.messageRuntime
    let job: Branded<'MessageExportJobId'> | undefined
    try {
      signal.throwIfAborted()
      const started = object(await runtime.controlFenced(epoch, 'data_export_begin', {
        account, max_bytes: this.config.exportMaxBytes.get(), max_jobs: this.config.exportMaxJobs.get(),
      }))
      if (typeof started.job !== 'string' || !/^[a-f0-9-]{36}$/.test(started.job)
        || typeof started.records !== 'number' || !Number.isSafeInteger(started.records) || started.records < 0) throw new Error('invalid_export')
      job = brandString<Branded<'MessageExportJobId'>>(started.job)
      yield JSON.stringify({ archive_version: 1, account, records: started.records }) + '\n'
      let after = brandString<Branded<'MessageExportCursor'>>(''), written = 0
      while (true) {
        signal.throwIfAborted()
        const page = object(await runtime.controlFenced(epoch, 'data_export_page', { job, after, max_bytes: this.config.exportPageBytes.get() }))
        if (!Array.isArray(page.rows) || !page.rows.every((row: unknown) => typeof row === 'string')
          || typeof page.after !== 'string' || typeof page.done !== 'boolean'
          || (!page.done && (page.after === after || page.rows.length === 0))) throw new Error('invalid_export')
        for (const row of page.rows) { written++; yield row + '\n' }
        if (page.after !== '' && !/^[a-f0-9]{64}$/.test(page.after)) throw new Error('invalid_export_cursor')
        after = brandString<Branded<'MessageExportCursor'>>(page.after)
        if (page.done) break
      }
      if (written !== started.records) throw new Error('incomplete_export')
    } catch {
      throw new RemoteError('gateway/internal', 'Message export failed; no complete archive was produced', {})
    } finally {
      if (job !== undefined) {
        try { await runtime.controlFenced(epoch, 'data_export_close', { job }) }
        catch { this.ctx.logger.warn('Message export snapshot cleanup unavailable; native process shutdown releases the snapshot.') }
      }
    }
  }

  /**
   * Delete authorized local records only after all capture for the account is paused.
   * @param account - account already granted by the runtime.
   * @param confirmation - exact account confirmation entered in the settings page.
   * @param epoch - current native connection shown by the settings page.
   * @returns after deletion and consumer revocation commit; original client databases are not accessed.
   */
  @Remote
  async deleteMessages(account: string, confirmation: string, epoch: NativeMessageEpoch): Promise<void> {
    if (!account || confirmation !== account) throw new RemoteError('gateway/bad-request', 'Confirm the account before deletion', {})
    try { await this.ctx.messageRuntime.controlFenced(epoch, 'data_delete', { account, confirmation }) }
    catch { throw new RemoteError('gateway/internal', 'Pause every source for this account before deleting local records, then retry', {}) }
  }
}

function aborted(signal: AbortSignal): boolean { return signal.aborted }
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('invalid_native_response')
  return value as Record<string, unknown>
}
