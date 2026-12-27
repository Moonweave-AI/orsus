import { QQBridgeCapture, type QQBridgeConfig } from './qq-bridge.ts'
/** Model queries over the Host-owned native journal; authorization is never taken from tool JSON. */
import { NativeRequestError, RustClient, type RustClientOptions } from './rust-client.ts'
import { queryOptions, type QueryOptions } from './query-options.ts'
import { MESSAGE_ERROR_CODES, MessageError } from './errors.ts'
import { captureCapabilities } from './capabilities.ts'
import type { NativeMessageEpoch, QQProviderConfig, WeChatSourceConfig, WechatChangeMarker, WechatContactKind, WechatContactPage,
  WechatConversationPage, WechatGroupPage, WechatMessagePage } from './capture-types.ts'
import { readWechatChangeMarker, readWechatContactPage, readWechatConversationPage, readWechatGroupPage, readWechatImageChunks,
  readWechatMessagePage, wechatParams, type WechatImage, type WechatListRequest, type WechatPageRequest } from './wechat-read.ts'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { ServiceCall } from './service.ts'
import { createHash } from 'node:crypto'
import { readWechatArticleFence, readWechatArticlePage, type WechatArticleFence, type WechatArticlePage } from './wechat-message-feed.ts'

/** Native journal adapter scoped to the accounts and conversations authorized at activation. */
export class NativeMessageService {
  /** Native connection identity used to refuse stale settings actions. */
  get epoch(): NativeMessageEpoch { return this.client.epoch }
  private constructor(
    private readonly client: RustClient,
    private readonly accounts: readonly string[],
    private readonly conversations: readonly string[],
    private readonly sources: readonly WeChatSourceConfig[],
    private readonly articleSourceId: string | undefined,
    private readonly qq: QQProviderConfig | undefined,
    private readonly bridge: QQBridgeCapture | undefined,
    private readonly bridgeMedia: boolean,
    private readonly home: string,
  ) {}

  /**
   * Connect the native journal before registering model tools.
   * @param options - trusted executable, storage, limits, and account grants.
   * @param conversations - conversation grants; an empty list permits the authorized accounts.
   * @param capture - accepted source configurations and optional exact article source; other capture sources remain enabled.
   * @returns the connected service owner.
   */
  static async start(
    options: Omit<RustClientOptions, 'conversations'>, conversations: readonly string[],
    capture: {
      sources: readonly WeChatSourceConfig[]
      articleSourceId?: string | undefined
      processes: Pick<SubprocessRuntime, 'spawn'>
      signal?: AbortSignal | undefined
      qq?: QQProviderConfig | undefined
      qqBridge?: QQBridgeConfig | undefined
    },
  ): Promise<NativeMessageService> {
    const { sources, processes, signal, qq } = capture
    if (capture.articleSourceId !== undefined) {
      const selected = sources.filter(source => source.id === capture.articleSourceId)
      if (selected.length !== 1 || selected[0] === undefined || !options.accounts.includes(selected[0].accountId)) {
        throw new MessageError('invalid_argument', 'Select one configured WeChat article source within the authorized accounts.')
      }
    }
    if (qq?.enabled === true && capture.qqBridge?.enabled === true) {
      throw new Error('qq_capture_provider_conflict')
    }
    const client = await RustClient.start({ ...options, conversations }, processes, signal)
    try {
      await client.control('capture_apply', { sources: sources.map(source => ({
        enabled: source.enabled,
        source: { id: source.id, reader: source.readerExecutable, reader_sha256: source.readerSha256,
          interval_ms: source.intervalMs, timeout_ms: source.timeoutMs, check_interval_ms: source.checkIntervalMs,
          ...source.watchIntervalMs === undefined ? {} : { watch_interval_ms: source.watchIntervalMs },
          scan: { root: source.root, account: source.accountId, conversations,
            media: source.media, max_text_bytes: source.maxTextBytes, batch_rows: source.batchRows, batch_bytes: source.batchBytes },
        },
      })) })
      if (qq?.enabled === true) {
        const { enabled: _enabled, ...spec } = qq
        await client.controlWithBudget('provider_start', spec, qq.operation_timeout_ms)
      }
      if (capture.qqBridge !== undefined && !options.accounts.includes(capture.qqBridge.account)) {
        throw new Error('qq_bridge_account_not_authorized')
      }
      const bridgeConfig = capture.qqBridge
      const restartBridge = bridgeConfig?.enabled === true
        ? () => new QQBridgeCapture(bridgeConfig, client, conversations, processes) : undefined
      return new NativeMessageService(
        client, options.accounts, conversations, sources, capture.articleSourceId,
        qq, restartBridge?.(), bridgeConfig?.media !== undefined, options.home,
      )
    } catch (error) { await client.close(); throw error }
  }

