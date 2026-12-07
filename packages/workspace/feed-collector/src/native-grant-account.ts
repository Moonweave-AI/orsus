/** Credential storage, attempt ownership, and read cancellation shared by the native feed accounts. */
import { randomBytes } from 'node:crypto'
import type { CredentialKey, CredentialProvider, CredentialRecord } from '@moonweaveai/cantilune-credentials'
import type { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'

/** Credential operations a native account uses. */
export type NativeGrantRecords = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

/** Fields every pending local login attempt carries. */
export interface NativeAttempt {
  readonly view: { readonly state: string }
  readonly deadline: number
  readonly signal: AbortSignal
  readonly abort: AbortController
}

/** Where one account keeps its grant record and how that record is validated. */
export interface NativeGrantSource<Stored> {
  records: NativeGrantRecords
  key: CredentialKey
  parse: (record: CredentialRecord | undefined) => Stored | undefined
}

/**
 * Create an opaque grant generation or attempt identifier.
 * @returns 32 random bytes in base64url.
 */
export function nativeRevision(): string { return randomBytes(32).toString('base64url') }

/**
 * Validate a stored native grant record.
 * @param record - Stored credential record.
 * @param schema - Owning account's payload schema.
 * @param consistent - Further invariants the schema cannot express.
 * @returns The payload, or undefined without a record; any other record kind or invalid payload throws a storage error.
 */
export function parseStoredGrant<T>(
  record: CredentialRecord | undefined, schema: z.ZodType<T>, consistent: (value: T) => boolean = () => true,
): T | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' ? schema.safeParse(record.payload) : undefined
  if (!parsed?.success || !consistent(parsed.data)) throw new FeedAccountError('storage')
  return parsed.data
}

/** One native grant record with its pending attempt and the epoch that cancels in-flight reads. */
export abstract class NativeGrantAccount<Stored extends { revision: string; grant?: unknown }, Pending extends NativeAttempt> {
  protected pending: Pending | undefined
  protected disconnecting = false
  protected readEpoch = new AbortController()

  constructor(private readonly source: NativeGrantSource<Stored>, protected readonly lifetime: AbortSignal,
    private readonly requestTimeoutMs: number) {}

  /** Validate a record returned by the credential provider. */
  protected parseRecord(record: CredentialRecord | undefined): Stored | undefined { return this.source.parse(record) }

  /** Read and validate the grant record; every failure surfaces as a storage error. */
  protected async stored(): Promise<Stored | undefined> {
    try { return this.source.parse(await this.source.records.readRecord(this.source.key)) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }

  /** Replace the grant record under the provider's serialized modification; every failure surfaces as a storage error. */
  protected async modify(
    update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    try { return await this.source.records.modifyRecord(this.source.key, update) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }

  /**
   * Cancel the pending attempt and active reads, then write a replacement record that holds no grant.
   * The caller rejects a concurrent disconnect before calling.
   */
  protected async eraseGrant(payload: (current: CredentialRecord | undefined) => unknown): Promise<boolean> {
    this.disconnecting = true
    this.clear()
    this.cancelReads()
    try {
      const saved = await this.modify(current => new Promise((resolve) => {
        resolve({ kind: 'grant', payload: payload(current) })
      }))
      return !this.source.parse(saved)?.grant
    } finally { this.disconnecting = false }
  }

  /** Bound one provider request by the caller, plugin disposal, and the request deadline. */
  protected timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.requestTimeoutMs)])
  }

  /** Return the live attempt with this state, or throw an expiry error. */
  protected attempt(state: string): Pending {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || Date.now() >= pending.deadline) {
      throw new FeedAccountError('expired')
    }
    return pending
  }

  protected clear(): void { this.pending?.abort.abort(); this.pending = undefined }
  protected cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }
}
