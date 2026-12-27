/**
 * JSON-RPC session over the message journal.
 * The caller identity and scope come from the host, not from model-supplied fields.
 */

import { queryOptions } from './query-options.ts'
import { captureCapabilities } from './capabilities.ts'
import { decryptSqlite, deriveEncKey } from './codec.ts'
import { MessageError } from './errors.ts'
import { MessageStore } from './store.ts'
import { messageId, PROTOCOL_VERSION, type EventKind, type Observation, type Platform, type Scope } from './types.ts'

const READ_LIMIT_MAX = 500
const QUERY_METHODS = new Set(['handshake', 'get_capabilities', 'get_source_status', 'list_conversations', 'list_contacts', 'get_group', 'get_messages', 'search_messages', 'get_context', 'get_media'])

export interface ServiceCall {
  readonly method: string
  readonly params: Record<string, unknown>
  /** Host-injected authority. Model tool calls use `query`. */
  readonly role: 'query' | 'control'
}

/** Host-facing operations on one store and one authorized scope. */
export class MessageService {
  /**
   * @param store - durable journal.
   * @param scope - accounts and conversations this host may expose.
   * @param os - host platform used for the capability report.
   * @param arch - host architecture used for the capability report.
   */
  constructor(
    readonly store: MessageStore,
    private scope: Scope,
    private readonly os: NodeJS.Platform = process.platform,
    private readonly arch: string = process.arch,
  ) {}

  /** Close the underlying store. */
  close(): void {
    this.store.close()
  }

  /**
   * Dispatch one JSON-RPC method.
   * @param call - method, params, and host role.
   * @returns the result object.
   */
  call(call: ServiceCall): unknown {
    if (call.role === 'query' && !QUERY_METHODS.has(call.method)) {
      throw new MessageError('permission_required', 'That operation is not available to the model.')
    }
    switch (call.method) {
      case 'handshake': return this.handshake(call.params)
      case 'get_capabilities': return { capabilities: captureCapabilities(this.os, this.arch), protocolVersion: PROTOCOL_VERSION }
      case 'get_source_status': return { sources: this.store.status().filter(source => this.scope.accountIds.includes(source.accountId)) }
      case 'list_conversations': return { items: this.store.listConversations(this.narrow(call.params), this.limit(call.params)) }
      case 'list_contacts': return { items: [], nextCursor: null }
      case 'get_group': return { group: null, members: [], nextCursor: null }
      case 'get_messages': return this.store.getMessages(this.narrow(call.params), {
        conversationId: optionalString(call.params.conversationId),
        ...queryOptions(call.params),
        afterMessageId: optionalString(call.params.afterMessageId),
        limit: this.limit(call.params),
      })
      case 'search_messages': return this.store.getMessages(this.narrow(call.params), { ...queryOptions(call.params), conversationId: optionalString(call.params.conversationId), query: requiredString(call.params.query, 'query'), limit: this.limit(call.params) })
      case 'get_context': return this.context(call.params)
      case 'get_media': return this.store.getMedia(this.scope, requiredString(call.params.mediaId, 'mediaId'))
      case 'connect_source': return this.connect(call.params)
      case 'pause_source': return { state: this.store.setSourceState(requiredString(call.params.sourceId, 'sourceId'), 'paused') }
      case 'reauthorize_source': return { state: this.store.setSourceState(requiredString(call.params.sourceId, 'sourceId'), 'reauthorization_required') }
      case 'revoke_source': return this.revoke(requiredString(call.params.sourceId, 'sourceId'))
      case 'import_archive': return this.importArchive(requiredString(call.params.document, 'document'))
      case 'ingest_observations': return this.store.ingest(this.observations(call.params.observations))
      case 'accept_raw': return { ingressId: this.store.acceptRaw(requiredString(call.params.sourceId, 'sourceId'), requiredString(call.params.payload, 'payload')) }
      case 'drain_inbox': return this.store.drainInbox(payload => this.observations(JSON.parse(payload)))
      case 'decrypt_snapshot': return this.decrypt(call.params)
      case 'open_consumer': return this.openConsumer(call.params)
      case 'read_events': return this.store.readEvents(requiredString(call.params.consumerId, 'consumerId'), this.limit(call.params, 100))
      case 'ack_events': return this.store.ack(
        requiredString(call.params.consumerId, 'consumerId'),
        requiredString(call.params.deliveryId, 'deliveryId'),
        requiredString(call.params.nextCursor, 'nextCursor'),
      )
      case 'close_consumer':
        this.store.closeConsumer(requiredString(call.params.consumerId, 'consumerId'))
        return { closed: true }
      case 'prune': return { floor: this.store.prune(requiredNumber(call.params.beforeSeq, 'beforeSeq'), call.params.force === true) }
      default: throw new MessageError('invalid_argument', 'That method is not part of the message stream.')
    }
  }

