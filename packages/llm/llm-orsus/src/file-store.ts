/** Orsus Files API upload reuse, invalidation, and quota recovery. @module orsus-llm-orsus/file-store */

import type { RequestImageAttachment } from '@moonweaveai/orsus-attachment'
import { LlmError } from '@moonweaveai/orsus-llm'
import { OrsusFilesClient, isFilesQuotaError } from './files-api.ts'
import type { OrsusFileId } from './file-id.ts'
import { messagesApiRoot } from './messages-api.ts'
import { orsusFileScope, OrsusUploadIndex } from './upload-index.ts'
import type { OrsusUploadRecord } from './upload-index.ts'

/** Shared Files-store limit for each request image, including file-id references. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024
const OWNED_FILE_PREFIX = 'orsus-'
/** Name prefixes of files this store uploaded, including those from releases that used the earlier product name. */
const OWNED_FILE_PREFIXES = [OWNED_FILE_PREFIX, 'dsh-']

/** Resolved file-store policy from the plugin configuration. */
export interface OrsusFilePolicy {
  expiresAfterSeconds: number
  refreshMarginSeconds: number
  quotaCleanupBatch: number
}

/** Connection facts needed by file operations. */
export interface OrsusFileConnection {
  baseURL: string
  /** Provider-resolved authentication headers for this endpoint. */
  headers: Readonly<Record<string, string>>
}

/** Result of one file-id resolution. */
export interface OrsusFileReference {
  record: OrsusUploadRecord
  uploaded: boolean
}

interface FileStoreOptions {
  index?: OrsusUploadIndex
  now?: () => number
  fetch?: typeof fetch
}

interface SharedUpload {
  controller: AbortController
  promise: Promise<OrsusFileReference>
  settled: boolean
  waiters: number
}

/** The Files resource's parent URL identifies the upload namespace. */
function fileScope(connection: OrsusFileConnection) {
  return orsusFileScope(
    messagesApiRoot(connection.baseURL),
    JSON.stringify(Object.entries(connection.headers).sort(([left], [right]) => left.localeCompare(right))),
  )
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error
    ? reason
    : new Error('Orsus file upload cancelled with a non-Error reason.', { cause: reason })
}

function uploadFailure(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error('Orsus file upload failed with a non-Error reason.', { cause: error })
}

