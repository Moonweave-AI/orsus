import { createServer, type AddressInfo, type Socket } from 'node:net'
import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues } from '@moonweaveai/orsus-experimental-integrations/types'
import type { ClientConfig } from 'pg'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import {
  createPostgresqlApp, postgresql, type PostgresClient, type PostgresClientFactory, type PostgresQueryRequest, type PostgresQueryResponse,
} from '../src/apps/postgresql.ts'
import { appContext, run, runLimited } from './support/app-server.ts'

const PASSWORD = 'pg-secret-password-42'

interface RecordedSession {
  readonly config: ClientConfig
  readonly queries: PostgresQueryRequest[]
  ended: boolean
  destroyed: boolean
}

function fakePg(
  handler: (query: PostgresQueryRequest, config: ClientConfig) => PostgresQueryResponse | Promise<PostgresQueryResponse>,
  options: { readonly connectError?: Error } = {},
): { readonly factory: PostgresClientFactory; readonly sessions: RecordedSession[] } {
  const sessions: RecordedSession[] = []
  const factory: PostgresClientFactory = (config): PostgresClient => {
    const record: RecordedSession = { config, queries: [], ended: false, destroyed: false }
    sessions.push(record)
    return {
      async connect() {
        if (options.connectError !== undefined) throw options.connectError
      },
      async query(request) {
        record.queries.push(request)
        if (request.text === 'BEGIN TRANSACTION READ ONLY' || request.text === 'ROLLBACK') {
          return { rows: [] }
        }
        if (request.text.includes("set_config('statement_timeout'")) {
          const rawTimeout = request.values?.[0]
          return { rows: [{ set_config: typeof rawTimeout === 'string' ? rawTimeout : '' }] }
        }
        return handler(request, config)
      },
      async end() {
        record.ended = true
      },
      destroy() {
        record.destroyed = true
      },
    }
  }
  return { factory, sessions }
}

async function listenTcp(onSocket: (socket: Socket) => void): Promise<{ readonly port: number; readonly sockets: Set<Socket> }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {
      // Ignore peer reset errors when the client destroys the socket on abort.
    })
    socket.on('close', () => { sockets.delete(socket) })
    onSocket(socket)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  return { port: (server.address() as AddressInfo).port, sockets }
}

function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function creds(overrides: Partial<AuthValues> = {}): AuthValues {
  return {
    host: 'db.internal',
    port: '5432',
    database: 'analytics',
    user: 'analyst',
    password: PASSWORD,
    tls: 'verify-full',
    ...overrides,
  }
}

