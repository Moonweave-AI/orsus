/**
 * Service Definition for the credential-reference capability seam (`ctx.credentials`). Settings and composition files carry
 * *references* to secrets — environment-variable names — while providers own
 * the actual values and their storage. Consumers resolve a reference once per
 * operation, so a changed credential reaches the next operation without any
 * plugin restart, and configuration surfaces describe a reference without
 * ever seeing its value.
 * @module @moonweaveai/cantilune-credentials
 */

import { Context, Service } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import type {
  CredentialCascadeReceipt,
  CredentialChange,
  CredentialConsumer,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRef,
  CredentialUsage,
} from './types.ts'

export type {
  ApiKeyRecord,
  CredentialCascadeReceipt,
  CredentialChange,
  CredentialConsumer,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRef,
  CredentialUsage,
  GrantRecord,
} from './types.ts'

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Both halves of a {@link CredentialKey}; the `/` between them is what keeps it out of {@link REF_PATTERN}. */
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Brand a raw string as a {@link CredentialRef}.
 * @param value - candidate reference; a POSIX shell identifier such as `CANTILUNE_API_KEY`.
 * @returns the branded reference.
 */
export function credentialRef(value: string): CredentialRef {
  if (!isCredentialRefName(value)) {
    throw new TypeError(`credential ref "${value}" must match ${String(REF_PATTERN)}`)
  }
  return brandString<CredentialRef>(value)
}

/**
 * Whether a raw string could name a reference at all. Consumers that receive
 * environment-variable names from somewhere else — a provider library's own
 * ambient discovery, a hook payload — ask this before resolving, because a name
 * outside the grammar has no reference to miss and should read as "not set"
 * rather than as a thrown error.
 * @param value - candidate reference.
 * @returns true when {@link credentialRef} would accept it.
 */
export function isCredentialRefName(value: string): boolean {
  return REF_PATTERN.test(value)
}

/**
 * Whether a raw string could be a {@link credentialKey} segment at all.
 * Consumers whose addressing units come from somewhere else — a settings dict
 * key, a library's own provider id — ask this before building a key, because a
 * unit outside the grammar can never have stored a record and should read as
 * "nothing stored" rather than as a thrown error.
 * @param value - candidate segment.
 * @returns true when {@link credentialKey} would accept it as either segment.
 */
export function isCredentialKeySegment(value: string): boolean {
  return KEY_SEGMENT_PATTERN.test(value)
}

/**
 * Brand a scope and an id as a {@link CredentialKey}.
 * @param scope - the owning plugin's registered name, such as `llm-pi-ai`.
 * @param id - that plugin's own addressing unit, such as a provider route key.
 * @returns the branded key.
 * @throws TypeError when either segment is not a lowercase hyphenated identifier.
 */
export function credentialKey(scope: string, id: string): CredentialKey {
  for (const segment of [scope, id]) {
    if (!KEY_SEGMENT_PATTERN.test(segment)) {
      throw new TypeError(`credential key segment "${segment}" must match ${String(KEY_SEGMENT_PATTERN)}`)
    }
  }
  return brandString<CredentialKey>(`${scope}/${id}`)
}

/**
 * Brand a stored `<scope>/<id>` string as a {@link CredentialKey}. This is the
 * read half of {@link credentialKey}, for a provider admitting keys off disk.
 * @param value - candidate key in its joined form.
 * @returns the branded key.
 * @throws TypeError when the value is not exactly two valid segments.
 */
export function parseCredentialKey(value: string): CredentialKey {
  const segments = value.split('/')
  const [scope, id] = segments
  if (segments.length !== 2 || scope === undefined || id === undefined) {
    throw new TypeError(`credential key "${value}" must be "<scope>/<id>"`)
  }
  return credentialKey(scope, id)
}

/**
 * The owning plugin's name for one key. A record whose scope names no
 * currently registered owner is an orphan, which a configuration surface must
 * report as such rather than as a working credential.
 * @param key - the key to read.
 * @returns the scope segment.
 */
export function credentialKeyScope(key: CredentialKey): string {
  // The brand's only constructors both validate two segments, so the split
  // cannot come back short here.
  return key.slice(0, key.indexOf('/'))
}

/**
 * The owning plugin's own addressing unit for one key — the half that plugin
 * chose, such as a provider route.
 * @param key - the key to read.
 * @returns the id segment.
 */