function waitForUpload(operation: SharedUpload, signal: AbortSignal | undefined): Promise<OrsusFileReference> {
  signal?.throwIfAborted()
  operation.waiters += 1
  let released = false
  const release = (cancelledReason?: Error): void => {
    if (released) return
    released = true
    operation.waiters -= 1
    if (cancelledReason !== undefined && operation.waiters === 0 && !operation.settled) {
      operation.controller.abort(cancelledReason)
    }
  }
  if (signal === undefined) {
    return operation.promise.finally(() => {
      release()
    })
  }
  return new Promise<OrsusFileReference>((resolve, reject) => {
    const abort = (): void => {
      const reason = abortReason(signal)
      release(reason)
      reject(reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    void operation.promise.then((value) => {
      signal.removeEventListener('abort', abort)
      release()
      resolve(value)
    }, (error: unknown) => {
      signal.removeEventListener('abort', abort)
      release()
      reject(uploadFailure(error))
    })
  })
}

function extension(mediaType: RequestImageAttachment['mediaType']): 'png' | 'jpeg' | 'webp' | 'gif' {
  switch (mediaType) {
    case 'image/png': return 'png'
    case 'image/jpeg': return 'jpeg'
    case 'image/webp': return 'webp'
    case 'image/gif': return 'gif'
  }
}

function filename(version: RequestImageAttachment): string {
  const attachment = String(version.attachment.attachmentId).slice('sha256:'.length, 'sha256:'.length + 16)
  const variant = String(version.variantId).slice('sha256:'.length, 'sha256:'.length + 8)
  return `${OWNED_FILE_PREFIX}${attachment}-${variant}.${extension(version.mediaType)}`
}

/** User-scoped durable file-id reuse for the Orsus route. */
export class OrsusFileStore {
  private readonly index: OrsusUploadIndex
  private readonly now: () => number
  private readonly fetchImpl: typeof fetch | undefined
  private readonly inflight = new Map<string, SharedUpload>()

  /**
   * @param options - testable index, clock, and transport boundaries.
   */
  constructor(options: FileStoreOptions = {}) {
    this.index = options.index ?? new OrsusUploadIndex()
    this.now = options.now ?? Date.now
    this.fetchImpl = options.fetch
  }

  private client(connection: OrsusFileConnection): OrsusFilesClient {
    return new OrsusFilesClient({
      baseURL: connection.baseURL,
      headers: connection.headers,
      ...this.fetchImpl === undefined ? {} : { fetch: this.fetchImpl },
    })
  }

  /**
   * Resolve or upload one deterministic request image. Concurrent calls share one upload while retaining independent waits.
   * @param version - deterministic model-request bytes and complete transformation identity.
   * @param connection - endpoint and API-key snapshot.
   * @param policy - expiry and quota-recovery policy.
   * @param signal - cancellation of this wait; shared transport stops when no waiter remains.
   * @returns a reusable file id and whether this call published a new upload.
   */
  ensureUploaded(
    version: RequestImageAttachment,
    connection: OrsusFileConnection,
    policy: OrsusFilePolicy,
    signal?: AbortSignal,
  ): Promise<OrsusFileReference> {
    signal?.throwIfAborted()
    const scope = fileScope(connection)
    const key = `${scope}\0${version.variantId}`
    let active = this.inflight.get(key)
    if (active?.controller.signal.aborted) {
      this.inflight.delete(key)
      active = undefined
    }
    if (active !== undefined) return waitForUpload(active, signal)
    const controller = new AbortController()
    const shared: SharedUpload = {
      controller,
      settled: false,
      waiters: 0,
      promise: undefined as never,
    }
    shared.promise = this.ensureUploadedOnce(version, connection, policy, controller.signal).then((value) => {
      shared.settled = true
      return value
    }, (error: unknown) => {
      shared.settled = true
      throw uploadFailure(error)
    })
    this.inflight.set(key, shared)
    void shared.promise.finally(() => {
      if (this.inflight.get(key) === shared) this.inflight.delete(key)
    }).catch(() => {})
    return waitForUpload(shared, signal)
  }

  private async ensureUploadedOnce(
    version: RequestImageAttachment,
    connection: OrsusFileConnection,
    policy: OrsusFilePolicy,
    signal: AbortSignal,
  ): Promise<OrsusFileReference> {
    if (version.bytes > MAX_IMAGE_BYTES) {
      throw new LlmError('Orsus image exceeds the 32 MiB per-image limit.', 'INVALID_REQUEST')
    }
    const scope = fileScope(connection)
    const now = this.now()
    const marginMs = policy.refreshMarginSeconds * 1_000
    const cached = await this.index.get(scope, version.variantId, now, marginMs)
    if (cached !== undefined) return { record: cached, uploaded: false }

    const client = this.client(connection)
    const upload = async (): Promise<OrsusUploadRecord> => {
      const remote = await client.upload({
        data: version.data,
        mediaType: version.mediaType,
        filename: filename(version),
        expiresAfterSeconds: policy.expiresAfterSeconds,
        signal,
      })
      if (remote.bytes !== version.data.byteLength) {
        throw new LlmError('Orsus Files API upload response does not match the submitted image.', 'INVALID_RESPONSE')
      }
      return {
        scope,
        attachmentId: version.attachment.attachmentId,
        variantId: version.variantId,
        fileId: remote.id,
        bytes: remote.bytes,
        createdAt: remote.createdAt * 1_000,
        expiresAt: remote.expiresAt * 1_000,
      }
    }

    let candidate: OrsusUploadRecord
    try {
      candidate = await upload()
    } catch (error: unknown) {
      if (!isFilesQuotaError(error)) throw error
      const deleted = await this.reclaimOldestOwned(connection, policy.quotaCleanupBatch, signal)
      if (deleted === 0) throw error
      candidate = await upload()
    }
    const committed = await this.index.commit(candidate, this.now(), marginMs)
    if (!committed.accepted) {
      try {
        await client.delete(candidate.fileId, signal)
      } catch {
        // The winning mapping is durable. A failed duplicate cleanup affects quota only and is retried by recovery.
      }
    }
    return { record: committed.record, uploaded: committed.accepted }
  }

  /**
   * Invalidate exact local mappings in one index update after a model request rejects their remote ids.
   * @param generations - request-image variants with the exact file id the request used for each.
   * @param connection - endpoint and API-key snapshot.
   */
  async invalidate(
    generations: readonly Pick<OrsusUploadRecord, 'variantId' | 'fileId'>[],
    connection: OrsusFileConnection,
  ): Promise<void> {
    await this.index.remove(fileScope(connection), generations)
  }

  /**
   * Delete the indexed remote file for one attachment and remove its local mapping.
   * @param version - exact request-image version to release.
   * @param connection - endpoint and API-key snapshot.
   * @param policy - expiry policy used to locate a reusable mapping.
   * @param signal - request cancellation.
   * @returns whether an indexed file existed and was deleted.
   */
  async release(
    version: RequestImageAttachment,
    connection: OrsusFileConnection,
    policy: OrsusFilePolicy,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const scope = fileScope(connection)
    const record = await this.index.get(
      scope,
      version.variantId,
      this.now(),
      policy.refreshMarginSeconds * 1_000,
    )
    if (record === undefined) return false
    await this.client(connection).delete(record.fileId, signal)
    await this.index.remove(scope, [{ variantId: version.variantId, fileId: record.fileId }])
    return true
  }

  /**
   * Delete the oldest provider files whose names identify harness ownership.
   * @param connection - endpoint and API-key snapshot.
   * @param count - positive maximum number of files to delete.
   * @param signal - request cancellation.
   * @returns number of successfully deleted files.
   */
  async reclaimOldestOwned(
    connection: OrsusFileConnection,
    count: number,
    signal?: AbortSignal,
  ): Promise<number> {
    const client = this.client(connection)
    let after: OrsusFileId | undefined
    const owned: { id: OrsusFileId; createdAt: number }[] = []
    while (true) {
      const page = await client.list({
        ...after === undefined ? {} : { after },
        limit: 1_000,
        ...signal === undefined ? {} : { signal },
      })
      for (const file of page.data) {
        if (!OWNED_FILE_PREFIXES.some(prefix => file.filename.startsWith(prefix))) continue
        owned.push({ id: file.id, createdAt: file.createdAt })
      }
      // The API offers no ascending-order query; retain the oldest candidates across every page.
      owned.sort((left, right) => left.createdAt - right.createdAt)
      owned.splice(count)
      if (!page.hasMore || page.lastId === undefined || page.lastId === after) break
      after = page.lastId
    }
    for (const file of owned) await client.delete(file.id, signal)
    return owned.length
  }

  /**
   * Delete every remote harness-owned file in the active API-key namespace and clear its index.
   * @param connection - endpoint and API-key snapshot.
   * @param signal - request cancellation.
   * @returns number of deleted files.
   */
  async releaseAll(connection: OrsusFileConnection, signal?: AbortSignal): Promise<number> {
    let total = 0
    for (;;) {
      const deleted = await this.reclaimOldestOwned(connection, 1_000, signal)
      total += deleted
      if (deleted < 1_000) break
    }
    await this.index.clear(fileScope(connection))
    return total
  }
}
