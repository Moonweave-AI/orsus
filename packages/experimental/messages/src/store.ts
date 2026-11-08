/**
 * SQLite journal for authorized messages.
 * Collection commits and consumer acknowledgements are separate transactions.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { MessageError, storeFailure } from './errors.ts'
import { messageId, type EventKind, type MessageRow, type Observation, type Platform, type Scope, type SourceState } from './types.ts'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  source_id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL,
  coverage TEXT NOT NULL,
  consistency TEXT NOT NULL,
  writer INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  source_event_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  message_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (source_id, account_id, generation, source_event_key)
);
CREATE TABLE IF NOT EXISTS messages (
  message_id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  native_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL,
  revision INTEGER NOT NULL,
  status TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  historical INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  media_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  state TEXT NOT NULL,
  hash TEXT,
  mime TEXT,
  size INTEGER,
  quality TEXT
);
CREATE TABLE IF NOT EXISTS consumers (
  consumer_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  kinds TEXT NOT NULL,
  source_ids TEXT NOT NULL,
  ack_seq INTEGER NOT NULL,
  generation INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deliveries (
  delivery_id TEXT PRIMARY KEY,
  consumer_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  from_seq INTEGER NOT NULL,
  through_seq INTEGER NOT NULL,
  next_cursor TEXT NOT NULL,
  acked INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  ingress_id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  parse_state TEXT NOT NULL,
  error_code TEXT
);
CREATE TABLE IF NOT EXISTS retention (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  floor_seq INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(message_id UNINDEXED, body, tokenize='trigram');
INSERT OR IGNORE INTO retention (id, floor_seq) VALUES (1, 0);
`

export interface StoredEvent {
  readonly seq: number
  readonly eventId: string
  readonly kind: EventKind
  readonly messageId: string
  readonly accountId: string
  readonly conversationId: string
  readonly revision: number
  readonly occurredAt: string
  readonly observedAt: string
  readonly sourceId: string
}

export interface ReadBatch {
  readonly events: StoredEvent[]
  readonly deliveryId: string
  readonly nextCursor: string
  readonly throughSeq: number
  readonly coverage: 'complete' | 'partial'
}

/** Durable message journal opened on a file or an isolated memory database. */
export class MessageStore {
  /**
   * @param database - open SQLite database owned by this store.
   */
  constructor(private readonly database: DatabaseSync) {}

  /**
   * Open or create a store.
   * @param path - database file, or `:memory:`.
   * @returns an empty or migrated store.
   */
  static open(path: string): MessageStore {
    const database = new DatabaseSync(path)
    database.exec('PRAGMA foreign_keys = ON')
    if (path !== ':memory:') database.exec('PRAGMA journal_mode = WAL')
    database.exec('PRAGMA busy_timeout = 2000')
    database.exec(SCHEMA)
    return new MessageStore(database)
  }

  /** Close the database. */
  close(): void {
    this.database.close()
  }

  /**
   * Register a source or refuse a second writer.
   * @param input - identity and the state to enter.
   * @returns the stored state.
   */
  connectSource(input: {
    sourceId: string
    platform: Platform
    accountId: string
    generation: number
    state: SourceState
    coverage: string
    consistency: 'authenticated' | 'best_effort' | 'none'
  }): { state: SourceState } {
    const existing = this.database.prepare(
      'SELECT state, writer, generation FROM sources WHERE source_id = ?',
    ).get(input.sourceId) as { state: SourceState; writer: number; generation: number } | undefined
    if (existing !== undefined && existing.writer === 1 && existing.state !== 'paused') {
      throw new MessageError('source_busy', 'That source already has a writer.')
    }
    if (existing !== undefined && existing.generation !== input.generation && input.state === 'live') {
      throw new MessageError('history_gap', 'The source generation changed. Reauthorize before marking it live.')
    }
    this.write(() => {
      this.database.prepare(`
        INSERT INTO sources (source_id, platform, account_id, generation, state, coverage, consistency, writer)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(source_id) DO UPDATE SET
          platform = excluded.platform,
          account_id = excluded.account_id,
          generation = excluded.generation,
          state = excluded.state,
          coverage = excluded.coverage,
          consistency = excluded.consistency,
          writer = 1
      `).run(input.sourceId, input.platform, input.accountId, input.generation, input.state, input.coverage, input.consistency)
    })
    return { state: input.state }
  }