export function credentialKeyId(key: CredentialKey): string {
  return key.slice(key.indexOf('/') + 1)
}

/** One resolved credential value and the source layer that supplied it. */
export interface ResolvedCredential {
  /** The non-empty secret value. */
  value: string
  /** Provider-defined source layer id (the local provider uses `env`, `file`, `project-env`, and `user-env`). */
  source: string
}

/** Presence and writability facts for one record, safe for configuration UIs — never the value. */
export interface CredentialRecordInfo {
  /**
   * Whether a record is stored. Unlike a reference, presence alone answers
   * this: an {@link ApiKeyRecord} carrying neither a key nor environment
   * values states that its owner confirmed ambient authentication, which is
   * configured, not blank.
   */
  configured: boolean
  /** Discriminant of the stored record; absent while none is stored. */
  kind?: CredentialRecord['kind']
  /** Whether {@link CredentialProvider.modifyRecord} would currently succeed. */
  writable: boolean
}

/** One stored record's address and tag, for enumeration — never its value. */
export interface CredentialRecordEntry {
  /** The record's address. */
  key: CredentialKey
  /** Discriminant of the stored record. */
  kind: CredentialRecord['kind']
}

declare module '@moonweaveai/cordis' {
  interface Context {
    credentials: CredentialProvider
  }
}

/**
 * Caller check for credential reads and replacement.
 * Several registrations must all allow the credential.
 */
export interface CredentialAccessGrant {
  /**
   * Whether the current caller may read or replace this credential.
   * @param credential - reference text or record key.
   * @returns true when this registration allows the caller.
   */
  allows(credential: string): boolean
}

/** A caller was refused before a credential record was replaced. The record is unchanged. */
export class CredentialAccessDenied extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  readonly code = 'credential-access-denied'

  /**
   * @param credential - reference text or record key that was refused.
   */
  constructor(readonly credential: string) {
    super(`Credential '${credential}' is not granted to the current caller.`)
    this.name = 'CredentialAccessDenied'
  }
}

/**
 * A plugin that knows what depends on credentials. Registered through
 * {@link CredentialProvider.registerUsageReporter}; the seam never stores a
 * dependency itself, so a report is always read from the plugin that owns the
 * dependent.
 */
export interface CredentialUsageReporter {
  /**
   * List every dependency this reporter knows, across all credentials.
   * @returns one entry per credential and dependent pair; references only, never values.
   */
  report(): readonly CredentialUsage[] | Promise<readonly CredentialUsage[]>

  /**
   * React to a committed rotate or delete of a credential this reporter listed
   * dependents for: re-resolve, fall back to another route, or mark the
   * dependent as needing attention. A failure is contained and recorded on
   * the receipt; it does not undo the change.
   * @param change - the credential, the operation, and this reporter's dependents of it.
   */
  onCredentialChange?(change: CredentialChange): void | Promise<void>
}

/** A delete was refused because dependents exist and the caller did not ask to cascade. Nothing changed. */
export class CredentialInUse extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  readonly code = 'credential-in-use'

  /**
   * @param credential - reference name or record key that is in use.
   * @param consumers - the dependents that block the delete.
   */
  constructor(readonly credential: string, readonly consumers: readonly CredentialConsumer[]) {
    super(`Credential '${credential}' is used by ${String(consumers.length)} dependent(s); delete it with cascade to proceed.`)
    this.name = 'CredentialInUse'
  }
}

/**
 * Abstract credential service over two key spaces that answer two questions.
 *
 * A {@link CredentialRef} answers "what is behind this environment-variable
 * name": the provider-managed store first, then ambient fallbacks such as the
 * process environment and `.env` files. One seam-wide rule binds that half: an
 * empty stored value is absent everywhere — `resolve` skips it, `describe`
 * reports it unconfigured — so a blank never masquerades as a configured
 * secret.
 *
 * A {@link CredentialKey} answers "what credential does this plugin hold for
 * this id". Nothing can layer here — an authorization grant has no
 * environment to be read from — so presence of the record is the whole fact,
 * and {@link modifyRecord} is the only write path because a correct write
 * depends on the current value (a token refresh is read-decide-replace under
 * one lock).
 */
export abstract class CredentialProvider extends Service {
  /**
   * Host files that hold secrets this provider serves. Compositions that run
   * restricted agents deny those Sessions read and write access to them. A
   * provider that keeps secrets in files must name every one.
   * @returns absolute Host paths; empty when the provider reads no files.
   */
  secretPaths(): readonly string[] {
    return []
  }