  /** Whether the verified runtime can query the selected authorized source, or the sole eligible source when no selection exists. */
  get wechatArticleFeedAvailable(): boolean { return this.wechatArticleSource() !== undefined }

  private wechatArticleSource(): WeChatSourceConfig | undefined {
    if (!this.client.wechatArticles) return undefined
    const sources = this.sources.filter(source => source.enabled && this.accounts.includes(source.accountId))
    if (this.articleSourceId !== undefined) return sources.find(source => source.id === this.articleSourceId)
    return sources.length === 1 ? sources[0] : undefined
  }

  /**
   * Checks live source coverage and returns a stable digest of its accepted authorization.
   * @param signal - caller cancellation.
   * @returns an opaque source and grants key, or null if article capture is unavailable.
   */
  async wechatArticleAccountKey(signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted()
    const source = this.wechatArticleSource()
    if (source === undefined) return null
    const reply = await this.client.query('query', { method: 'get_wechat_article_scope', account: source.accountId, sourceId: source.id })
    signal.throwIfAborted()
    const fence = readWechatArticleFence(reply)
    return fence === null ? null : this.wechatArticleFence(source, fence)
  }

  private wechatArticleFence(source: WeChatSourceConfig, fence: WechatArticleFence): string {
    return createHash('sha256').update(JSON.stringify([
      'wechat-article-feed-v1', this.home, source.id, source.accountId, fence.sourceKey, fence.generation, [...new Set(this.conversations)].sort(),
    ])).digest('hex')
  }

  /**
   * Reads one page of delivered articles through the Host-only query role.
   * @param limit - maximum returned articles.
   * @param cursor - continuation from the same authorized source, or undefined for the newest page.
   * @param signal - caller cancellation.
   * @param accountKey - account authorization sampled by the feed operation.
   * @param publisher - exact publisher ID, applied before pagination by runtimes that support it.
   * @returns a scoped page, or null if the reader or its source is unavailable.
   */
  async readWechatArticles(
    limit: number, cursor: string | undefined, signal: AbortSignal, accountKey: string, publisher?: string,
  ): Promise<WechatArticlePage | null> {
    signal.throwIfAborted()
    const source = this.wechatArticleSource()
    if (source === undefined) return null
    const selected = this.client.wechatArticlePublisher ? publisher : undefined
    const reply = await this.client.query('query', { method: 'get_wechat_articles', account: source.accountId, sourceId: source.id, limit, cursor, publisher: selected })
    signal.throwIfAborted()
    const page = readWechatArticlePage(reply, source.accountId, source.id, limit)
    if (selected !== undefined && page?.items.some(row => row.publisher !== selected)) {
      throw new MessageError('invalid_argument', 'The native WeChat article query returned a different publisher.')
    }
    return page !== null && accountKey === this.wechatArticleFence(source, page) ? page : null
  }

  /**
   * Read one page of the contact list.
   * @param account - authorized account.
   * @param request - filter and page.
   * @returns the validated page.
   */
  async wechatContacts(account: string, request: WechatListRequest): Promise<WechatContactPage> {
    return readWechatContactPage(await this.wechatQuery('list_contacts', account, wechatParams(request)), request.limit)
  }

  /**
   * Read group facts and one member page.
   * @param account - authorized account.
   * @param conversationId - group conversation inside the grants.
   * @param request - member page.
   * @returns the validated page.
   */
  async wechatGroup(account: string, conversationId: string, request: WechatPageRequest): Promise<WechatGroupPage> {
    this.assertConversation(conversationId)
    const params = { ...wechatParams(request), conversationId }
    return readWechatGroupPage(await this.wechatQuery('get_group', account, params), request.limit)
  }

  /**
   * Read the most recently active conversations with their newest message.
   * @param account - authorized account.
   * @param request - filter and page.
   * @returns the validated page.
   */
  async wechatConversations(account: string, request: WechatListRequest): Promise<WechatConversationPage> {
    return readWechatConversationPage(await this.wechatQuery('recent_conversations', account, wechatParams(request)), request.limit)
  }

  /**
   * Read one conversation newest first.
   * @param account - authorized account.
   * @param conversationId - conversation inside the grants.
   * @param request - message page.
   * @returns the validated page.
   */
  async wechatMessages(account: string, conversationId: string, request: WechatPageRequest): Promise<WechatMessagePage> {
    this.assertConversation(conversationId)
    if (!this.client.queryPaging) throw new MessageError('unsupported_client', 'Update the native message service to use chronological pagination.')
    const params = { ...wechatParams(request), conversationId, order: 'desc' }
    return readWechatMessagePage(await this.wechatQuery('get_messages', account, params), conversationId, request.limit)
  }

  /**
   * Read the account's change marker.
   * @param account - authorized account.
   * @returns the validated marker.
   */
  async wechatChangeMarker(account: string): Promise<WechatChangeMarker> {
    return readWechatChangeMarker(await this.wechatQuery('get_change_marker', account, {}))
  }

