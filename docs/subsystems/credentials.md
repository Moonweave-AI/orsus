# User Credentials

English | [中文](credentials.zh.md)

The credential seam of [orsus-credentials](../../packages/credentials/credentials) keeps secrets out of configuration: settings sections and `cordis.yml` entries carry *references* (environment-variable names), providers such as [orsus-credentials-local](../../packages/credentials/credentials-local) own the values, and consumers resolve a reference once per operation — the LLM adapters resolve once per model request, so a rotated credential reaches the very next request without any restart. One seam-wide rule binds every provider: an empty stored value is absent everywhere.

Source: [`packages/credentials/credentials/src/index.ts`](../../packages/credentials/credentials/src/index.ts)

## Identity

A reference names one credential as a POSIX-style environment-variable name. The brand prevents callers from mixing credential references with other strings passed between packages or processes; construction validates the shell-identifier syntax.

```ts type-equiv
/** Nominal reference to one credential: a POSIX-style environment-variable name. */
type CredentialRef = Branded<'CredentialRef'>
```

<a id="resolution"></a>
## Resolution

`resolve(ref)` returns the value with the provider-defined source layer that supplied it, or `undefined` while unconfigured. Consumers re-resolve at each operation and never cache across operations — that per-operation read is the hot-update mechanism.

```ts type-equiv
/** One resolved credential value and the source layer that supplied it. */
interface ResolvedCredential {
  /** The non-empty secret value. */
  value: string
  /** Provider-defined source layer id (the local provider uses `env`, `file`, `project-env`, and `user-env`). */
  source: string
}
```

## Description

`describe(ref)` answers configuration surfaces without ever exposing a value: whether the reference resolves, from which layer, and whether `set` would currently succeed. The local provider ranks its managed file above the launch environment, so saving a value always creates the effective writable layer; removing it reveals the launch environment or `.env` fallback again.

```ts type-equiv
/**
 * Source and writability facts for one reference, safe for configuration UIs —
 * never the value. The view has no slot a value could ride in, which is what
 * lets the whole read half cross the Remote wire.
 */
interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
}
```

## Dependents and cascade

Plugins that know what depends on a credential register a `CredentialUsageReporter` with `registerUsageReporter`. The seam aggregates their reports through `listUsage` and `usageOf`; `rotate` and `remove` commit first, then tell each reporter about its own dependents and return a receipt. `remove` refuses with `CredentialInUse` while dependents exist unless the caller passes `cascade: true`. The receipt and the `credentials/cascade` event carry references only.

```ts type-equiv
/**
 * One thing that depends on a credential, as a reporter names it. `kind` is
 * the reporter's own vocabulary (`llm-route`, `connector`, `agent`); the pair
 * `kind` and `id` is stable across calls so a surface can diff two reports.
 */
interface CredentialConsumer {
  /** What sort of dependent this is, chosen by the reporting plugin. */
  readonly kind: string
  /** Stable id of the dependent within its kind. */
  readonly id: string
  /** Display name for impact lists. */
  readonly label: string
}
```

```ts type-equiv
/** One credential and one dependent of it; a reference or a record key, never a value. */
interface CredentialUsage {
  /** The reference name or `<scope>/<id>` record key the consumer depends on. */
  readonly credential: string
  /** The dependent. */
  readonly consumer: CredentialConsumer
}
```

```ts type-equiv
/** A change to a credential that has dependents; see {@link CredentialUsageReporter.onCredentialChange}. */
interface CredentialChange {
  /** The reference name or record key that changed. */
  readonly credential: string
  /** `rotate` replaced the value; `delete` removed the credential. */
  readonly operation: 'rotate' | 'delete'
  /** The dependents this reporter listed for the credential at the moment of the change. */
  readonly consumers: readonly CredentialConsumer[]
}
```