  /**
   * Secret files this provider rewrites through sibling temporaries and locks
   * named `<file>.*`. Restricted Sessions are denied those siblings too.
   * @returns absolute Host paths; empty when the provider rewrites no files.
   */
  replacedSecretPaths(): readonly string[] {
    return []
  }

  /** Active principal scope (`account-<id>`, `'signed-out'`, or `null` in legacy local-owner mode). */
  protected activePrincipalScope: string | null = null

  private readonly accessGrants: CredentialAccessGrant[] = []
  private readonly usageReporters = new Set<CredentialUsageReporter>()

  constructor(ctx: Context) {
    super(ctx, 'credentials')
  }

  /**
   * Read the active principal scope governing user credential isolation.
   * @returns `'account-<id>'` while signed in, `'signed-out'` when signed out after accounts exist, or `null` in legacy local-owner mode.
   */
  principalScope(): string | null {
    return this.activePrincipalScope
  }

  /**
   * Switch the active principal scope for user-scoped credentials.
   * @param scope - `'account-<id>'`, `'signed-out'`, or `null` for legacy local-owner mode.
   */
  setPrincipalScope(scope: string | null): void {
    this.activePrincipalScope = scope
  }

  /**
   * Register a caller check for {@link resolve}, {@link readRecord}, and {@link modifyRecord}.
   * With no registration, those methods keep their previous behavior. Every registration must allow the credential.
   * A check that throws fails the call. A refusal makes `resolve` and `readRecord` return `undefined` without reading
   * the store or its ambient fallbacks, and makes `modifyRecord` throw {@link CredentialAccessDenied} before `mutate`.
   * @param grant - the check for the current caller.
   * @returns a disposer that removes this registration.
   */
  registerAccessGrant(grant: CredentialAccessGrant): () => void {
    this.accessGrants.push(grant)
    return () => {
      const index = this.accessGrants.indexOf(grant)
      if (index !== -1) this.accessGrants.splice(index, 1)
    }
  }

  /**
   * Register a source of credential dependencies. The registration is an effect
   * of the calling plugin and ends with it.
   * @param reporter - lists dependents and reacts to rotate and delete.
   * @returns a disposer that withdraws the reporter.
   */
  registerUsageReporter(reporter: CredentialUsageReporter): () => void {
    const dispose = this.ctx.effect(function* (this: CredentialProvider) {
      this.usageReporters.add(reporter)
      yield () => { this.usageReporters.delete(reporter) }
    }.bind(this), 'credentials.registerUsageReporter()')
    return () => void dispose()
  }

  /**
   * List which dependents use which credentials, as every registered reporter
   * reports them. A reporter that fails rejects the call: a partial list would
   * understate what a delete affects.
   * @returns every credential and dependent pair, in reporter registration order.
   */
  async listUsage(): Promise<CredentialUsage[]> {
    return (await Promise.all([...this.usageReporters].map(reporter => Promise.resolve(reporter.report())))).flat()
  }

  /**
   * List the dependents of one credential.
   * @param credential - reference name or `<scope>/<id>` record key.
   * @returns its dependents; empty when nothing depends on it.
   */
  async usageOf(credential: string): Promise<CredentialConsumer[]> {
    return (await this.dependentsByReporter(credential)).flatMap(entry => entry.consumers)
  }

  /**
   * Replace a reference's value and tell its dependents. A dependent that
   * resolves per operation needs nothing; one that cached the value or holds a
   * connection re-establishes it in {@link CredentialUsageReporter.onCredentialChange}.
   * @param ref - the reference to rotate.
   * @param value - the new non-empty value.
   * @returns the receipt naming the dependents by reference.
   */
  async rotate(ref: CredentialRef, value: string): Promise<CredentialCascadeReceipt> {
    const dependents = await this.dependentsByReporter(ref)
    await this.set(ref, value)
    return this.cascade('rotate', ref, dependents)
  }