  /**
   * Read a stored image of one account.
   * @param account - authorized account.
   * @param mediaId - media record id.
   * @param maxBytes - largest image returned.
   * @returns the image, or null when this account has no readable image within the limit.
   */
  async wechatImage(account: string, mediaId: string, maxBytes: number): Promise<WechatImage | null> {
    this.assertAccount(account)
    if (!this.client.mediaChunks) return null
    return readWechatImageChunks(async (offset) => {
      try { return await this.client.query('query', { method: 'get_media', account, mediaId, offset }) }
      catch (error) {
        // A refusal means this account has no readable record under the id.
        if (error instanceof NativeRequestError) return null
        throw error
      }
    }, mediaId, maxBytes)
  }

  private assertAccount(account: string): void {
    if (!this.accounts.includes(account)) throw new MessageError('scope_denied', 'That account is outside the authorized scope.')
  }

  private assertConversation(conversationId: string): void {
    if (conversationId === '' || (this.conversations.length > 0 && !this.conversations.includes(conversationId))) {
      throw new MessageError('scope_denied', 'That conversation is outside the authorized scope.')
    }
  }

  private async wechatQuery(method: string, account: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    this.assertAccount(account)
    try {
      return await this.client.query('query', { ...params, method, account })
    } catch (error) {
      if (!(error instanceof NativeRequestError)) throw error
      const code = MESSAGE_ERROR_CODES.find(item => item === error.code) ?? 'invalid_argument'
      throw new MessageError(code, 'The native message service refused the WeChat query.')
    }
  }

  private async modelListing(method: string, p: Readonly<Record<string, unknown>>, limit: number): Promise<unknown> {
    let accounts = this.accounts
    let cursor: string | undefined
    if (p.cursor !== undefined) {
      let parsed: unknown
      try { parsed = JSON.parse(typeof p.cursor === 'string' ? p.cursor : '') }
      catch { throw new MessageError('invalid_argument', 'cursor must be the returned nextCursor.') }
      if (typeof parsed !== 'object' || parsed === null || !('account' in parsed) || typeof parsed.account !== 'string'
        || !('cursor' in parsed) || typeof parsed.cursor !== 'string') throw new MessageError('invalid_argument', 'cursor must be the returned nextCursor.')
      this.assertAccount(parsed.account)
      accounts = [parsed.account]
      cursor = parsed.cursor
    }
    const result: unknown[] = []
    for (const account of accounts) {
      let page: WechatContactPage | WechatGroupPage | WechatConversationPage
      if (method === 'get_group') {
        if (typeof p.conversationId !== 'string') throw new MessageError('invalid_argument', 'conversationId is required.')
        page = await this.wechatGroup(account, p.conversationId, { cursor, limit })
      } else {
        const request = { kind: p.kind as WechatContactKind | undefined, search: p.query as string | undefined, cursor, limit }
        page = method === 'list_contacts' ? await this.wechatContacts(account, request) : await this.wechatConversations(account, request)
      }
      result.push({ accountId: account, ...page,
        nextCursor: page.nextCursor === null ? null : JSON.stringify({ account, cursor: page.nextCursor }) })
    }
    return { accounts: result }
  }