  private handshake(params: Record<string, unknown>): { protocolVersion: number; capabilities: ReturnType<typeof captureCapabilities> } {
    const version = params.protocolVersion
    if (version !== PROTOCOL_VERSION) throw new MessageError('version_mismatch', 'The message stream protocol version is not supported.')
    return { protocolVersion: PROTOCOL_VERSION, capabilities: captureCapabilities(this.os, this.arch) }
  }

  private connect(params: Record<string, unknown>): { state: string; reason?: string } {
    const platform = requiredPlatform(params.platform)
    const accountId = requiredString(params.accountId, 'accountId')
    this.assertAccount(accountId)
    if (platform !== 'import') {
      const reason = captureCapabilities(this.os, this.arch).find(row => row.platform === platform)?.reason ?? 'unsupported'
      this.store.connectSource({
        sourceId: requiredString(params.sourceId, 'sourceId'), platform, accountId,
        generation: requiredNumber(params.generation, 'generation'), state: 'unsupported', coverage: 'none', consistency: 'none',
      })
      throw new MessageError('unsupported_client', reason)
    }
    return this.store.connectSource({
      sourceId: requiredString(params.sourceId, 'sourceId'), platform, accountId,
      generation: requiredNumber(params.generation, 'generation'), state: 'awaiting_authorization', coverage: 'none', consistency: 'none',
    })
  }

  private revoke(sourceId: string): { state: string } {
    const source = this.store.status().find(row => row.sourceId === sourceId)
    if (source === undefined) throw new MessageError('invalid_argument', 'That source does not exist.')
    this.scope = { ...this.scope, accountIds: this.scope.accountIds.filter(accountId => accountId !== source.accountId) }
    return { state: this.store.setSourceState(sourceId, 'locked') }
  }

  private importArchive(document: string): { inserted: number; duplicates: number } {
    if (document.length > 1_048_576) throw new MessageError('invalid_argument', 'The archive exceeds the size limit.')
    const observations = document.split('\n').flatMap((line, index) => {
      if (line.trim() === '') return []
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        throw new MessageError('decode_failed', `Line ${String(index + 1)} is not JSON.`)
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new MessageError('decode_failed', `Line ${String(index + 1)} is not a record.`)
      }
      const record = parsed as Record<string, unknown>
      if (record.schema_version !== 1) throw new MessageError('version_mismatch', 'The archive schema version is not supported.')
      if (record.scope !== undefined) throw new MessageError('scope_denied', 'An archive record cannot change the authorized scope.')
      return [observationFromRecord(record, index)]
    })
    for (const observation of observations) this.assertAccount(observation.accountId)
    return this.store.ingest(observations)
  }

  private decrypt(params: Record<string, unknown>): { pages: number } {
    const passphrase = requiredString(params.passphrase, 'passphrase')
    const saltHex = requiredString(params.saltHex, 'saltHex')
    const bodyHex = requiredString(params.bodyHex, 'bodyHex')
    const encrypted = Buffer.from(bodyHex, 'hex')
    const salt = Buffer.from(saltHex, 'hex')
    if (encrypted.length < 16 || !encrypted.subarray(0, 16).equals(salt)) {
      throw new MessageError('key_mismatch', 'The snapshot salt does not match the supplied salt.')
    }
    const key = deriveEncKey(Buffer.from(passphrase, 'utf8'), salt)
    const plain = decryptSqlite(encrypted, key)
    return { pages: plain.length / 4096 }
  }

  private context(params: Record<string, unknown>): { items: unknown[] } {
    const anchor = requiredString(params.messageId, 'messageId')
    const message = this.store.getMessage(this.scope, anchor)
    if (message === undefined) throw new MessageError('scope_denied', 'That message is outside the authorized scope.')
    const page = this.store.getMessages(this.scope, { conversationId: message.conversationId, limit: this.limit(params, 20) })
    return { items: page.items }
  }

  private openConsumer(params: Record<string, unknown>): { consumerId: string; generation: number; floor: number } {
    const start = params.start
    if (start !== 'earliest' && start !== 'latest') throw new MessageError('invalid_argument', 'A new consumer must start at earliest or latest.')
    const sourceIds = stringList(params.sourceIds, 'sourceIds')
    const kinds = stringList(params.kinds, 'kinds') as EventKind[]
    return this.store.openConsumer({ name: requiredString(params.consumerName, 'consumerName'), sourceIds, kinds, start })
  }

  private narrow(params: Record<string, unknown>): Scope {
    const requested = params.accountIds === undefined ? this.scope.accountIds : stringList(params.accountIds, 'accountIds')
    for (const accountId of requested) this.assertAccount(accountId)
    const conversations = params.conversationIds === undefined ? this.scope.conversationIds : stringList(params.conversationIds, 'conversationIds')
    if (this.scope.conversationIds !== undefined && conversations !== undefined) {
      for (const conversationId of conversations) {
        if (!this.scope.conversationIds.includes(conversationId)) {
          throw new MessageError('scope_denied', 'That conversation is outside the authorized scope.')
        }
      }
    }
    return { accountIds: requested, ...(conversations === undefined ? {} : { conversationIds: conversations }) }
  }

  private assertAccount(accountId: string): void {
    if (!this.scope.accountIds.includes(accountId)) throw new MessageError('scope_denied', 'That account is outside the authorized scope.')
  }

  private observations(value: unknown): Observation[] {
    if (!Array.isArray(value)) throw new MessageError('invalid_argument', 'observations must be a list.')
    if (value.length > 500) throw new MessageError('rate_limited', 'That batch exceeds the ingest limit.', true)
    return value.map((item, index) => {
      if (typeof item !== 'object' || item === null) throw new MessageError('invalid_argument', `Observation ${String(index)} is not a record.`)
      const observation = observationFromRecord(item as Record<string, unknown>, index)
      if (!this.scope.accountIds.includes(observation.accountId)) {
        throw new MessageError('scope_denied', 'That account is outside the authorized scope.')
      }
      return observation
    })
  }

  private limit(params: Record<string, unknown>, fallback = 50): number {
    if (params.limit === undefined) return fallback
    const limit = requiredNumber(params.limit, 'limit')
    if (limit < 1 || limit > READ_LIMIT_MAX) throw new MessageError('invalid_argument', 'The limit is outside the allowed range.')
    return limit
  }
}