  /**
   * Delete a credential, refusing while dependents exist unless the caller
   * accepts the cascade. With `cascade`, the credential is removed first and
   * each reporter is then told, so no dependent runs against a half-deleted state.
   * @param credential - a reference name or a `<scope>/<id>` record key.
   * @param options - `cascade` accepts deleting a credential that has dependents.
   * @returns the receipt naming the dependents by reference.
   * @throws CredentialInUse when dependents exist and `cascade` is false; nothing changed.
   */
  async remove(
    credential: CredentialRef | CredentialKey,
    options: { cascade: boolean },
  ): Promise<CredentialCascadeReceipt> {
    const dependents = await this.dependentsByReporter(credential)
    const consumers = dependents.flatMap(entry => entry.consumers)
    if (consumers.length > 0 && !options.cascade) throw new CredentialInUse(credential, consumers)
    if (credential.includes('/')) await this.deleteRecord(credential as CredentialKey)
    else await this.unset(credential as CredentialRef)
    return this.cascade('delete', credential, dependents)
  }

  /** Each reporter's dependents of one credential, kept per reporter so each is told only about its own. */
  private async dependentsByReporter(
    credential: string,
  ): Promise<Array<{ reporter: CredentialUsageReporter; consumers: CredentialConsumer[] }>> {
    return Promise.all([...this.usageReporters].map(async reporter => ({
      reporter,
      consumers: (await reporter.report()).filter(usage => usage.credential === credential).map(usage => usage.consumer),
    })))
  }

  /** Tell every reporter with dependents, contain their failures, and emit the reference-only receipt. */
  private async cascade(
    operation: 'rotate' | 'delete',
    credential: string,
    dependents: ReadonlyArray<{ reporter: CredentialUsageReporter; consumers: CredentialConsumer[] }>,
  ): Promise<CredentialCascadeReceipt> {
    const failed: CredentialConsumer[] = []
    const notified = dependents.filter(entry => entry.consumers.length > 0)
    for (const { reporter, consumers } of notified) {
      try {
        await reporter.onCredentialChange?.({ credential, operation, consumers })
      } catch (error) {
        failed.push(...consumers)
        this.ctx.logger.warn('credentials: a usage reporter failed while handling %s of "%s"', operation, credential)
        this.ctx.logger.warn(error)
      }
    }
    const ref = ({ kind, id }: CredentialConsumer): Pick<CredentialConsumer, 'kind' | 'id'> => ({ kind, id })
    const receipt: CredentialCascadeReceipt = {
      credential,
      operation,
      consumers: notified.flatMap(entry => entry.consumers).map(ref),
      failed: failed.map(ref),
    }
    if (receipt.consumers.length > 0) this.fanOut('credentials/cascade', receipt, credential)
    return receipt
  }

