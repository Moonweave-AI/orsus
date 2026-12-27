/** Serializes native runtime replacement and reads against one accepted configuration snapshot. */
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { captureHealth, qqHealth } from './capture-health.ts'
import type { CaptureSnapshot, NativeMessageEpoch, WeChatSourceConfig, WechatAccount, WechatChangeMarker, WechatContactPage,
  WechatConversationPage, WechatGroupPage, WechatMessagePage } from './capture-types.ts'
import type { WechatImage, WechatListRequest, WechatPageRequest } from './wechat-read.ts'
import { MessageError } from './errors.ts'
import { authorizeWeChat } from './wechat-authorization.ts'
import { NativeRequestError, RustClient, type RustClientOptions } from './rust-client.ts'
import { prepareQQBridge } from './qq-preparation.ts'
import { NativeMessageService } from './native-service.ts'
import type { Config } from './index.ts'
import type { MessageService, ServiceCall } from './service.ts'
import type { WechatArticlePage } from './wechat-message-feed.ts'

/** Owns the current runtime until all admitted reads settle and shutdown finishes. */
export class MessageRuntime {
  private service: MessageService | NativeMessageService | undefined
  private signature: string | undefined
  private failedSignature: string | undefined
  private preparedQQ: { key: string; launch: Awaited<ReturnType<typeof prepareQQBridge>> } | undefined
  private tail: Promise<void> = Promise.resolve()
  private closing = false
  private inflight = 0
  private active = new AbortController()
  private barrier: Promise<void> = Promise.resolve()

  constructor(
    private readonly snapshot: () => Config, private readonly memory: (config: Config) => MessageService,
    private readonly processes?: Pick<SubprocessRuntime, 'spawn'>,
    private readonly bundledNativeSha256?: string,
  ) {}

  /** Applies accepted settings before another read; startup failures leave no prior authorized runtime active. */
  prepare(): Promise<void> { return this.enqueue(async () => { await this.replace() }) }

  /**
   * Reads only after earlier reads and any runtime replacement settle.
   * @param call - query authorized by the tool owner.
   * @returns the selected service's result.
   */
  call(call: ServiceCall): Promise<unknown> {
    return this.enqueue(async () => {
      await this.replace()
      if (this.service === undefined) throw new MessageError('permission_required', 'Message queries are disabled in plugin settings.')
      return this.service.call(call)
    })
  }

  /**
   * List the configured WeChat sources of authorized accounts with their capture health.
   * @returns one entry per source the native runtime reports; empty for in-memory storage.
   */
  wechatAccounts(): Promise<WechatAccount[]> {
    return this.enqueue(async () => {
      await this.replace()
      const service = this.service
      if (service === undefined) throw new MessageError('permission_required', 'Message queries are disabled in plugin settings.')
      if (!(service instanceof NativeMessageService)) return []
      const health = captureHealth(await service.control('capture_list', {}))
      const config = this.snapshot()
      return (config.wechatSources ?? []).flatMap((source) => {
        const row = health.sources.find(item => item.id === source.id)
        return row === undefined || !config.accountIds.includes(source.accountId)
          ? [] : [{ accountId: source.accountId, sourceId: source.id, health: row }]
      })
    })
  }

  /**
   * Read one contact page of an authorized account.
   * @param account - account listed in the accepted settings.
   * @param request - filter and page.
   * @returns the page; empty for in-memory storage.
   */
  wechatContacts(account: string, request: WechatListRequest): Promise<WechatContactPage> {
    return this.wechat<WechatContactPage>(account,
      { items: [], nextCursor: null, version: null, counts: { friend: 0, group: 0, official: 0, other: 0 } },
      service => service.wechatContacts(account, request))
  }

  /**
   * Read group facts and members of an authorized account.
   * @param account - account listed in the accepted settings.
   * @param conversationId - group conversation inside the grants.
   * @param request - member page.
   * @returns the page; no group for in-memory storage.
   */
  wechatGroup(account: string, conversationId: string, request: WechatPageRequest): Promise<WechatGroupPage> {
    return this.wechat<WechatGroupPage>(account, { group: null, members: [], nextCursor: null },
      service => service.wechatGroup(account, conversationId, request))
  }