```ts type-equiv
/**
 * Outcome of one rotate or delete that touched dependents. It names
 * credentials and dependents by reference only, which is what an activity log
 * may record: the value never appears on it.
 */
interface CredentialCascadeReceipt {
  /** The reference name or record key that changed. */
  readonly credential: string
  /** The operation that committed. */
  readonly operation: 'rotate' | 'delete'
  /** Every dependent the reporters listed, as `kind` and `id` pairs. */
  readonly consumers: ReadonlyArray<Pick<CredentialConsumer, 'kind' | 'id'>>
  /** Dependents whose reporter failed while handling the change; the change itself stays committed. */
  readonly failed: ReadonlyArray<Pick<CredentialConsumer, 'kind' | 'id'>>
}
```

```ts type-equiv
/**
 * A plugin that knows what depends on credentials. Registered through
 * {@link CredentialProvider.registerUsageReporter}; the seam never stores a
 * dependency itself, so a report is always read from the plugin that owns the
 * dependent.
 */
interface CredentialUsageReporter {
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
```

## Change commits

`credentials/reference-updated (ref)` fires after a committed change to a provider-managed source — a `set`, an `unset`, or an external edit observed in storage. Ambient process-environment changes are not observable and never emit. Consumers do not need the event (they re-resolve per operation); it exists for configuration surfaces refreshing a "configured" badge.

## Embedded Platform credentials

PlatformSession is a Host-only snapshot from getPlatformSession: origin names the configured Platform issuer and token contains its stored account credential. userId repeats the stable account ID from the most recent successful getProfile, and is null until one succeeds or when that profile carries no ID. The snapshot reuses that ID without issuing a profile request of its own, so an unknown ID leaves userId null instead of delaying the caller; a profile read whose stable ID first becomes available or changes notifies only Host subscribers using `watch(signal, true)`, which lets identity consumers re-read the snapshot. Consumers key persistent browser storage by origin and userId and fall back to temporary storage for null. Signed-out accounts and credentials changed during the credential read return no snapshot; a mismatched issuer fails. Native consumers own document invalidation when credentials change. This snapshot is excluded from account-controller RPC, AccountView, and AccountDetails.

AccountDetails.balance projects recharge wallets in value and promotional wallets in bonusWallets, with independent currency and decimal balance strings. Failed queries contain no wallet arrays.

Bonus notification queries return an AccountBonusBatch with the current Platform account id and eligible orders in server order. AccountBonusNotification retains the server message and expiry without projecting credentials. Acknowledgment carries the expected account id and order id; the Host refuses it after an account change. Both notification operations use the initiating UI language through x-client-locale, without a language query parameter.

## Isolated environment credential gateway

For isolated agent environments, [`@moonweaveai/orsus-experimental-environment-egress`](../../packages/experimental/environment-egress/README.md) keeps credential values on the Host: configured gateway services and git remotes hold only `CredentialRef` names, resolve them per request through `ctx.credentials.resolve()`, and register a `CredentialUsageReporter` so `listUsage()`, `rotate()`, and `remove()` observe every gateway dependency by reference without putting secret values in the audit log or in the environment's variables, files, or process arguments; `git` reaches remotes through the gateway, which adds the credential on the upstream hop, so no token enters the environment.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxauthorization--authorizationservice"></a>

### `ctx.authorization` — `AuthorizationService`

`ctx.authorization`: a registry of credential-obtaining flows, one attempt at a time per key.