function observationFromRecord(record: Record<string, unknown>, index: number): Observation {
  const platform = requiredPlatform(record.platform)
  const kind = record.kind ?? 'message.created'
  if (kind !== 'message.created' && kind !== 'message.updated' && kind !== 'message.revoked') {
    throw new MessageError('invalid_argument', `Observation ${String(index)} has an unknown kind.`)
  }
  const accountId = requiredString(record.accountId ?? record.account_id, 'accountId')
  const conversationId = requiredString(record.conversationId ?? record.conversation_id, 'conversationId')
  const nativeId = requiredString(record.nativeId ?? record.native_id, 'nativeId')
  const content = requiredString(record.content, 'content')
  return {
    sourceId: requiredString(record.sourceId ?? record.source_id ?? `import:${accountId}`, 'sourceId'),
    platform,
    accountId,
    generation: typeof record.generation === 'number' ? record.generation : 1,
    conversationId,
    nativeId,
    senderId: requiredString(record.senderId ?? record.sender_id, 'senderId'),
    occurredAt: requiredString(record.occurredAt ?? record.occurred_at, 'occurredAt'),
    observedAt: typeof record.observedAt === 'string' ? record.observedAt : new Date(0).toISOString(),
    kind,
    content,
    contentType: typeof record.contentType === 'string' ? record.contentType : 'text',
    locator: typeof record.locator === 'string' ? record.locator : `line:${String(index + 1)}`,
    sourceEventKey: typeof record.sourceEventKey === 'string'
      ? record.sourceEventKey
      : `${kind}:${messageId(platform, accountId, conversationId, nativeId)}:${content}`,
    historical: record.historical === true || platform === 'import',
    consistency: record.consistency === 'best_effort' ? 'best_effort' : 'authenticated',
  }
}

function requiredPlatform(value: unknown): Platform {
  if (value === 'wechat' || value === 'qq' || value === 'import') return value
  throw new MessageError('invalid_argument', 'platform must be wechat, qq, or import.')
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new MessageError('invalid_argument', `${name} is required.`)
  return value
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined
  return requiredString(value, 'value')
}

function requiredNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new MessageError('invalid_argument', `${name} must be an integer.`)
  return value
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new MessageError('invalid_argument', `${name} must be a list of strings.`)
  }
  return value as string[]
}