  /**
   * Read the native journal through the query role.
   * @param call - method and model parameters; control calls use the Host client directly.
   * @returns account-scoped records; context lookup succeeds in the owning authorized account and fails if no account resolves the ID.
   */
  async call(call: ServiceCall): Promise<unknown> {
    if (call.role !== 'query') throw new MessageError('permission_required', 'Use the host management connection for this operation.')
    if (call.method === 'get_capabilities') {
      const capabilities = captureCapabilities(process.platform, process.arch).map(row => row.platform === 'wechat' && this.sources.length > 0
        ? { ...row, state: 'available' as const, reason: this.client.mediaChunks && this.sources.some(source => source.enabled && source.media !== undefined)
          ? 'The configured WCDB4 reader can observe text and supported cached attachments. Inspect source status for current health.'
          : 'A WCDB4 text reader is configured. Inspect source status for current health.' }
        : row.platform === 'qq' && this.bridge !== undefined
          ? { ...row, state: 'available' as const, reason: this.client.mediaChunks && this.bridgeMedia
            ? 'The local QQ bridge can observe text and request supported attachment downloads. Inspect source status for current health.'
            : 'A local QQ text bridge is configured. Inspect source status for current health.' }
          : row.platform === 'import'
            ? { ...row, state: this.client.archiveImport ? 'available' as const : 'blocked' as const, reason: this.client.archiveImport ? 'Host settings can import Orsus version 1 text JSONL archives into paused authorized accounts; this does not expand original-source coverage.' : 'Update the native runtime to enable text archive import.' }
            : row)
      return { capabilities, storage: 'sqlcipher' }
    }
    const allowed = ['get_messages', 'search_messages', 'list_conversations', 'list_contacts', 'get_group', 'get_context', 'get_media', 'get_source_status']
    if (!allowed.includes(call.method)) throw new MessageError('permission_required', 'That operation is not available to the model.')
    if (call.method === 'get_media' && !this.client.mediaChunks) throw new MessageError('media_unavailable', 'This native runtime does not support media storage.')
    const p = call.params
    if (p.accountId !== undefined || p.accountIds !== undefined || p.authorized_conversations !== undefined) throw new MessageError('scope_denied', 'Account authorization belongs to the host.')
    const conversation = p.conversationId
    if (conversation !== undefined && (typeof conversation !== 'string' || (this.conversations.length > 0 && !this.conversations.includes(conversation)))) throw new MessageError('scope_denied', 'That conversation is outside the authorized scope.')
    const limit = p.limit ?? 100
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new MessageError('invalid_argument', 'limit must be an integer between 1 and 1000.')
    if (call.method === 'search_messages' && (typeof p.query !== 'string' || p.query.length === 0)) throw new MessageError('invalid_argument', 'query is required.')
    if (call.method === 'list_conversations' || call.method === 'list_contacts' || call.method === 'get_group') {
      return this.modelListing(call.method, p, limit)
    }
    if (call.method === 'get_context' || call.method === 'get_media') {
      const failures: unknown[] = []
      for (const account of this.accounts) {
        try {
          const context = await this.client.query('query', { ...p, method: call.method, account, limit })
          return { accounts: [context] }
        } catch (error) { failures.push(error) }
      }
      if (call.method === 'get_media') throw new MessageError('media_unavailable', 'No authorized stored attachment matches this ID.')
      throw new AggregateError(failures, 'message_context_unavailable')
    }
    const options: Partial<QueryOptions> = call.method === 'get_messages' || call.method === 'search_messages' ? queryOptions(p) : {}
    if (!this.client.queryPaging && (p.order !== undefined || p.cursor !== undefined || p.after !== undefined || p.before !== undefined)) {
      throw new MessageError('unsupported_client', 'Update the native message service to use chronological pagination.')
    }
    let accounts = this.accounts
    if (options.cursor !== undefined) {
      let cursor: unknown
      try { cursor = JSON.parse(options.cursor) }
      catch { throw new MessageError('invalid_argument', 'cursor must be the returned nextCursor.') }
      if (typeof cursor !== 'object' || cursor === null || !('account' in cursor) || typeof cursor.account !== 'string' || !this.accounts.includes(cursor.account)) {
        throw new MessageError('scope_denied', 'That cursor is outside the authorized accounts.')
      }
      accounts = [cursor.account]
    }
    const result: unknown[] = []
    for (const account of accounts) {
      result.push(await this.client.query('query', {
        ...p, ...options, method: call.method, account, limit,
      }))
    }
    return call.method === 'get_source_status' && this.bridge !== undefined
      ? { accounts: result, localQQ: { ...this.bridge.health(), attachmentCoverage: this.client.mediaChunks && this.bridgeMedia
        ? { source: 'local-client-cache-and-download-requests', kinds: ['image', 'file', 'video', 'audio'], absenceMeans: 'not_observed' }
        : null } } : { accounts: result }
  }

  /** Waits until the native child has exited and pending requests have settled. */
  async close(): Promise<void> { await this.bridge?.close(); await this.client.close() }

  /** Returns local QQ capture health when configured. */
  bridgeHealth() { return this.bridge?.health() }

  /**
   * Executes a host-owned management operation, independently of model tool parameters.
   * @param method - native management method.
   * @param params - management data belonging to an authorized account.
   * @returns the native result, after its transaction commits.
   */
  async control(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (method === 'qq_local_login') {
      if (this.bridge === undefined) throw new MessageError('permission_required', 'Enable local QQ capture before opening login.')
      await this.bridge.login()
      return { accepted: true }
    }
    if (method === 'capture_sync' && params.source_id === 'qq-local') {
      if (this.bridge === undefined) throw new MessageError('permission_required', 'Enable local QQ capture before synchronizing history.')
      this.bridge.synchronize()
      return { accepted: true }
    }
    if (method === 'data_delete' && !this.client.deletionSuppression) throw new MessageError('unsupported_client', 'Update the native message runtime before deleting captured records.')
    if ((method === 'data_delete' || method === 'data_import_finish') && this.bridge !== undefined) throw new MessageError('source_busy', 'Disable local QQ capture before deleting account data.')
    if (method.startsWith('provider_') && this.qq !== undefined) {
      return this.client.controlWithBudget(method, params, this.qq.operation_timeout_ms)
    }
    return this.client.control(method, params)
  }
}