```ts cordis-catalog
/**
 * Offer a way to obtain one credential. One flow per key: two plugins
 * claiming the same key would each write a record in their own format, and
 * whichever ran last would leave the other reading a payload it cannot parse.
 *
 * @param flow - the key it writes, its label, its methods, and its runner.
 * @returns Disposer that withdraws this flow.
 * @throws {AuthorizationError} code `DUPLICATE_FLOW` when the key is already claimed.
 */
registerFlow(flow: AuthorizationFlow): () => void

/**
 * Every registered flow, for a surface listing what can be authorized.
 * @returns one entry per flow, in registration order.
 */
list(): readonly AuthorizationEntry[]

/**
 * One registered flow.
 * @param key - the credential record to ask about.
 * @returns the entry, or undefined when no flow claims that key.
 */
describe(key: CredentialKey): AuthorizationEntry | undefined

/**
 * Withdraw the attempt running for a key, if any. Separate from the
 * request's own signal because a request/response transport answers a Cancel
 * button on a second call, with no handle on the first one's signal.
 * @param key - the credential record whose attempt should stop.
 */
cancel(key: CredentialKey): void

/**
 * Run one attempt to authorize a key, and report how it ended.
 *
 * One attempt per key at a time. A second caller is refused rather than
 * joined: the two would be prompting different humans through the same flow,
 * and the second would answer questions the first was asked.
 *
 * @param request - the key, the method, the surface, and the cancel signal.
 * @returns `authorized` once the flow's record is committed during this
 *   attempt and observed, or `cancelled` when the human declined or the
 *   caller withdrew.
 * @throws {AuthorizationError} code `NO_FLOW` when nothing claims the key,
 *   `UNKNOWN_METHOD` when the named method is not one the flow offers,
 *   `ALREADY_IN_FLIGHT` when an attempt is already running for the key, or
 *   `NOT_COMMITTED` when the flow resolved without committing a record
 *   during the attempt.
 */
async begin(request: AuthorizationRequest): Promise<AuthorizationOutcome>
```

Source: [`packages/credentials/authorization/src/index.ts`](../../packages/credentials/authorization/src/index.ts)

<a id="ctxcredentials--credentialprovider-abstract-seam"></a>

### `ctx.credentials` — `CredentialProvider` (abstract seam)

Abstract credential service over two key spaces that answer two questions.

A CredentialRef answers "what is behind this environment-variable name": the provider-managed store first, then ambient fallbacks such as the process environment and `.env` files. One seam-wide rule binds that half: an empty stored value is absent everywhere — `resolve` skips it, `describe` reports it unconfigured — so a blank never masquerades as a configured secret.

A CredentialKey answers "what credential does this plugin hold for this id". Nothing can layer here — an authorization grant has no environment to be read from — so presence of the record is the whole fact, and modifyRecord is the only write path because a correct write depends on the current value (a token refresh is read-decide-replace under one lock).