  /**
   * Read the recently active conversations of an authorized account.
   * @param account - account listed in the accepted settings.
   * @param request - filter and page.
   * @returns the page; empty for in-memory storage.
   */
  wechatConversations(account: string, request: WechatListRequest): Promise<WechatConversationPage> {
    return this.wechat<WechatConversationPage>(account, { items: [], nextCursor: null },
      service => service.wechatConversations(account, request))
  }

  /**
   * Read one conversation of an authorized account newest first.
   * @param account - account listed in the accepted settings.
   * @param conversationId - conversation inside the grants.
   * @param request - message page.
   * @returns the page; empty for in-memory storage.
   */
  wechatMessages(account: string, conversationId: string, request: WechatPageRequest): Promise<WechatMessagePage> {
    return this.wechat<WechatMessagePage>(account, { items: [], nextCursor: null },
      service => service.wechatMessages(account, conversationId, request))
  }

  /**
   * Read the change marker of an authorized account.
   * @param account - account listed in the accepted settings.
   * @returns the marker; a fixed empty marker for in-memory storage.
   */
  wechatChangeMarker(account: string): Promise<WechatChangeMarker> {
    return this.wechat<WechatChangeMarker>(account, { messages: '0', contacts: null }, service => service.wechatChangeMarker(account))
  }

  /**
   * Read a stored image of an authorized account.
   * @param account - account listed in the accepted settings.
   * @param mediaId - media record id.
   * @param maxBytes - largest image returned.
   * @returns the image or null.
   */
  wechatImage(account: string, mediaId: string, maxBytes: number): Promise<WechatImage | null> {
    return this.wechat<WechatImage | null>(account, null, service => service.wechatImage(account, mediaId, maxBytes))
  }