  /**
   * Resolve one reference to its current value. Resolution is per call:
   * consumers re-resolve at each operation and must not cache across
   * operations — that per-operation read is what makes a changed credential
   * reach the next operation without a restart. A registered access grant
   * that refuses the caller returns `undefined` without reading the store
   * or its ambient fallbacks.
   * @param ref - the reference to resolve.
   * @returns the value and its source, or `undefined` while unconfigured or refused.
   */
  resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    if (!this.accessPermitted(String(ref))) return Promise.resolve(undefined)
    return this.resolveCredential(ref)
  }

  /**
   * Read the stored value for one reference, including ambient fallbacks.
   * {@link resolve} calls this only after every access grant allows the reference.
   * @param ref - the reference to resolve.
   * @returns the value and its source, or `undefined` while unconfigured.
   */
  protected abstract resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined>

  /**
   * Describe one reference for configuration surfaces without exposing the
   * value.
   * @param ref - the reference to describe.
   * @returns configured state, supplying source, and writability.
   */
  abstract describe(ref: CredentialRef): Promise<CredentialInfo>

  /**
   * Durably store one value in the provider-managed writable source. The stored
   * value takes precedence over ambient fallbacks, and empty values are
   * rejected (use {@link unset}).
   * @param ref - the reference to store.
   * @param value - the non-empty secret value.
   */
  abstract set(ref: CredentialRef, value: string): Promise<void>

  /**
   * Remove one reference from the provider-managed writable source; removing
   * an absent reference is a no-op. Ambient fallback layers may become
   * effective again after removal.
   * @param ref - the reference to remove.
   */
  abstract unset(ref: CredentialRef): Promise<void>

  /**
   * Read one stored record. The value is returned as its owner wrote it; a
   * {@link GrantRecord} payload is not interpreted on the way out. A registered
   * access grant that refuses the caller returns `undefined` without reading the store.
   * @param key - the record to read.
   * @returns the record, or `undefined` while none is stored or the caller is refused.
   */
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    if (!this.accessPermitted(String(key))) return Promise.resolve(undefined)
    return this.readCredentialRecord(key)
  }

  /**
   * Read one stored record after every access grant has allowed it.
   * @param key - the record to read.
   * @returns the record, or `undefined` while none is stored.
   */
  protected abstract readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined>

  /**
   * Describe one record for configuration surfaces without exposing its value.
   * @param key - the record to describe.
   * @returns presence, discriminant, and writability.
   */
  abstract describeRecord(key: CredentialKey): Promise<CredentialRecordInfo>

  /**
   * Enumerate every stored record's address and tag. Unlike the reference
   * half, which has no enumeration because configuration surfaces learn which
   * references exist from settings schemas, records have no such discovery
   * path: a surface that cannot list them cannot show what a user is
   * authorized for, nor find an orphan left by an uninstalled plugin.
   * @returns every stored record, values excluded.
   */
  abstract listRecords(): Promise<readonly CredentialRecordEntry[]>

  /**
   * Serialized read-modify-write over one record — the only write path.
   * `mutate` sees the record as it stands at the moment the write is
   * exclusive, and returning `undefined` leaves the entry untouched. Exclusion
   * holds across processes where the backing store supports it, which is what
   * makes a token refresh safe: two processes rotating one refresh token
   * concurrently would otherwise lose whichever wrote first. A registered access
   * grant that refuses the caller throws {@link CredentialAccessDenied} before `mutate` runs.
   * @param key - the record to modify.
   * @param mutate - receives the current record and returns its replacement, or `undefined` to leave it.
   * @returns the record after the write, or the current one when `mutate` declined.
   */
  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    if (!this.accessPermitted(String(key))) return Promise.reject(new CredentialAccessDenied(String(key)))
    return this.modifyCredentialRecord(key, mutate)
  }

  /**
   * Replace one record after every access grant has allowed it.
   * @param key - the record to modify.
   * @param mutate - receives the current record and returns its replacement, or `undefined` to leave it.
   * @returns the record after the write, or the current one when `mutate` declined.
   */
  protected abstract modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined>

  /** Every registered grant allows this credential. No registration allows it. */
  private accessPermitted(credential: string): boolean {
    for (const grant of this.accessGrants) {
      if (!grant.allows(credential)) return false
    }
    return true
  }

  /**
   * Remove one record; removing an absent record is a no-op.
   * @param key - the record to remove.
   */
  abstract deleteRecord(key: CredentialKey): Promise<void>

  /**
   * Fan `credentials/reference-updated` out with contained listener failures: every
   * listener runs, and a sync throw or async rejection is logged without
   * changing the committed operation's outcome. Providers call this only after the write or
   * reload actually committed, so a broken observer can never make a durable
   * change look failed.
   * @param ref - the reference whose stored value changed.
   */
  protected notifyUpdated(ref: CredentialRef): void {
    this.fanOut('credentials/reference-updated', ref, ref)
  }

  /**
   * Fan `credentials/record-updated` out on exactly the terms
   * {@link notifyUpdated} documents, for the record half of the seam.
   * @param key - the record whose stored value changed.
   */
  protected notifyRecordUpdated(key: CredentialKey): void {
    this.fanOut('credentials/record-updated', key, key)
  }

  /* jscpd:ignore-start -- deliberate symmetry with the settings seam's commit
     fan-out: the contained-dispatch shape is the reviewed listener-lifecycle
     contract, and extracting it would couple the two seams' event semantics. */
  /** The contained dispatch both notifications run through; see {@link notifyUpdated}. */
  private fanOut(
    event: 'credentials/reference-updated' | 'credentials/record-updated' | 'credentials/cascade',
    subject: string | CredentialCascadeReceipt,
    label: string,
  ): void {
    const args = [event, subject]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(subject)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.warnListenerFailure(event, label, error)
          })
        }
      } catch (error) {
        this.warnListenerFailure(event, label, error)
      }
    }
  }
  /* jscpd:ignore-end */

  /** Contained-listener diagnostic shared by the sync and async failure paths. */
  private warnListenerFailure(event: string, subject: string, error: unknown): void {
    this.ctx.logger.warn('credentials: a %s listener for "%s" failed', event, subject)
    this.ctx.logger.warn(error)
  }
}

export default CredentialProvider