```ts cordis-catalog
/**
 * Host files that hold secrets this provider serves. Compositions that run
 * restricted agents deny those Sessions read and write access to them. A
 * provider that keeps secrets in files must name every one.
 * @returns absolute Host paths; empty when the provider reads no files.
 */
secretPaths(): readonly string[]

/**
 * Secret files this provider rewrites through sibling temporaries and locks
 * named `<file>.*`. Restricted Sessions are denied those siblings too.
 * @returns absolute Host paths; empty when the provider rewrites no files.
 */
replacedSecretPaths(): readonly string[]

/**
 * Read the active principal scope governing user credential isolation.
 * @returns `'account-<id>'` while signed in, `'signed-out'` when signed out after accounts exist, or `null` in legacy local-owner mode.
 */
principalScope(): string | null

/**
 * Switch the active principal scope for user-scoped credentials.
 * @param scope - `'account-<id>'`, `'signed-out'`, or `null` for legacy local-owner mode.
 */
setPrincipalScope(scope: string | null): void

/**
 * Register a caller check for {@link resolve}, {@link readRecord}, and {@link modifyRecord}.
 * With no registration, those methods keep their previous behavior. Every registration must allow the credential.
 * A check that throws fails the call. A refusal makes `resolve` and `readRecord` return `undefined` without reading
 * the store or its ambient fallbacks, and makes `modifyRecord` throw {@link CredentialAccessDenied} before `mutate`.
 * @param grant - the check for the current caller.
 * @returns a disposer that removes this registration.
 */
registerAccessGrant(grant: CredentialAccessGrant): () => void

/**
 * Register a source of credential dependencies. The registration is an effect
 * of the calling plugin and ends with it.
 * @param reporter - lists dependents and reacts to rotate and delete.
 * @returns a disposer that withdraws the reporter.
 */
registerUsageReporter(reporter: CredentialUsageReporter): () => void

/**
 * List which dependents use which credentials, as every registered reporter
 * reports them. A reporter that fails rejects the call: a partial list would
 * understate what a delete affects.
 * @returns every credential and dependent pair, in reporter registration order.
 */
async listUsage(): Promise<CredentialUsage[]>

/**
 * List the dependents of one credential.
 * @param credential - reference name or `<scope>/<id>` record key.
 * @returns its dependents; empty when nothing depends on it.
 */
async usageOf(credential: string): Promise<CredentialConsumer[]>

/**
 * Replace a reference's value and tell its dependents. A dependent that
 * resolves per operation needs nothing; one that cached the value or holds a
 * connection re-establishes it in {@link CredentialUsageReporter.onCredentialChange}.
 * @param ref - the reference to rotate.
 * @param value - the new non-empty value.
 * @returns the receipt naming the dependents by reference.
 */
async rotate(ref: CredentialRef, value: string): Promise<CredentialCascadeReceipt>

/**
 * Delete a credential, refusing while dependents exist unless the caller
 * accepts the cascade. With `cascade`, the credential is removed first and
 * each reporter is then told, so no dependent runs against a half-deleted state.
 * @param credential - a reference name or a `<scope>/<id>` record key.
 * @param options - `cascade` accepts deleting a credential that has dependents.
 * @returns the receipt naming the dependents by reference.
 * @throws CredentialInUse when dependents exist and `cascade` is false; nothing changed.
 */
async remove( credential: CredentialRef | CredentialKey, options: { cascade: boolean }, ): Promise<CredentialCascadeReceipt>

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
resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined>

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
readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>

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
modifyRecord( key: CredentialKey, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>, ): Promise<CredentialRecord | undefined>

/**
 * Remove one record; removing an absent record is a no-op.
 * @param key - the record to remove.
 */
abstract deleteRecord(key: CredentialKey): Promise<void>
```

Source: [`packages/credentials/credentials/src/index.ts`](../../packages/credentials/credentials/src/index.ts)

<a id="ctxcredentialscontroller--credentialscontroller"></a>

### `ctx.credentialsController` — `CredentialsController`

Host service backing the generated `ctx.remote.credentials` namespace. It carries every wire obligation the credential seam itself does not: the batch fan-out bound, the field-by-field view projection, the reference-grammar guard, and the refusal mapping. Secret values cross in one direction only — no method here returns one.

```ts cordis-catalog
/**
 * Describe several references for one configuration surface. Batched because
 * a settings page describes every reference its rows name at once, and one
 * round trip keeps those rows from settling separately.
 * @param refs - reference names, at most {@link MAX_DESCRIBE_REFS}; a name outside the grammar
 *   rejects the whole call as `gateway/bad-request`.
 * @returns one view per requested name, keyed by that name.
 * @throws RemoteError when the request is invalid or no credential provider is mounted.
 */
@Remote async describe(refs: string[]): Promise<Record<string, CredentialInfo>>

/**
 * Store one value from a configuration surface. The value crosses the wire in
 * this direction only: no read path returns it.
 * @param ref - reference name to store under.
 * @param value - the non-empty secret value.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async set(ref: string, value: string): Promise<void>

/**
 * Remove one reference from a configuration surface.
 * @param ref - reference name to remove.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async unset(ref: string): Promise<void>
```

Source: [`packages/api/settings-controller/src/credentials.ts`](../../packages/api/settings-controller/src/credentials.ts)

<a id="ctxorsusaccount--orsusaccount-abstract-seam"></a>

### `ctx.orsusAccount` — `OrsusAccount` (abstract seam)

Account operations; only Host consumers can obtain a request credential.