describe('postgresql', () => {
  it('satisfies the app definition contract and omits secrets from its displayed address', () => {
    expect(postgresql.id).toBe('postgresql')
    expect(postgresql.server.kind).toBe('fields')
    if (postgresql.server.kind === 'fields') {
      const address = postgresql.server.address(creds())
      expect(address).toBe('db.internal:5432/analytics')
      expect(address).not.toContain(PASSWORD)
    }
    expect(postgresql.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of postgresql.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      expect(op.effect).toBe('read')
    }
  })

  it('checks sign-in, maps TLS modes, and refuses wrong credentials without leaking the password', async () => {
    const db = fakePg((query) => {
      if (query.text.includes('current_user')) {
        return { rows: [{ account: 'analyst', database: 'analytics', version: '17.2' }] }
      }
      return { rows: [] }
    })
    const app = createPostgresqlApp(db.factory)
    const context = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds() })
    await expect(app.check(context)).resolves.toEqual({
      account: 'analyst',
      version: '17.2',
      detail: { en: 'Database analytics', zh: '数据库 analytics' },
    })
    expect(db.sessions[0]?.config.ssl).toEqual({ rejectUnauthorized: true })
    expect(db.sessions[0]?.config.query_timeout).toBeGreaterThan(0)
    expect(db.sessions[0]?.ended).toBe(true)

    const requireCtx = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds({ tls: 'require' }) })
    await app.check(requireCtx)
    expect(db.sessions[1]?.config.ssl).toEqual({ rejectUnauthorized: false })

    const disableCtx = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds({ host: '127.0.0.1', tls: 'disable' }) })
    await app.check(disableCtx)
    expect(db.sessions[2]?.config.ssl).toBe(false)

    const remotePlainCtx = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds({ host: 'db.internal', tls: 'disable' }) })
    await expect(app.check(remotePlainCtx)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    const badTlsCtx = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds({ tls: 'prefer' }) })
    await expect(app.check(badTlsCtx)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    const denied = fakePg(() => ({ rows: [] }), { connectError: pgError('28P01', `password authentication failed for ${PASSWORD}`) })
    const deniedApp = createPostgresqlApp(denied.factory)
    await expect(deniedApp.check(appContext(deniedApp, { baseUrl: 'http://127.0.0.1', values: creds() }))).rejects.toSatisfy((error: unknown) => {
      const err = error as { readonly problem?: string; readonly status?: number; readonly message?: string }
      return err.problem === 'signed-out' && err.status === 401 && !(err.message ?? '').includes(PASSWORD)
    })
  })

  it('lists schemas and tables with maxItems and more, describes a table, and reports 404 when missing', async () => {
    const db = fakePg((query) => {
      if (query.text.includes('information_schema.schemata')) {
        return {
          rows: [
            { schema_name: 'analytics', schema_owner: 'owner' },
            { schema_name: 'public', schema_owner: 'postgres' },
            { schema_name: 'staging', schema_owner: 'owner' },
          ],
        }
      }
      if (query.text.includes('information_schema.tables')) {
        return {
          rows: [
            { table_schema: 'public', table_name: 'events', table_type: 'BASE TABLE' },
            { table_schema: 'public', table_name: 'orders', table_type: 'BASE TABLE' },
            { table_schema: 'public', table_name: 'users', table_type: 'BASE TABLE' },
          ],
        }
      }
      if (query.text.includes('information_schema.columns')) {
        if (query.values?.[1] === 'missing') return { rows: [] }
        return {
          rows: [
            { column_name: 'id', data_type: 'bigint', udt_name: 'int8', is_nullable: 'NO', column_default: null, character_maximum_length: null },
            {
              column_name: 'email', data_type: 'character varying', udt_name: 'varchar',
              is_nullable: 'YES', column_default: null, character_maximum_length: 255,
            },
          ],
        }
      }
      if (query.text.includes('pg_catalog.pg_constraint')) {
        return { rows: [{ constraint_name: 'users_pkey', constraint_type: 'PRIMARY KEY', column_name: 'id' }] }
      }
      if (query.text.includes('pg_catalog.pg_indexes')) {
        return { rows: [{ indexname: 'users_pkey', indexdef: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)' }] }
      }
      return { rows: [] }
    })
    const app = createPostgresqlApp(db.factory)
    const context = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds(), maxItems: 2 })

    const schemas = await run(app, 'schemas.list', {}, context)
    expect(schemas.more).toBe(true)
    expect(schemas.data).toEqual([
      { schema: 'analytics', owner: 'owner' },
      { schema: 'public', owner: 'postgres' },
    ])

    const tables = await run(app, 'tables.list', { schema: 'public', search: 'e' }, context)
    expect(tables.more).toBe(true)
    expect(tables.data).toEqual([
      { schema: 'public', table: 'events', type: 'BASE TABLE' },
      { schema: 'public', table: 'orders', type: 'BASE TABLE' },
    ])

    const described = await run(app, 'tables.describe', { schema: 'public', table: 'users' }, context)
    expect(described.data).toMatchObject({
      schema: 'public',
      table: 'users',
      columns: [
        { name: 'id', type: 'bigint', nullable: false },
        { name: 'email', type: 'character varying', nullable: true, maxLength: 255 },
      ],
      constraints: [{ name: 'users_pkey', type: 'PRIMARY KEY', column: 'id' }],
      indexes: [{ name: 'users_pkey' }],
    })

    await expect(run(app, 'tables.describe', { schema: 'public', table: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('samples a table and runs one SELECT in a READ ONLY transaction with timeout, wrapping LIMIT, and extended protocol', async () => {
    const db = fakePg((query) => {
      if (query.text.includes('information_schema.tables')) {
        if (query.values?.[1] === 'missing') return { rows: [] }
        return { rows: [{ table_schema: 'public', table_name: 'orders', table_type: 'BASE TABLE' }] }
      }
      if (query.text.startsWith('SELECT * FROM "public"."orders" LIMIT $1')) {
        return {
          fields: [{ name: 'id' }, { name: 'created_at' }],
          rows: [
            { id: 1, created_at: new Date('2026-12-24T00:00:00Z') },
            { id: 2, created_at: new Date('2026-12-24T01:00:00Z') },
            { id: 3, created_at: new Date('2026-12-24T02:00:00Z') },
          ],
        }
      }
      if (query.text.includes('AS _orsus_query LIMIT $2')) {
        return {
          fields: [{ name: 'id' }, { name: 'status' }],
          rows: [
            { id: 10, status: 'paid' },
            { id: 11, status: 'paid' },
            { id: 12, status: 'paid' },
          ],
        }
      }
      return { rows: [] }
    })
    const app = createPostgresqlApp(db.factory)
    const context = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds(), maxItems: 2 })

    const sampled = await run(app, 'tables.sample', { schema: 'public', table: 'orders', limit: 2 }, context)
    expect(sampled.more).toBe(true)
    expect(sampled.data).toEqual({
      schema: 'public',
      table: 'orders',
      columns: ['id', 'created_at'],
      rowCount: 2,
      rows: [
        { id: 1, created_at: '2026-12-24T00:00:00.000Z' },
        { id: 2, created_at: '2026-12-24T01:00:00.000Z' },
      ],
    })
    await expect(run(app, 'tables.sample', { schema: 'public', table: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })

    const selected = await run(app, 'query.select', {
      sql: "SELECT id, status FROM orders WHERE status = $1 AND note <> ';';",
      params: ['paid'],
      limit: 2,
      timeoutMs: 5_000,
    }, context)
    expect(selected.more).toBe(true)
    expect(selected.data).toEqual({
      columns: ['id', 'status'],
      rowCount: 2,
      rows: [
        { id: 10, status: 'paid' },
        { id: 11, status: 'paid' },
      ],
    })

    const selectSession = db.sessions.at(-1)
    expect(selectSession?.queries).toEqual([
      { text: 'BEGIN TRANSACTION READ ONLY' },
      { text: "SELECT set_config('statement_timeout', $1, true)", values: ['5000'] },
      {
        text: "SELECT * FROM (\nSELECT id, status FROM orders WHERE status = $1 AND note <> ';'\n) AS _orsus_query LIMIT $2",
        values: ['paid', 3],
      },
      { text: 'ROLLBACK' },
    ])
    expect(selectSession?.ended).toBe(true)

    await run(app, 'query.select', {
      sql: 'SELECT id, status FROM orders WHERE status = $1 -- trailing comment',
      params: ['paid'],
      limit: 2,
    }, context)
    expect(db.sessions.at(-1)?.queries[2]?.text).toBe(
      'SELECT * FROM (\nSELECT id, status FROM orders WHERE status = $1 -- trailing comment\n) AS _orsus_query LIMIT $2',
    )
  })

  it('rejects non-SELECT statements, multi-statement SQL, timeouts, server-side write/TLS refusals, and malformed catalog rows', async () => {
    const db = fakePg((query) => {
      if (query.text.includes('information_schema.schemata')) {
        return { rows: [{ schema_name: 42 }] }
      }
      if (query.text.includes('DELETE FROM')) {
        throw pgError('0A000', 'WITH clause containing a data-modifying statement must be at the top level')
      }
      if (query.text.includes('lo_create')) {
        throw pgError('25006', 'cannot execute lo_create() in a read-only transaction')
      }
      if (query.text.includes('transaction_read_only')) {
        throw pgError('25001', 'transaction read-write mode must be set before any query')
      }
      if (query.text.includes('no_such_table')) {
        throw pgError('42P01', 'relation "public.no_such_table" does not exist')
      }
      throw pgError('57014', 'canceling statement due to statement timeout')
    })
    const app = createPostgresqlApp(db.factory)
    const context = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds() })

    await expect(run(app, 'query.select', { sql: 'DELETE FROM users' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_INVALID_INPUT',
    })
    await expect(run(app, 'query.select', { sql: 'SELECT 1; SELECT 2' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_INVALID_INPUT',
    })
    await expect(run(app, 'query.select', { sql: 'WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    await expect(run(app, 'query.select', { sql: 'SELECT lo_create(0)' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'forbidden',
      status: 403,
    })
    await expect(run(app, 'query.select', { sql: "SELECT set_config('transaction_read_only', 'off', true)" }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    await expect(run(app, 'query.select', { sql: 'SELECT * FROM public.no_such_table' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
    await expect(run(app, 'query.select', { sql: 'SELECT pg_sleep(60)' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    await expect(run(app, 'schemas.list', {}, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
    })

    const noSsl = fakePg(() => ({ rows: [] }), { connectError: new Error('The server does not support SSL connections') })
    const noSslApp = createPostgresqlApp(noSsl.factory)
    await expect(noSslApp.check(appContext(noSslApp, { baseUrl: 'http://127.0.0.1', values: creds() }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })

    const missingDb = fakePg(() => ({ rows: [] }), { connectError: pgError('3D000', 'database "missing" does not exist') })
    const missingDbApp = createPostgresqlApp(missingDb.factory)
    await expect(missingDbApp.check(appContext(missingDbApp, { baseUrl: 'http://127.0.0.1', values: creds() }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
  })

  it('matches presentation views, result fields, and schema scope against real query answers', async () => {
    const db = fakePg((query) => {
      if (query.text.includes('information_schema.schemata')) {
        return { rows: [{ schema_name: 'public', schema_owner: 'postgres' }] }
      }
      if (query.text.includes('information_schema.tables')) {
        return { rows: [{ table_schema: 'public', table_name: 'orders', table_type: 'BASE TABLE' }] }
      }
      if (query.text.includes('information_schema.columns')) {
        return {
          rows: [{ column_name: 'id', data_type: 'bigint', udt_name: 'int8', is_nullable: 'NO', column_default: null, character_maximum_length: null }],
        }
      }
      if (query.text.includes('pg_catalog.pg_constraint')) return { rows: [] }
      if (query.text.includes('pg_catalog.pg_indexes')) return { rows: [] }
      if (query.text.startsWith('SELECT * FROM "public"."orders"')) {
        return { fields: [{ name: 'id' }], rows: [{ id: 1 }] }
      }
      if (query.text.includes('AS _orsus_query')) {
        return { fields: [{ name: 'total' }], rows: [{ total: 42 }] }
      }
      return { rows: [] }
    })
    const app = createPostgresqlApp(db.factory)
    const context = appContext(app, { baseUrl: 'http://127.0.0.1', values: creds() })
    const presentation = app.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#4169e1')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? []), ...(view.group === undefined ? [] : [view.group])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(app, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'schemas.list': {},
      'tables.list': {},
      'tables.describe': { schema: 'public', table: 'orders' },
      'tables.sample': { schema: 'public', table: 'orders' },
      'query.select': { sql: 'SELECT 42 AS total' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(app, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'schemas.list', value: 'schema', parameter: 'schema' })
  })

  it('aborts promptly and closes the socket when a PostgreSQL server stalls after startup', async () => {
    const { promise: queryArrived, resolve: markQueryArrived } = Promise.withResolvers<undefined>()
    const { promise: socketClosed, resolve: markSocketClosed } = Promise.withResolvers<undefined>()
    const stalled = await listenTcp((socket) => {
      let greeted = false
      socket.on('close', () => { markSocketClosed(undefined) })
      socket.on('data', () => {
        if (!greeted) {
          greeted = true
          // PostgreSQL wire frames: AuthenticationOk ('R', 0) followed by ReadyForQuery ('Z', 'I').
          const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00])
          const ready = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49])
          socket.write(Buffer.concat([authOk, ready]))
        } else {
          markQueryArrived(undefined)
        }
      })
    })

    const abort = new AbortController()
    const context = appContext(postgresql, {
      baseUrl: `127.0.0.1:${stalled.port}/db`,
      values: creds({ host: '127.0.0.1', port: String(stalled.port), database: 'db', tls: 'disable' }),
      signal: abort.signal,
    })
    const checkPromise = postgresql.check(context)
    await queryArrived
    abort.abort()

    const outcome = await Promise.race([
      checkPromise.then(() => ({ kind: 'resolved' as const }), (error: unknown) => ({ kind: 'rejected' as const, error })),
      new Promise<{ readonly kind: 'hung' }>(resolve => setTimeout(() => { resolve({ kind: 'hung' }) }, 1_000)),
    ])
    expect(outcome.kind).toBe('rejected')
    if (outcome.kind === 'rejected') {
      expect(outcome.error).toMatchObject({ code: 'INTEGRATION_CANCELLED' })
    }
    await socketClosed
  })

  it('handles unexpected socket drops and client query read timeouts cleanly', async () => {
    const dropping = await listenTcp((socket) => {
      let greeted = false
      socket.on('data', () => {
        if (!greeted) {
          greeted = true
          const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00])
          const ready = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49])
          socket.write(Buffer.concat([authOk, ready]))
        } else {
          socket.destroy()
        }
      })
    })
    const dropContext = appContext(postgresql, {
      baseUrl: `127.0.0.1:${dropping.port}/db`,
      values: creds({ host: '127.0.0.1', port: String(dropping.port), database: 'db', tls: 'disable' }),
    })
    await expect(postgresql.check(dropContext)).rejects.toMatchObject({ code: 'INTEGRATION_FAILED' })

    const timedOut = fakePg(() => {
      throw new Error('Query read timeout')
    })
    const timedOutApp = createPostgresqlApp(timedOut.factory)
    const timedOutCtx = appContext(timedOutApp, { baseUrl: 'http://127.0.0.1', values: creds() })
    await expect(run(timedOutApp, 'schemas.list', {}, timedOutCtx)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    expect(timedOut.sessions[0]?.destroyed).toBe(true)
    expect(timedOut.sessions[0]?.queries.some(q => q.text === 'ROLLBACK')).toBe(false)
  })

  it('blocks cloud metadata, link-local, DNS-resolved metadata, and remote cleartext hosts before connecting', async () => {
    const connectedHosts: (string | undefined)[] = []
    const recordingFactory: PostgresClientFactory = (cfg) => {
      connectedHosts.push(cfg.host)
      return {
        connect: async () => {},
        query: async () => ({ rows: [{ account: 'ro', database: 'app', version: '17.0' }] }),
        end: async () => {},
      }
    }
    const app = createPostgresqlApp(recordingFactory)
    const blockedHosts = [
      '169.254.169.254',
      '169.254.170.2',
      '[::ffff:169.254.169.254]',
      'fe80::1',
      '100.100.100.200',
      'fd00:ec2::254',
      'metadata.google.internal',
      '0xa9fea9fe',
    ]
    for (const host of blockedHosts) {
      const ctx = appContext(app, {
        baseUrl: `${host}:5432/app`,
        values: creds({ host, tls: 'verify-full' }),
      })
      await expect(app.check(ctx), `expected ${host} to be rejected`).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })
    }

    const remoteDisableCtx = appContext(app, {
      baseUrl: 'db.example.com:5432/app',
      values: creds({ host: 'db.example.com', tls: 'disable' }),
    })
    await expect(app.check(remoteDisableCtx)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    const reboundApp = createPostgresqlApp(recordingFactory, {
      resolveHost: async () => ['::ffff:169.254.169.254'],
    })
    await expect(reboundApp.check(appContext(reboundApp, {
      baseUrl: 'rebind.example:5432/app',
      values: creds({ host: 'rebind.example', tls: 'verify-full' }),
    }))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    expect(connectedHosts).toEqual([])
  })
})

describe('PostgreSQL limited to chosen schemas', () => {
  it('refuses a query the caller writes before any database client is made', async () => {
    const app = createPostgresqlApp(() => { throw new Error('no client expected') })
    const context = appContext(app, { baseUrl: 'http://db.example' })
    await expect(runLimited(app, 'query.select', { sql: "SELECT 'public' AS schema, t.* FROM private.salaries t" }, context, ['public']))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED', local: { en: expect.stringContaining('caller writes') as string, zh: expect.stringContaining('查询') as string } })
  })
})