  /**
   * Persist observations and their journal rows in one transaction.
   * A failure before commit leaves the previous checkpoint in place.
   * @param rows - observations already limited to an authorized source.
   * @param options - optional crash injection before commit.
   * @returns how many new events were committed.
   */
  ingest(rows: readonly Observation[], options: { failBeforeCommit?: boolean } = {}): { inserted: number; duplicates: number } {
    let inserted = 0
    let duplicates = 0
    this.write(() => {
      for (const row of rows) {
        if (row.content.length > 256 * 1024) throw new MessageError('invalid_argument', 'A message exceeds the size limit.')
        const id = messageId(row.platform, row.accountId, row.conversationId, row.nativeId)
        const known = this.database.prepare(
          'SELECT event_id FROM events WHERE source_id = ? AND account_id = ? AND generation = ? AND source_event_key = ?',
        ).get(row.sourceId, row.accountId, row.generation, row.sourceEventKey) as { event_id: string } | undefined
        if (known !== undefined) {
          duplicates += 1
          continue
        }
        const current = this.database.prepare(
          'SELECT revision, content, status FROM messages WHERE message_id = ?',
        ).get(id) as { revision: number; content: string; status: string } | undefined
        const revision = current === undefined ? 1 : current.revision + 1
        const status = row.kind === 'message.revoked' ? 'revoked' : 'active'
        this.database.prepare(`
          INSERT INTO messages (
            message_id, platform, account_id, conversation_id, native_id, sender_id,
            content, content_type, revision, status, occurred_at, observed_at, historical
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(message_id) DO UPDATE SET
            content = excluded.content,
            content_type = excluded.content_type,
            revision = excluded.revision,
            status = excluded.status,
            observed_at = excluded.observed_at
        `).run(
          id, row.platform, row.accountId, row.conversationId, row.nativeId, row.senderId,
          row.content, row.contentType, revision, status, row.occurredAt, row.observedAt, row.historical === true ? 1 : 0,
        )
        if (status === 'revoked') {
          this.database.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(id)
        } else {
          this.database.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(id)
          this.database.prepare('INSERT INTO messages_fts (message_id, body) VALUES (?, ?)').run(id, row.content)
        }
        const eventId = randomUUID()
        this.database.prepare(`
          INSERT INTO events (
            event_id, source_id, account_id, generation, source_event_key, kind, message_id,
            revision, occurred_at, observed_at, payload
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          eventId, row.sourceId, row.accountId, row.generation, row.sourceEventKey, row.kind, id,
          revision, row.occurredAt, row.observedAt,
          JSON.stringify({ conversationId: row.conversationId, contentType: row.contentType, locator: row.locator }),
        )
        const coverage = row.consistency === 'best_effort' ? 'partial' : 'history'
        const state = row.consistency === 'best_effort' ? 'degraded' : 'live'
        this.database.prepare(`
          INSERT INTO sources (source_id, platform, account_id, generation, state, coverage, consistency, writer)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
          ON CONFLICT(source_id) DO UPDATE SET
            state = excluded.state,
            coverage = excluded.coverage,
            consistency = excluded.consistency,
            generation = excluded.generation
        `).run(row.sourceId, row.platform, row.accountId, row.generation, state, coverage, row.consistency ?? 'authenticated')
        inserted += 1
      }
      if (options.failBeforeCommit === true) throw new MessageError('decode_failed', 'Injected failure before commit.')
    })
    return { inserted, duplicates }
  }

  /**
   * Record a media state transition without blocking text ingest.
   * @param input - media identity and availability.
   * @returns the event id when a new fact was stored.
   */
  ingestMedia(input: {
    sourceId: string
    accountId: string
    generation: number
    messageId: string
    mediaId: string
    state: string
    hash?: string
    mime?: string
    size?: number
    quality?: string
    observedAt: string
  }): { inserted: boolean } {
    const key = `media:${input.mediaId}:${input.state}:${input.hash ?? ''}`
    const known = this.database.prepare(
      'SELECT 1 AS ok FROM events WHERE source_id = ? AND account_id = ? AND generation = ? AND source_event_key = ?',
    ).get(input.sourceId, input.accountId, input.generation, key) as { ok: number } | undefined
    if (known !== undefined) return { inserted: false }
    this.write(() => {
      this.database.prepare(`
        INSERT INTO media (media_id, message_id, state, hash, mime, size, quality)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET state = excluded.state, hash = excluded.hash, mime = excluded.mime,
          size = excluded.size, quality = excluded.quality
      `).run(input.mediaId, input.messageId, input.state, input.hash ?? null, input.mime ?? null, input.size ?? null, input.quality ?? null)
      this.database.prepare(`
        INSERT INTO events (
          event_id, source_id, account_id, generation, source_event_key, kind, message_id,
          revision, occurred_at, observed_at, payload
        ) VALUES (?, ?, ?, ?, ?, 'media.available', ?, 1, ?, ?, ?)
      `).run(randomUUID(), input.sourceId, input.accountId, input.generation, key, input.messageId, input.observedAt, input.observedAt,
        JSON.stringify({ mediaId: input.mediaId, state: input.state, quality: input.quality ?? null }))
    })
    return { inserted: true }
  }

  /**
   * Accept an unreplayable payload into the inbox before parsing it.
   * @param sourceId - source that produced the payload.
   * @param payload - raw JSON text.
   * @returns the inbox id.
   */
  acceptRaw(sourceId: string, payload: string): number {
    if (payload.length > 256 * 1024) throw new MessageError('invalid_argument', 'The raw payload exceeds the size limit.')
    const result = this.database.prepare(
      'INSERT INTO inbox (source_id, payload, parse_state) VALUES (?, ?, ?)',
    ).run(sourceId, payload, 'pending')
    return Number(result.lastInsertRowid)
  }

  /**
   * Parse pending inbox rows. Failures are quarantined and do not move a checkpoint.
   * @param parse - turns one payload into observations, or throws MessageError.
   * @returns counts.
   */
  drainInbox(parse: (payload: string) => Observation[]): { parsed: number; quarantined: number } {
    const pending = this.database.prepare(
      'SELECT ingress_id, payload FROM inbox WHERE parse_state = ? ORDER BY ingress_id',
    ).all('pending') as { ingress_id: number; payload: string }[]
    let parsed = 0
    let quarantined = 0
    for (const row of pending) {
      try {
        const observations = parse(row.payload)
        this.ingest(observations)
        this.database.prepare('UPDATE inbox SET parse_state = ? WHERE ingress_id = ?').run('parsed', row.ingress_id)
        parsed += 1
      } catch (error) {
        const code = error instanceof MessageError ? error.code : 'decode_failed'
        this.database.prepare('UPDATE inbox SET parse_state = ?, error_code = ? WHERE ingress_id = ?').run('quarantine', code, row.ingress_id)
        quarantined += 1
      }
    }
    return { parsed, quarantined }
  }

  /**
   * List conversations visible to a scope.
   * @param scope - authorized accounts and optional conversations.
   * @param limit - maximum rows.
   * @returns conversation ids in stable order.
   */
  listConversations(scope: Scope, limit: number): { conversationId: string; accountId: string }[] {
    const rows = this.scopedMessages(scope)
    const seen = new Set<string>()
    const items: { conversationId: string; accountId: string }[] = []
    for (const row of rows) {
      const key = `${row.accountId}\u0000${row.conversationId}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ conversationId: row.conversationId, accountId: row.accountId })
      if (items.length >= limit) break
    }
    return items
  }

  /**
   * Read messages in keyset order.
   * @param scope - authorized scope.
   * @param options - conversation, time bounds, and the previous page's last id.
   * @returns a page and whether the scan budget stopped early.
   */
  getMessages(scope: Scope, options: {
    conversationId?: string | undefined
    after?: string | undefined
    before?: string | undefined
    afterMessageId?: string | undefined
    order?: 'asc' | 'desc' | undefined
    cursor?: string | undefined
    query?: string | undefined
    limit: number
  }): { items: MessageRow[]; truncated: boolean; hasMore: boolean; nextCursor: string | null; order: 'asc' | 'desc'; coverage: { complete: false; scope: 'captured_records'; absenceMeans: 'not_observed' } } {
    const order = options.order ?? 'asc'
    const fingerprint = createHash('sha256').update(JSON.stringify([scope, options.conversationId, options.query, order, options.after, options.before])).digest('hex')
    let anchor: MessageRow | undefined
    if (options.cursor !== undefined) {
      let cursor: unknown
      try { cursor = JSON.parse(options.cursor) }
      catch { throw new MessageError('invalid_argument', 'Invalid message cursor.') }
      if (typeof cursor !== 'object' || cursor === null || !('query' in cursor) || cursor.query !== fingerprint || !('id' in cursor) || typeof cursor.id !== 'string') throw new MessageError('scope_denied', 'The cursor belongs to another query.')
      anchor = this.getMessage(scope, cursor.id)
      if (anchor === undefined) throw new MessageError('scope_denied', 'The cursor is no longer in the authorized scope.')
    } else if (options.afterMessageId !== undefined) {
      anchor = this.getMessage(scope, options.afterMessageId)
      if (anchor === undefined) throw new MessageError('scope_denied', 'The cursor is outside the authorized scope.')
    }
    const items = this.scopedMessages(scope).filter((row) => {
      if (options.conversationId !== undefined && row.conversationId !== options.conversationId) return false
      if (options.after !== undefined && Date.parse(row.occurredAt) < Date.parse(options.after)) return false
      if (options.before !== undefined && Date.parse(row.occurredAt) > Date.parse(options.before)) return false
      if (options.query !== undefined && !row.content.includes(options.query)) return false
      if (anchor !== undefined) {
        const difference = Date.parse(row.occurredAt) - Date.parse(anchor.occurredAt)
        const idOrder = row.messageId < anchor.messageId ? -1 : row.messageId > anchor.messageId ? 1 : 0
        const comparison = difference === 0 ? idOrder : difference
        if (order === 'asc' ? comparison <= 0 : comparison >= 0) return false
      }
      return row.status === 'active'
    }).sort((a, b) => {
      const time = Date.parse(a.occurredAt) - Date.parse(b.occurredAt)
      const comparison = time === 0 ? (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0) : time
      return order === 'asc' ? comparison : -comparison
    })
    const page = items.slice(0, options.limit)
    const hasMore = items.length > options.limit
    const last = page.at(-1)
    const nextCursor = hasMore && last !== undefined ? JSON.stringify({ query: fingerprint, id: last.messageId }) : null
    return { items: page, truncated: hasMore, hasMore, nextCursor, order, coverage: { complete: false, scope: 'captured_records', absenceMeans: 'not_observed' } }
  }

  /**
   * Search active message text.
   * Three or more characters use FTS5 trigram. Shorter queries scan the authorized scope with instr.
   * @param scope - authorized scope.
   * @param query - the literal text to find.
   * @param limit - maximum hits.
   * @returns matching messages.
   */
  search(scope: Scope, query: string, limit: number): { items: MessageRow[]; truncated: boolean } {
    if (query.length === 0) throw new MessageError('invalid_argument', 'A search query is required.')
    if (query.length > 200) throw new MessageError('invalid_argument', 'The search query is too long.')
    const allowed = new Set(this.scopedMessages(scope).filter(row => row.status === 'active').map(row => row.messageId))
    if (query.length < 3) {
      const hits = this.scopedMessages(scope).filter(row => row.status === 'active' && row.content.includes(query))
      return { items: hits.slice(0, limit), truncated: hits.length > limit }
    }
    const match = `"${query.replaceAll('"', '""')}"`
    const found = this.database.prepare(
      'SELECT message_id FROM messages_fts WHERE messages_fts MATCH ? LIMIT ?',
    ).all(match, limit + 1) as { message_id: string }[]
    const items = found.flatMap((row) => {
      if (!allowed.has(row.message_id)) return []
      const message = this.message(row.message_id)
      return message === undefined || message.status !== 'active' ? [] : [message]
    })
    return { items: items.slice(0, limit), truncated: found.length > limit }
  }

  /**
   * Read one message when it is inside the scope.
   * @param scope - authorized scope.
   * @param messageIdValue - the stream message id.
   * @returns the message, or undefined when it is absent or unauthorized.
   */
  getMessage(scope: Scope, messageIdValue: string): MessageRow | undefined {
    const row = this.message(messageIdValue)
    if (row === undefined || !this.inScope(scope, row.accountId, row.conversationId)) return undefined
    return row
  }

  /**
   * Read a stored media record without accepting a filesystem path.
   * @param scope - authorized scope.
   * @param mediaId - id assigned by ingest.
   * @returns the media row.
   */
  getMedia(scope: Scope, mediaId: string): {
    mediaId: string
    messageId: string
    state: string
    hash: string | null
    quality: string | null
  } {
    const row = this.database.prepare(
      'SELECT media_id, message_id, state, hash, quality FROM media WHERE media_id = ?',
    ).get(mediaId) as { media_id: string; message_id: string; state: string; hash: string | null; quality: string | null } | undefined
    if (row === undefined) throw new MessageError('media_unavailable', 'That media record does not exist.')
    const message = this.getMessage(scope, row.message_id)
    if (message === undefined) throw new MessageError('scope_denied', 'That media is outside the authorized scope.')
    if (row.state !== 'available') throw new MessageError('media_unavailable', 'That media is not available.', true)
    return { mediaId: row.media_id, messageId: row.message_id, state: row.state, hash: row.hash, quality: row.quality }
  }

  /**
   * Open a consumer. earliest starts at the retention floor. latest starts at the current end.
   * @param input - consumer name, sources, and start position.
   * @returns the new consumer.
   */
  openConsumer(input: { name: string; sourceIds: readonly string[]; kinds: readonly EventKind[]; start: 'earliest' | 'latest' }): {
    consumerId: string
    generation: number
    floor: number
  } {
    const floor = this.floor()
    const end = this.maxSeq()
    const ack = input.start === 'latest' ? end : floor
    const consumerId = randomUUID()
    this.database.prepare(`
      INSERT INTO consumers (consumer_id, name, scope_hash, kinds, source_ids, ack_seq, generation)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(consumerId, input.name, input.sourceIds.slice().sort().join(','), input.kinds.slice().sort().join(','),
      JSON.stringify(input.sourceIds), ack)
    return { consumerId, generation: 1, floor }
  }

  /**
   * Read the next batch after the consumer's acknowledgement.
   * The receipt covers scanned events that the filter excluded, so an empty match can still move forward.
   * @param consumerId - an open consumer.
   * @param limit - maximum matched events.
   * @returns the batch and its acknowledgement token.
   */
  readEvents(consumerId: string, limit: number): ReadBatch {
    const consumer = this.consumer(consumerId)
    const floor = this.floor()
    if (consumer.ack_seq < floor) {
      throw new MessageError('cursor_expired', 'This consumer is behind the retained history.')
    }
    const sourceIds = JSON.parse(consumer.source_ids) as string[]
    const kinds = new Set(consumer.kinds.split(','))
    const rows = this.database.prepare(
      'SELECT seq, event_id, kind, message_id, account_id, revision, occurred_at, observed_at, source_id, payload FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
    ).all(consumer.ack_seq, Math.max(limit, 1) * 5) as EventSql[]
    const matched: StoredEvent[] = []
    let through = consumer.ack_seq
    for (const row of rows) {
      through = row.seq
      if (!sourceIds.includes(row.source_id) || !kinds.has(row.kind)) continue
      const payload = JSON.parse(row.payload) as { conversationId?: string }
      matched.push({
        seq: row.seq,
        eventId: row.event_id,
        kind: row.kind as EventKind,
        messageId: row.message_id,
        accountId: row.account_id,
        conversationId: payload.conversationId ?? '',
        revision: row.revision,
        occurredAt: row.occurred_at,
        observedAt: row.observed_at,
        sourceId: row.source_id,
      })
      if (matched.length >= limit) break
    }
    const deliveryId = randomBytes(16).toString('hex')
    const nextCursor = randomBytes(16).toString('hex')
    this.database.prepare(`
      INSERT INTO deliveries (delivery_id, consumer_id, generation, from_seq, through_seq, next_cursor, acked)
      VALUES (?, ?, ?, ?, ?, ?, 0)
    `).run(deliveryId, consumerId, consumer.generation, consumer.ack_seq, through, nextCursor)
    const source = this.database.prepare('SELECT coverage FROM sources WHERE source_id = ?').get(sourceIds[0] ?? '') as { coverage: string } | undefined
    return {
      events: matched,
      deliveryId,
      nextCursor,
      throughSeq: through,
      coverage: source?.coverage === 'partial' ? 'partial' : 'complete',
    }
  }

  /**
   * Acknowledge a delivery. Repeating the same token is a no-op. Other tokens are rejected.
   * @param consumerId - the consumer that received the batch.
   * @param deliveryId - the server-issued delivery.
   * @param nextCursor - the cursor returned with that delivery.
   * @returns whether this call was the first acknowledgement.
   */
  ack(consumerId: string, deliveryId: string, nextCursor: string): { alreadyAcked: boolean; ackSeq: number } {
    const delivery = this.database.prepare(
      'SELECT consumer_id, generation, through_seq, next_cursor, acked FROM deliveries WHERE delivery_id = ?',
    ).get(deliveryId) as { consumer_id: string; generation: number; through_seq: number; next_cursor: string; acked: number } | undefined
    if (delivery === undefined || delivery.consumer_id !== consumerId || delivery.next_cursor !== nextCursor) {
      throw new MessageError('stale_delivery', 'That acknowledgement does not match a delivery for this consumer.')
    }
    const consumer = this.consumer(consumerId)
    if (delivery.generation !== consumer.generation) {
      throw new MessageError('stale_delivery', 'That acknowledgement belongs to an older consumer generation.')
    }
    if (delivery.acked === 1) return { alreadyAcked: true, ackSeq: consumer.ack_seq }
    if (delivery.through_seq < consumer.ack_seq) {
      throw new MessageError('stale_delivery', 'That acknowledgement would move the consumer backward.')
    }
    this.write(() => {
      this.database.prepare('UPDATE consumers SET ack_seq = ? WHERE consumer_id = ?').run(delivery.through_seq, consumerId)
      this.database.prepare('UPDATE deliveries SET acked = 1 WHERE delivery_id = ?').run(deliveryId)
    })
    return { alreadyAcked: false, ackSeq: delivery.through_seq }
  }

  /**
   * Close a consumer without deleting messages or moving another consumer.
   * @param consumerId - the consumer to close.
   */
  closeConsumer(consumerId: string): void {
    this.consumer(consumerId)
    this.database.prepare('DELETE FROM consumers WHERE consumer_id = ?').run(consumerId)
  }

  /**
   * Delete journal rows that every remaining consumer has passed, or force a privacy floor.
   * @param beforeSeq - requested floor.
   * @param force - when true, consumers behind the floor must reauthorize their cursor.
   * @returns the floor that was stored.
   */
  prune(beforeSeq: number, force = false): number {
    const acks = this.database.prepare('SELECT ack_seq FROM consumers').all() as { ack_seq: number }[]
    const minAck = acks.length === 0 ? beforeSeq : Math.min(...acks.map(row => row.ack_seq))
    const floor = force ? beforeSeq : Math.min(beforeSeq, minAck)
    this.write(() => {
      this.database.prepare('DELETE FROM events WHERE seq <= ? AND seq > ?').run(floor, this.floor())
      this.database.prepare('UPDATE retention SET floor_seq = ? WHERE id = 1').run(Math.max(floor, this.floor()))
    })
    return this.floor()
  }

  /**
   * Summarize sources.
   * @returns one row per source.
   */
  status(): { sourceId: string; platform: string; accountId: string; state: string; coverage: string; consistency: string }[] {
    return (this.database.prepare(
      'SELECT source_id, platform, account_id, state, coverage, consistency FROM sources ORDER BY source_id',
    ).all() as { source_id: string; platform: string; account_id: string; state: string; coverage: string; consistency: string }[])
      .map(row => ({
        sourceId: row.source_id,
        platform: row.platform,
        accountId: row.account_id,
        state: row.state,
        coverage: row.coverage,
        consistency: row.consistency,
      }))
  }

  /**
   * Change a source state. Pausing and revoking release the writer.
   * @param sourceId - the source to update.
   * @param state - the next state.
   * @returns the stored state.
   */
  setSourceState(sourceId: string, state: SourceState): SourceState {
    const existing = this.database.prepare('SELECT source_id FROM sources WHERE source_id = ?').get(sourceId)
    if (existing === undefined) throw new MessageError('invalid_argument', 'That source does not exist.')
    const writer = state === 'paused' || state === 'locked' || state === 'reauthorization_required' ? 0 : 1
    this.database.prepare('UPDATE sources SET state = ?, writer = ? WHERE source_id = ?').run(state, writer, sourceId)
    return state
  }

  /** Highest committed journal sequence. */
  maxSeq(): number {
    const row = this.database.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get() as { seq: number }
    return row.seq
  }

  private floor(): number {
    const row = this.database.prepare('SELECT floor_seq FROM retention WHERE id = 1').get() as { floor_seq: number }
    return row.floor_seq
  }

  private consumer(consumerId: string): { ack_seq: number; generation: number; kinds: string; source_ids: string } {
    const row = this.database.prepare(
      'SELECT ack_seq, generation, kinds, source_ids FROM consumers WHERE consumer_id = ?',
    ).get(consumerId) as { ack_seq: number; generation: number; kinds: string; source_ids: string } | undefined
    if (row === undefined) throw new MessageError('invalid_argument', 'That consumer does not exist.')
    return row
  }

  private message(messageIdValue: string): MessageRow | undefined {
    const row = this.database.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageIdValue) as MessageSql | undefined
    return row === undefined ? undefined : toMessage(row)
  }

  private scopedMessages(scope: Scope): MessageRow[] {
    const rows = this.database.prepare('SELECT * FROM messages ORDER BY occurred_at, message_id').all() as MessageSql[]
    return rows.map(toMessage).filter(row => this.inScope(scope, row.accountId, row.conversationId))
  }

  private inScope(scope: Scope, accountId: string, conversationId: string): boolean {
    if (!scope.accountIds.includes(accountId)) return false
    return scope.conversationIds === undefined || scope.conversationIds.includes(conversationId)
  }

  private write(work: () => void): void {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      if (error instanceof MessageError) throw error
      throw storeFailure(error)
    }
  }
}

interface MessageSql extends Record<string, SQLOutputValue> {
  message_id: string
  platform: Platform
  account_id: string
  conversation_id: string
  native_id: string
  sender_id: string
  content: string
  content_type: string
  revision: number
  status: 'active' | 'revoked'
  occurred_at: string
  observed_at: string
  historical: number
}

interface EventSql extends Record<string, SQLOutputValue> {
  seq: number
  event_id: string
  kind: string
  message_id: string
  account_id: string
  revision: number
  occurred_at: string
  observed_at: string
  source_id: string
  payload: string
}

function toMessage(row: MessageSql): MessageRow {
  return {
    messageId: row.message_id,
    platform: row.platform,
    accountId: row.account_id,
    conversationId: row.conversation_id,
    nativeId: row.native_id,
    senderId: row.sender_id,
    content: row.content,
    contentType: row.content_type,
    revision: row.revision,
    status: row.status,
    occurredAt: row.occurred_at,
    observedAt: row.observed_at,
    historical: row.historical === 1,
  }
}