```ts cordis-catalog
/**
 * Read stored-account presence and the latest login attempt.
 * @returns a snapshot without credentials or PKCE secrets.
 */
abstract getState(): Promise<AccountView>

/**
 * Query Platform profile independently of wallet balances.
 * A ready result whose stable profile ID first becomes available or changes notifies identity-enabled watch
 * consumers, so they re-read getPlatformSession; repeated IDs stay silent.
 * @param client - identity of the requesting UI for this call.
 * @returns profile outcome, or null if signed out or the grant changed during the query.
 */
abstract getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>

/**
 * Query Platform recharge and bonus wallet balances independently of profile data.
 * @param client - identity of the requesting UI for this call.
 * @returns balance outcome, including not-provided for identity-only accounts, or null after sign-out or grant replacement.
 */
abstract getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>

/**
 * Query the granted bonuses Platform has not yet recorded as displayed.
 * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
 * @returns bonuses with their account, or null if signed out or the grant changed during the query.
 */
abstract getUnnotifiedBonuses(client: AccountClientMetadata): Promise<AccountBonusBatch | null>

/**
 * Record one displayed bonus as notified for the account it belongs to.
 * @param accountId - account the notification was read for; a different current account is never acknowledged.
 * @param orderId - granted bonus order the user saw.
 * @param client - identity of the requesting UI for this call.
 * @returns true once Platform records the acknowledgement; false if signed out or the account changed.
 */
abstract ackBonusNotified(accountId: AccountUserId, orderId: AccountBonusOrderId, client: AccountClientMetadata): Promise<boolean>

/**
 * Join an active attempt or start browser authorization.
 * @param client - identity of the requesting UI; a new attempt captures it, and joining retains the original attempt's identity.
 * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
 * @param loginSource - initiating UI, used to return from a failed exchange.
 * @returns the initial snapshot without waiting for browser approval.
 */
abstract startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>

/**
 * Create an email account, then continue with the same browser grant used by {@link startSignIn}.
 * Product features keep using that grant.
 * @param client - identity of the requesting UI.
 * @param callbackOrigin - browser-accessible loopback HTTP origin.
 * @param loginSource - initiating UI.
 * @param email - address for the new account.
 * @param password - secret chosen for the new account.
 * @returns the login snapshot or the retry delay for a temporarily limited password check. The default service rejects the call.
 */
register(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView>

/**
 * Check an email and password, then continue with the same browser grant used by {@link startSignIn}.
 * @param client - identity of the requesting UI.
 * @param callbackOrigin - browser-accessible loopback HTTP origin.
 * @param loginSource - initiating UI.
 * @param email - address of an existing account.
 * @param password - secret for that account.
 * @returns the login snapshot. The default service has no directory and rejects the call.
 */
signInWithPassword(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView>

/** Send a private recovery code through the account provider.
 * @param _email - account address.
 * @returns the delay before requesting another code.
 */
requestPasswordReset(_email: string): Promise<{ readonly sent: true; readonly cooldownSeconds: number }>

/** Consume a recovery code and replace the account password.
 * @param _token - privately delivered code.
 * @param _password - new credential.
 * @returns a committed reset receipt.
 */
resetPassword(_token: string, _password: string): Promise<{ readonly reset: true }>

/**
 * Prove an account with Google, GitHub, or Apple, then continue with the same browser grant.
 * @param client - identity of the requesting UI.
 * @param callbackOrigin - browser-accessible loopback HTTP origin.
 * @param loginSource - initiating UI.
 * @param provider - external account provider.
 * @param intent - create an account, or enter an existing one.
 * @returns the login snapshot. The default service has no provider clients and rejects the call.
 */
startOAuth(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', provider: 'google' | 'github' | 'apple', intent: 'login' | 'register'): Promise<AccountView>

/**
 * Cancel only the named attempt; committing attempts settle before returning.
 * @param id - attempt identity from this Host.
 * @returns state after cancellation or an already-started commit.
 */
abstract cancelSignIn(id: SignInAttemptId): Promise<AccountView>

/**
 * Remove the local grant while retaining API keys; the provider revokes it in the background.
 * @param client - identity of the requesting UI, captured for the background revocation retries.
 * @returns the signed-out state after local removal; remote failures never restore the grant.
 */
abstract signOut(client: AccountClientMetadata): Promise<AccountView>

/**
 * Subscribe to snapshots including a complete initial state.
 * @param signal - subscription lifetime; ending it never cancels login.
 * @param includeIdentityChanges - also notify when cached Platform identity changes; defaults to false.
 * @returns complete snapshots as account state changes.
 */
abstract watch(signal: AbortSignal, includeIdentityChanges?: boolean): AsyncIterable<AccountView>

/**
 * Resolve a credential only for the inference origin allowed by the provider.
 * @param url - actual request destination or API base URL.
 * @returns stored token, or undefined for other origins or a signed-out account.
 */
abstract resolveToken(url: string): Promise<string | undefined>

/**
 * Remove an inference-rejected token only while it still matches the stored login.
 * @param token - token captured by the rejected inference request.
 * @returns after matching credentials are removed and the expiry notification is emitted.
 */
abstract rejectToken(token: string): Promise<void>

/**
 * Read credentials for the configured Platform origin, bound to their issuing environment, and
 * pair them with the account ID from the last successful profile read; no profile request is made.
 * @returns a Host-only snapshot, or null while signed out or when the credential changed during the read.
 */
abstract getPlatformSession(): Promise<PlatformSession | null>

/**
 * Read existing login identity without creating a device or returning credentials.
 * @returns optional device/account identifiers and the provider's OS version string.
 */
abstract getDeviceIdentity(): Promise<{ deviceId?: string; userId?: AccountUserId; osVersion: string }>

/**
 * Persist or clear a runtime OAuth client registration for Google or GitHub.
 * @param input - provider and OAuth client credentials.
 * @returns updated client-safe account state reflecting provider readiness.
 */
configureOAuthProvider(input: ConfigureOAuthClientInput): Promise<AccountView>

/**
 * Verify a Google or GitHub access token live against the provider API and sign in the verified identity.
 * @param provider - external provider that issued the token.
 * @param token - live access token or personal access token to verify.
 * @returns updated account state after admitting the verified identity.
 */
signInWithVerifiedToken(provider: 'google' | 'github', token: string): Promise<AccountView>

/**
 * Start GitHub OAuth Device Authorization Flow and poll until approval, denial, or expiry.
 * @param provider - external provider supporting device authorization.
 * @param clientId - optional GitHub OAuth app client id override.
 * @returns account state carrying the active device code prompt.
 */
startDeviceFlow(provider: 'github', clientId?: string): Promise<AccountView>

/**
 * Read the currently active verified account identity for Host-side isolation.
 * @returns active verified identity, or null when signed out.
 */
getActiveIdentity(): Promise<ActiveAccountIdentity | null>

/**
 * Check whether at least one account has been registered on this Host.
 * @returns true when the local account directory holds any registered account.
 */
hasRegisteredAccounts(): Promise<boolean>

/**
 * Read the active principal scope for credential and settings isolation.
 * @returns `'account-<userId>'` while signed in, `'signed-out'` when accounts exist
 *   with none active, or `null` in legacy local-owner mode.
 */
principalScope?(): string | null

/**
 * Sessions the signed-in person may see. The default keeps every session.
 * @param ids - session ids being listed.
 * @returns the visible subset.
 */
sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>

/**
 * Remember which account created a session. The default records nothing.
 * @param _id - new session id.
 */
noteSession(_id: string): Promise<void>

/**
 * Workspaces the signed-in person may see. The default keeps every workspace.
 * @param ids - workspace ids being listed.
 * @returns the visible subset.
 */
workspaceVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>

/**
 * Remember which account created or attached a workspace. The default records nothing.
 * @param _id - workspace id.
 */
noteWorkspace(_id: string): Promise<void>

/**
 * Change the Orsus display name or picture without changing the bound provider account.
 * @param _name - replacement name, or null to show the provider name again.
 * @param _avatar - data URL, null to show the provider picture, or undefined to leave the picture.
 * @returns the profile after the change, or null when nobody is signed in.
 */
updateLocalProfile(_name: string | null | undefined, _avatar: string | null | undefined): Promise<AccountDetails['profile'] | null>

/**
 * Persist the Coordination Hub mode (`official` or `self-hosted`) and optional self-hosted URL.
 * @param input - coordination server mode and optional custom origin.
 * @returns updated client-safe account state reflecting the active coordination server.
 */
setCoordinationServer(input: SetCoordinationServerInput): Promise<AccountView>

/**
 * Probe a Coordination Hub server URL for health and advertised capabilities.
 * @param origin - optional server URL to probe; defaults to the currently active coordination server.
 * @returns reachability status, normalized origin, version, and advertised features.
 */
probeCoordinationServer(origin?: string): Promise<AccountCoordinationProbeResult>

/**
 * Read the active Coordination Hub origin and signed bearer token for Host-side Space sync.
 * @returns hub origin and signed bearer token, or null when no hub session is stored.
 */
getCoordinationSession?(): Promise<{ readonly origin: string; readonly hubToken: string } | null>
```

