# 用户凭据

[English](credentials.md) | 中文

[orsus-credentials](../../packages/credentials/credentials) 的凭据 seam 把机密挡在配置之外：settings 分节与 `cordis.yml` 条目携带的是*引用*（环境变量名），值归 [orsus-credentials-local](../../packages/credentials/credentials-local) 这类提供方所有，消费方每个操作解析一次引用——LLM（大语言模型）适配器每次模型请求解析一次，因此轮换后的凭据无需任何重启即可作用于紧随其后的下一次请求。一条 seam 级规则约束每个提供方：空的存储值在任何地方都视为不存在。

来源：[`packages/credentials/credentials/src/index.ts`](../../packages/credentials/credentials/src/index.ts)

## 标识

引用以 POSIX 风格环境变量名命名一条凭据。brand 防止调用方将凭据引用与在包或进程之间传递的其他字符串混用；构造时校验 shell 标识符语法。

```ts type-equiv
/** Nominal reference to one credential: a POSIX-style environment-variable name. */
type CredentialRef = Branded<'CredentialRef'>
```

<a id="resolution"></a>
## 解析

`resolve(ref)` 返回值及提供该值的来源层（由提供方定义）；未配置期间返回 `undefined`。消费方在每个操作中重新解析，绝不跨操作缓存——这种按操作进行的读取正是热更新机制。

```ts type-equiv
/** One resolved credential value and the source layer that supplied it. */
interface ResolvedCredential {
  /** The non-empty secret value. */
  value: string
  /** Provider-defined source layer id (the local provider uses `env`, `file`, `project-env`, and `user-env`). */
  source: string
}
```

## 描述

`describe(ref)` 在绝不暴露值的前提下回应配置界面：引用当前是否可解析、来自哪一层、`set` 当前能否成功。本地提供方将其管理的文件排在启动环境之前，因此保存值总会成为生效且可写的那一层；移除后会重新使用启动环境或 `.env` 后备值。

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

## 依赖方与级联

了解某个凭据有哪些依赖方的插件，通过 `registerUsageReporter` 注册 `CredentialUsageReporter`。seam 通过 `listUsage` 与 `usageOf` 汇总它们的报告；`rotate` 与 `remove` 先提交，再把各自的依赖方告知对应的报告器，并返回回执。存在依赖方时，除非调用方传入 `cascade: true`，`remove` 会以 `CredentialInUse` 拒绝。回执与 `credentials/cascade` 事件只含引用。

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

## 已提交的变更

`credentials/reference-updated (ref)` 在提供方管理的来源发生已提交变更后发出——`set`、`unset` 或在存储中观察到的外部编辑。进程环境自身的变化不可观测，永不发出事件。消费方不需要该事件（它们按操作重新解析）；它服务于配置界面刷新「已配置」徽标。

## 内嵌 Platform 凭证

PlatformSession 是 getPlatformSession 返回的仅限 Host 快照：origin 指定所配置的 Platform 签发来源，token 包含其已存账号凭证。userId 复制最近一次成功 getProfile 得到的稳定账号 ID；尚无一次成功读取或资料不含 ID 时为 null。快照复用该 ID，不自行发起资料请求，因此 ID 未知时只会让 userId 为 null，而不会延迟调用方；资料读取首次取得稳定 ID 或该 ID 变化时仅通知使用 `watch(signal, true)` 的 Host 订阅者，供标识使用方重新读取快照。使用方以 origin 和 userId 作为持久化浏览器存储的键，为 null 时退回临时存储。账号已退登或读取凭证期间凭证变化时不返回快照；签发来源不匹配时失败。原生使用方负责在凭证变化时使文档失效。账号控制器 RPC、AccountView 和 AccountDetails 均不包含此快照。

AccountDetails.balance 将充值钱包投影为 value、赠送钱包投影为 bonusWallets，分别保留币种和十进制余额字符串。查询失败不包含钱包数组。

赠金通知查询返回 AccountBonusBatch，包含当前 Platform 账号 id 和按服务端顺序排列的可通知订单。AccountBonusNotification 保留服务端消息与到期时间，不投影凭证。确认请求携带预期账号 id 和订单 id；账号变化后 Host 拒绝该请求。两项通知操作都通过 x-client-locale 传递发起界面的语言，不使用语言查询参数。

## 隔离环境凭据网关

面向隔离智能体环境时，[`@moonweaveai/orsus-experimental-environment-egress`](../../packages/experimental/environment-egress/README.zh.md) 将凭据值严格保留在宿主机侧：已配置的网关服务与 git 远端仅保存 `CredentialRef` 名称，每次请求通过 `ctx.credentials.resolve()` 现解析，并注册 `CredentialUsageReporter` 使 `listUsage()`、`rotate()` 与 `remove()` 按引用感知全部网关依赖，而从不把密钥值写入审计日志，也不放入环境的变量、文件或进程参数；`git` 经网关访问远端，由网关在通往上游的跳上添加凭据，因此没有令牌进入环境。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

账号服务定义提供 getState、getProfile、getBalance、getUnnotifiedBonuses、ackBonusNotified、startSignIn、cancelSignIn、signOut、watch 及仅限 Host 的 resolveToken 和 getPlatformSession。平台提供者使用 AuthorizationFlow 和私有 GrantRecord 实现这些操作。AccountView 区分本地存在与服务器验证；尝试 ID 将取消绑定到单次本地流程。参见[账号包](../../packages/credentials/orsus-account/README.zh.md)。

`AccountClientMetadata` 携带调用方 `ORSUS_CLIENT_VERSION` 提供的 `version`、当前界面 `locale`，以及操作发起时采样的 `timezoneOffsetSeconds`。偏移为本地时间减 UTC 的秒数：UTC+8 对应 `28800`。其中不含凭证。登录申请在兑换及取消期间保留发起时的元数据；退出操作为撤销重试保留其元数据。