  private wechat<T>(account: string, memory: T, read: (service: NativeMessageService) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await this.replace()
      if (this.service === undefined) throw new MessageError('permission_required', 'Message queries are disabled in plugin settings.')
      if (!this.snapshot().accountIds.includes(account)) throw new MessageError('scope_denied', 'That account is outside the authorized scope.')
      return this.service instanceof NativeMessageService ? read(this.service) : memory
    })
  }

  /** Whether the active runtime can query delivered articles for a single WeChat source. */
  wechatArticleFeedAvailable(): boolean {
    return this.service instanceof NativeMessageService
      && this.service.wechatArticleFeedAvailable && JSON.stringify(this.snapshot()) === this.signature
  }

  /**
   * Resolve current authorization before exposing an article snapshot.
   * @param signal - caller cancellation.
   * @returns an opaque key for the current scope, or null when article capture is unavailable.
   */
  wechatArticleAccountKey(signal: AbortSignal): Promise<string | null> {
    return this.enqueue(async () => {
      signal.throwIfAborted()
      await this.replace()
      return this.service instanceof NativeMessageService ? this.service.wechatArticleAccountKey(signal) : null
    })
  }

  /**
   * Read from the current authorized WeChat source after prior runtime changes settle.
   * @param limit - maximum returned articles.
   * @param cursor - continuation from the same source and grant set, or undefined for the newest page.
   * @param signal - caller cancellation.
   * @param accountKey - account authorization sampled by the feed operation.
   * @param publisher - exact publisher ID for runtimes supporting native selection.
   * @returns the requested page, or null when the source is unavailable.
   */
  readWechatArticles(
    limit: number, cursor: string | undefined, signal: AbortSignal, accountKey: string, publisher?: string,
  ): Promise<WechatArticlePage | null> {
    return this.enqueue(async () => {
      signal.throwIfAborted()
      await this.replace()
      const service = this.service
      if (!(service instanceof NativeMessageService) || accountKey !== await service.wechatArticleAccountKey(signal)) return null
      const page = await service.readWechatArticles(limit, cursor, signal, accountKey, publisher)
      const activeKey = await service.wechatArticleAccountKey(signal)
      return this.service === service && accountKey === activeKey ? page : null
    })
  }

  /**
   * Stops the old reader immediately after accepted settings change and serializes replacement.
   * @returns after old processes exit and the accepted runtime is ready, or a visible failure.
   */
  refresh(): Promise<void> {
    if (this.closing) return Promise.resolve()
    if (JSON.stringify(this.snapshot()) === this.signature) return Promise.resolve()
    this.active.abort()
    const previous = this.service
    this.service = undefined
    this.signature = undefined
    this.barrier = Promise.all([this.barrier, previous?.close()]).then(() => {})
    return this.enqueue(async () => { await this.replace() }, true)
  }

  /**
   * Executes a Host management operation without exposing it to the model tool registry.
   * @param method - native management operation selected by the Host.
   * @param params - serialized management fields.
   * @returns after the native operation completes.
   */
  control(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    return this.enqueue(async () => {
      await this.replace()
      if (!(this.service instanceof NativeMessageService)) throw new MessageError('permission_required', 'Native message storage is unavailable.')
      return this.service.control(method, params)
    })
  }

  /**
   * Execute only against the native scope observed when the UI action was chosen.
   * @param epoch - immutable native connection identity from the rendered status.
   * @param method - fixed Host operation.
   * @param params - operation fields.
   * @returns native result; stale actions mutate nothing.
   */
  controlFenced(epoch: NativeMessageEpoch, method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    return this.enqueue(async () => {
      await this.replace()
      if (!(this.service instanceof NativeMessageService) || this.service.epoch !== epoch) {
        throw new MessageError('scope_denied', 'Message settings changed; reload source status before retrying.')
      }
      return this.service.control(method, params)
    })
  }

  /**
   * Manages only the provider accepted in profile settings, independently of model queries.
   * @param action - fixed management action; no arbitrary QQ action or network address is accepted.
   * @param token - write-only authorization input; never returned or persisted by the Host.
   * @returns sanitized native management result.
   */
  provider(
    action: 'prepare' | 'start' | 'stop' | 'status' | 'login' | 'authorize', token: string | undefined,
    binding: { account: string; epoch: NativeMessageEpoch },
  ): Promise<unknown> {
    return this.enqueue(async () => {
      await this.replace()
      const local = this.snapshot().qqBridge
      if (local !== undefined) {
        if (!(this.service instanceof NativeMessageService) || local.account !== binding.account || this.service.epoch !== binding.epoch) {
          throw new MessageError('scope_denied', 'Local QQ settings changed; reload before continuing.')
        }
        if (action === 'prepare' && this.processes !== undefined) {
          if (local.enabled) throw new MessageError('source_busy', 'Pause local QQ capture before preparing its application copy.')
          const key = JSON.stringify([local.account, local.socket, local.preparation, local.launch])
          const previous = this.preparedQQ?.key === key ? this.preparedQQ.launch : undefined
          const launch = await prepareQQBridge({ ...local, launch: previous ?? local.launch }, this.processes, this.active.signal)
          this.preparedQQ = { key, launch }
          return launch
        }
        if (action !== 'login') throw new MessageError('permission_required', 'Use the local QQ settings switch to start or stop capture.')
        return this.service.control('qq_local_login', {})
      }
      const config = this.snapshot().qqProvider
      if (config === undefined || !(this.service instanceof NativeMessageService)) {
        throw new MessageError('permission_required', 'Configure the native QQ provider first.')
      }
      if (config.account !== binding.account || this.service.epoch !== binding.epoch) {
        throw new MessageError('scope_denied', 'QQ provider settings changed; reload source status before retrying.')
      }
      const { enabled: _enabled, ...spec } = config
      const params = action === 'prepare' || action === 'start' ? spec
        : action === 'authorize' ? { account: spec.account, token } : {}
      return this.service.control(`provider_${action}`, params)
    })
  }

  /**
   * Reads content-free status; a failed native connection remains visibly unavailable.
   * @returns accepted source health without secrets or native configuration paths.
   */
  async health(): Promise<CaptureSnapshot> {
    const bundled = this.bundledNativeSha256 === undefined ? {} : { bundledNativeSha256: this.bundledNativeSha256 }
    if (this.snapshot().runtimeEnabled === false) return { runtime: 'disabled', sources: [], ...bundled }
    try {
      return await this.enqueue(async () => {
        await this.replace()
        const current = this.service
        if (!(current instanceof NativeMessageService)) throw new MessageError('permission_required', 'Native message storage is unavailable.')
        const qq = this.snapshot().qqProvider
        const capture = { ...captureHealth(await current.control('capture_list', {})), ...bundled, epoch: current.epoch }
        const local = current.bridgeHealth()
        if (local !== undefined) capture.sources = [...capture.sources, local]
        if (qq === undefined) return capture
        try { return { ...capture, qq: qqHealth(await current.control('provider_status', {})) } }
        catch { return { ...capture, qq: { state: 'unavailable' as const, online: false } } }
      })
    }
    catch { return { runtime: 'unavailable', sources: [], ...bundled } }
  }

  /**
   * Probe native liveness and discard a failed connection before another supervised retry.
   * @returns whether the accepted runtime is available or intentionally disabled.
   */
  probe(): Promise<boolean> {
    return this.enqueue(async () => {
      try {
        this.failedSignature = undefined
        await this.replace()
        if (this.service instanceof NativeMessageService) await this.service.control('capture_list', {})
        return true
      } catch (error) {
        // A refused request confirms liveness. Restarting would interrupt every source.
        if (error instanceof NativeRequestError && this.service instanceof NativeMessageService) return true
        const previous = this.service
        this.service = undefined
        this.signature = undefined
        this.failedSignature = JSON.stringify(this.snapshot())
        this.active.abort()
        await previous?.close()
        return false
      }
    }, true)
  }

  /**
   * Authorizes one paused WeChat source selected in the current settings connection.
   * @param sourceId - source selected in accepted configuration.
   * @param epoch - native connection observed by the Host action.
   * @param signal - optional caller cancellation; omission retains runtime-lifetime cancellation only.
   * @returns after the existing source authorization completes; cancellation admits no later authorization step.
   */
  authorizeSource(sourceId: string, epoch: NativeMessageEpoch, signal?: AbortSignal): Promise<void> {
    return this.enqueue(async () => {
      signal?.throwIfAborted()
      await this.replace()
      signal?.throwIfAborted()
      const config = this.snapshot()
      const source = config.wechatSources?.find(row => row.id === sourceId)
      if (!(this.service instanceof NativeMessageService) || this.service.epoch !== epoch
        || source === undefined || this.processes === undefined) {
        throw new MessageError('scope_denied', 'Source settings changed; reload before authorization.')
      }
      if (source.enabled) throw new MessageError('source_busy', 'Pause and save this source before authorization.')
      const authorizationSignal = signal === undefined ? this.active.signal : AbortSignal.any([this.active.signal, signal])
      authorizationSignal.throwIfAborted()
      await this.service.control('capture_pause', { source_id: source.id })
      authorizationSignal.throwIfAborted()
      await authorizeWeChat(source, config.conversationIds, this.processes, authorizationSignal)
      authorizationSignal.throwIfAborted()
    }, true)
  }

  /**
   * Check an explicitly selected local source through the existing authorization APIs before persisting settings.
   * @param source - trusted metadata-discovery candidate with the verified bundled reader, never browser-supplied paths.
   * @param home - fixed Host storage location selected by the onboarding owner.
   * @param signal - optional caller cancellation; omission retains runtime-lifetime cancellation only.
   * @returns after existing source and storage authorization and accepted-runtime restoration; no settings are written.
   */
  authorizeWechatCandidate(source: WeChatSourceConfig, home: string, signal?: AbortSignal): Promise<void> {
    return this.enqueue(async () => {
      signal?.throwIfAborted()
      const config = this.snapshot()
      const signature = JSON.stringify(config)
      const native = config.native
      if (native === undefined || this.processes === undefined) {
        throw new MessageError('permission_required', 'Configure the verified native message service before source authorization.')
      }
      const processes = this.processes
      const sourceSignal = signal === undefined ? this.active.signal : AbortSignal.any([this.active.signal, signal])
      sourceSignal.throwIfAborted()
      await authorizeWeChat(source, config.conversationIds, processes, sourceSignal)
      sourceSignal.throwIfAborted()
      if (signature !== JSON.stringify(this.snapshot())) {
        throw new MessageError('scope_denied', 'Message settings changed during source authorization.')
      }
      try {
        await this.authorizeStore({ ...native, home, accounts: config.accountIds,
          conversations: config.conversationIds }, processes, signal)
      } finally {
        this.active.abort()
        this.failedSignature = undefined
        if (!this.closing) await this.replace()
      }
      signal?.throwIfAborted()
      if (signature !== JSON.stringify(this.snapshot())) {
        throw new MessageError('scope_denied', 'Message settings changed during source authorization.')
      }
    }, true)
  }

  /**
   * Authorizes only the accepted native executable and storage selected in settings.
   * @param home - storage directory from accepted configuration.
   * @param sha256 - accepted native executable digest.
   * @param signal - optional caller cancellation; omission retains runtime-lifetime cancellation only.
   * @returns after the existing storage authorization completes; cancellation admits no later authorization step.
   */
  authorizeCredentials(home: string, sha256: string, signal?: AbortSignal): Promise<void> {
    return this.enqueue(async () => {
      signal?.throwIfAborted()
      const config = this.snapshot()
      const native = config.native
      if (config.home !== home || native?.sha256 !== sha256 || this.processes === undefined) {
        throw new MessageError('scope_denied', 'Native storage settings changed; reload before authorization.')
      }
      await this.authorizeStore({ ...native, home, accounts: config.accountIds,
        conversations: config.conversationIds }, this.processes, signal)
    }, true)
  }

  private async authorizeStore(
    options: RustClientOptions, processes: Pick<SubprocessRuntime, 'spawn'>, signal: AbortSignal | undefined,
  ): Promise<void> {
    const previous = this.service
    this.service = undefined
    this.signature = undefined
    this.active.abort()
    await previous?.close()
    signal?.throwIfAborted()
    this.active = new AbortController()
    const authorizationSignal = signal === undefined ? this.active.signal : AbortSignal.any([this.active.signal, signal])
    authorizationSignal.throwIfAborted()
    await RustClient.authorize(options, processes, authorizationSignal)
    authorizationSignal.throwIfAborted()
    this.failedSignature = undefined
  }

  /** Stops admitting reads and waits for all admitted work before releasing native resources. */
  async close(): Promise<void> {
    this.closing = true
    this.active.abort()
    await this.tail
    await this.barrier
    const previous = this.service
    this.service = undefined
    this.signature = undefined
    await previous?.close()
  }

  private enqueue<T>(work: () => Promise<T>, management = false): Promise<T> {
    if (this.closing) return Promise.reject(new MessageError('permission_required', 'The message runtime is closing.'))
    const native = this.snapshot().native
    if (!management && native !== undefined && this.inflight >= native.maxInflight) {
      return Promise.reject(new MessageError('rate_limited', 'The configured message request limit has been reached.', true))
    }
    this.inflight++
    const pending = this.tail.then(work).finally(() => { this.inflight-- })
    this.tail = pending.then(() => {}, () => {})
    return pending
  }

  private async replace(): Promise<void> {
    await this.barrier
    this.assertOpen()
    let config = this.snapshot()
    let signature = JSON.stringify(config)
    if (signature === this.failedSignature) throw new MessageError('permission_required', 'The native message runtime is unavailable; reconnect it or update plugin settings.')
    if (signature === this.signature) return
    const previous = this.service
    this.service = undefined
    this.signature = undefined
    this.active.abort()
    await previous?.close()
    await this.barrier
    this.assertOpen()
    config = this.snapshot()
    signature = JSON.stringify(config)
    this.active = new AbortController()
    if (config.runtimeEnabled !== false) {
      const native = config.native
      if (config.home !== ':memory:' && native === undefined) throw new MessageError('permission_required', 'Configure the verified native message service before enabling persistent storage.')
      try {
        if (config.home === ':memory:' || native === undefined) this.service = this.memory(config)
        else {
          if (this.processes === undefined) throw new MessageError('permission_required', 'A managed subprocess provider is required for native messages.')
          this.service = await NativeMessageService.start(
            { ...native, home: config.home, accounts: config.accountIds }, config.conversationIds,
            { sources: config.wechatSources ?? [], articleSourceId: config.wechatArticleSourceId,
              signal: this.active.signal, qq: config.qqProvider,
              qqBridge: config.qqBridge, processes: this.processes },
          )
        }
      } catch (error) { this.failedSignature = signature; throw error }
    }
    this.failedSignature = undefined
    this.signature = signature
  }

  private assertOpen(): void {
    if (this.closing) throw new MessageError('permission_required', 'The message runtime is closing.')
  }
}