Source: [`packages/credentials/orsus-account/src/index.ts`](../../packages/credentials/orsus-account/src/index.ts)

<a id="authorization-events"></a>

### `authorization/*` events

<a id="authorizationsettled--emit"></a>

#### `authorization/settled` — emit

One authorization attempt has finished and released its key. Fires for every terminal outcome, failures included, so a surface watching a key it did not start (a second browser tab) learns the attempt is over.

```ts cordis-catalog
/**
 * One authorization attempt has finished and released its key. Fires for
 * every terminal outcome, failures included, so a surface watching a key it
 * did not start (a second browser tab) learns the attempt is over.
 * @mode emit
 * @param key - the credential record the finished attempt was authorizing.
 * @param settlement - how it ended, including the `failed` case its caller sees as a thrown error.
 */
'authorization/settled'(key: CredentialKey, settlement: AuthorizationSettlement): void
```

Source: [`packages/credentials/authorization/src/index.ts`](../../packages/credentials/authorization/src/index.ts)

<a id="credentials-events"></a>

### `credentials/*` events

<a id="credentialscascade--emit"></a>

#### `credentials/cascade` — emit

A rotate or delete that had dependents committed and its reporters were told. The receipt carries references only, so an activity log can record it verbatim. Listener failures are contained like the update events.

```ts cordis-catalog
/**
 * A rotate or delete that had dependents committed and its reporters were
 * told. The receipt carries references only, so an activity log can record
 * it verbatim. Listener failures are contained like the update events.
 * @param receipt - the credential, the operation, and the dependents by reference.
 * @mode emit
 */
'credentials/cascade'(receipt: CredentialCascadeReceipt): void
```

Source: [`packages/credentials/credentials/src/types.ts`](../../packages/credentials/credentials/src/types.ts)

<a id="credentialsrecord-updated--emit"></a>

#### `credentials/record-updated` — emit

Committed change to a stored credential record: a `modifyRecord` that wrote, a `deleteRecord` that removed, or an external edit observed in storage. Separate from `credentials/reference-updated` because the two key grammars are disjoint — a listener that received both on one event could not tell which space a subject belongs to. Listener failures are contained on the same terms as `credentials/reference-updated`.

```ts cordis-catalog
/**
 * Committed change to a stored credential record: a `modifyRecord` that
 * wrote, a `deleteRecord` that removed, or an external edit observed in
 * storage. Separate from `credentials/reference-updated` because the two key
 * grammars are disjoint — a listener that received both on one event could
 * not tell which space a subject belongs to. Listener failures are
 * contained on the same terms as `credentials/reference-updated`.
 * @param key - the record whose stored value changed.
 * @mode emit
 */
'credentials/record-updated'(key: CredentialKey): void
```

Source: [`packages/credentials/credentials/src/types.ts`](../../packages/credentials/credentials/src/types.ts)

<a id="credentialsreference-updated--emit"></a>

#### `credentials/reference-updated` — emit

Committed change to a provider-managed credential source: a `set`, an `unset`, or an external edit observed in storage. Ambient process-environment changes are not observable and never emit. Listener failures are contained and logged — a sync throw and an async rejection alike — without changing the committed operation's outcome.

```ts cordis-catalog
/**
 * Committed change to a provider-managed credential source: a `set`, an
 * `unset`, or an external edit observed in storage. Ambient
 * process-environment changes are not observable and never emit. Listener
 * failures are contained and logged — a sync throw and an async rejection
 * alike — without changing the committed operation's outcome.
 * @param ref - the reference whose stored value changed.
 * @mode emit
 */
'credentials/reference-updated'(ref: CredentialRef): void
```

Source: [`packages/credentials/credentials/src/types.ts`](../../packages/credentials/credentials/src/types.ts)

<a id="orsus-account-events"></a>

### `orsus-account/*` events

<a id="orsus-accountidentity-changed--emit"></a>

#### `orsus-account/identity-changed` — emit

Active verified account identity changed after sign-in, switch, profile edit, or sign-out.

```ts cordis-catalog
/** Active verified account identity changed after sign-in, switch, profile edit, or sign-out.
 * @mode emit
 * @param identity - active verified account identity, or null when signed out.
 */
'orsus-account/identity-changed'(identity: ActiveAccountIdentity | null): void
```

Source: [`packages/credentials/orsus-account/src/types.ts`](../../packages/credentials/orsus-account/src/types.ts)

<a id="orsus-accountmodel-sign-in-required--emit"></a>

#### `orsus-account/model-sign-in-required` — emit

An account model request requires the user to sign in.

```ts cordis-catalog
/** An account model request requires the user to sign in.
 * @mode emit
 */
'orsus-account/model-sign-in-required'(): void
```

Source: [`packages/credentials/orsus-account/src/types.ts`](../../packages/credentials/orsus-account/src/types.ts)

<a id="orsus-accountsession-expired--emit"></a>

#### `orsus-account/session-expired` — emit

Server rejection removed the current account credential; this notification is not replayed.

```ts cordis-catalog
/** Server rejection removed the current account credential; this notification is not replayed.
 * @mode emit
 */
'orsus-account/session-expired'(): void
```

Source: [`packages/credentials/orsus-account/src/types.ts`](../../packages/credentials/orsus-account/src/types.ts)

<a id="orsus-accountsigned-out--emit"></a>

#### `orsus-account/signed-out` — emit

Local grant removal has completed.

```ts cordis-catalog
/** Local grant removal has completed.
 * @mode emit
 */
'orsus-account/signed-out'(): void
```

Source: [`packages/credentials/orsus-account/src/index.ts`](../../packages/credentials/orsus-account/src/index.ts)
<!-- END GENERATED cordis-surface -->

The account Service Definition exposes getState, getProfile, getBalance, getUnnotifiedBonuses, ackBonusNotified, startSignIn, cancelSignIn, signOut, watch, and Host-only resolveToken and getPlatformSession. The platform provider implements it with an AuthorizationFlow and a private GrantRecord. AccountView distinguishes stored presence from server validation; attempt IDs bind cancellation to one local flow. See [the account package](../../packages/credentials/orsus-account/README.md).

`AccountClientMetadata` carries `version` from the caller’s `ORSUS_CLIENT_VERSION`, its active UI `locale`, and `timezoneOffsetSeconds` sampled when the operation begins. The offset is local time minus UTC in seconds: UTC+8 is `28800`. It contains no credentials. Login attempts retain their initiating metadata through exchange and cancellation; sign-out retains its metadata for revocation retries.
