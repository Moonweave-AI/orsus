/**
 * PostgreSQL app definition: browse schemas and tables and run single read-only SELECT queries over the extended
 * protocol inside a `READ ONLY` transaction with `statement_timeout` and a wrapping row limit.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { assertServerHost, type HostResolver } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, AppDefinition, AuthValues, CheckResult, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { Client, escapeIdentifier, type ClientConfig } from 'pg'
import { z } from 'zod'
import { localizedAppError } from '../locales.ts'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000
const MAX_STATEMENT_TIMEOUT_MS = 30_000
const QUERY_TIMEOUT_GRACE_MS = 2_000
const MAX_CELL_CHARS = 2_000

/** Query request sent to a {@link PostgresClient}. */
export interface PostgresQueryRequest {
  /** SQL text. */
  readonly text: string
  /** Positional parameters; non-empty values force the PostgreSQL extended query protocol. */
  readonly values?: readonly unknown[]
}

/** Query outcome returned by a {@link PostgresClient}. */
export interface PostgresQueryResponse {
  /** Result rows keyed by column name. */
  readonly rows: readonly Record<string, unknown>[]
  /** Column descriptors when provided by the server. */
  readonly fields?: readonly { readonly name: string }[]
  /** Row count reported by the server. */
  readonly rowCount?: number | null
}

/** Minimal PostgreSQL client surface used by operations; satisfied by `pg.Client`. */
export interface PostgresClient {
  /** Open the connection. */
  connect(): Promise<void>
  /** Run one statement. */
  query(config: PostgresQueryRequest): Promise<PostgresQueryResponse>
  /** Close the connection. */
  end(): Promise<void>
  /** Immediately tear down the underlying socket when cancelling or timing out, when supported. */
  destroy?(): void
}

/** Factory that constructs a {@link PostgresClient} from a `pg` {@link ClientConfig}. */
export type PostgresClientFactory = (config: ClientConfig) => PostgresClient

/** Optional overrides for {@link createPostgresqlApp}. */
export interface PostgresAppOptions {
  /** Custom DNS resolver for validating host names in tests. */
  readonly resolveHost?: HostResolver
}

interface ConnectionSettings {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  readonly password: string
  readonly tls: 'verify-full' | 'require' | 'disable'
}

function defaultClientFactory(config: ClientConfig): PostgresClient {
  const client = new Client(config)
  client.on('error', () => {
    // Surface failures through the active promise instead of unhandled EventEmitter errors.
  })
  return {
    async connect() {
      await client.connect()
    },
    async query(request) {
      const result = await client.query<Record<string, unknown>>(
        request.values === undefined ? { text: request.text } : { text: request.text, values: [...request.values] },
      )
      return { rows: result.rows, fields: result.fields, rowCount: result.rowCount }
    },
    async end() {
      await client.end()
    },
    destroy() {
      client.connection.stream.destroy()
    },
  }
}

function parsePort(raw: string | undefined): number {
  const trimmed = (raw ?? '').trim()
  if (trimmed === '') return 5432
  if (!/^\d+$/u.test(trimmed)) {
    throw new IntegrationError('Port must be a number between 1 and 65535', 'INTEGRATION_INVALID_INPUT')
  }
  const port = Number(trimmed)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new IntegrationError('Port must be a number between 1 and 65535', 'INTEGRATION_INVALID_INPUT')
  }
  return port
}

function parseTlsMode(raw: string | undefined): ConnectionSettings['tls'] {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (normalized === '' || normalized === 'verify-full') return 'verify-full'
  if (normalized === 'require') return 'require'
  if (normalized === 'disable') return 'disable'
  throw new IntegrationError('TLS mode must be verify-full, require, or disable', 'INTEGRATION_INVALID_INPUT')
}

function isLocalhost(host: string): boolean {
  return LOCAL_HOSTS.has(host.trim().toLowerCase().replace(/\.$/u, ''))
}

async function readSettings(context: AppContext, resolveHost?: HostResolver): Promise<ConnectionSettings> {
  const host = (context.secret('host') ?? '').trim()
  await assertServerHost(host, resolveHost)
  const database = (context.secret('database') ?? '').trim()
  if (database === '') {
    throw new IntegrationError('Database name is required', 'INTEGRATION_INVALID_INPUT')
  }
  const user = (context.secret('user') ?? '').trim()
  if (user === '') {
    throw new IntegrationError('User name is required', 'INTEGRATION_INVALID_INPUT')
  }
  const password = context.secret('password') ?? ''
  if (password === '') {
    throw new IntegrationError('Password is required', 'INTEGRATION_INVALID_INPUT')
  }
  const port = parsePort(context.secret('port'))
  const tls = parseTlsMode(context.secret('tls'))
  if (tls === 'disable' && !isLocalhost(host)) {
    throw localizedAppError('error.plainLocalhostOnly', 'INTEGRATION_INVALID_INPUT')
  }
  return { host, port, database, user, password, tls }
}

function buildClientConfig(settings: ConnectionSettings, queryTimeoutMs: number): ClientConfig {
  const ssl = settings.tls === 'disable'
    ? false
    : { rejectUnauthorized: settings.tls === 'verify-full' }
  return {
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    ssl,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: queryTimeoutMs,
    application_name: 'orsus',
  }
}

function displayAddress(values: AuthValues): string {
  const host = (values['host'] ?? '').trim()
  const port = (values['port'] ?? '').trim() || '5432'
  const database = (values['database'] ?? '').trim()
  if (host === '') return 'postgresql'
  return database === '' ? `${host}:${port}` : `${host}:${port}/${database}`
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !Object.hasOwn(error, 'code')) return undefined
  const value: unknown = Reflect.get(error, 'code')
  return typeof value === 'string' ? value : undefined
}

function isQueryTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === 'Query read timeout'
}

function classifyError(error: unknown, signal: AbortSignal): IntegrationError {
  if (error instanceof IntegrationError) return error
  if (signal.aborted) return localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED')
  if (isQueryTimeout(error)) {
    return localizedAppError('error.queryTimeout', 'INTEGRATION_FAILED', { problem: 'rejected' })
  }
  if (error instanceof Error && error.message === 'The server does not support SSL connections') {
    return new IntegrationError('The server does not support TLS connections', 'INTEGRATION_FAILED', { cause: error, problem: 'rejected' })
  }
  const code = errorCode(error)
  if (code === '28P01' || code === '28000') {
    return new IntegrationError('The sign-in is no longer valid', 'INTEGRATION_FAILED', { cause: error, problem: 'signed-out', status: 401 })
  }
  if (code === '42501' || code === '25006') {
    return new IntegrationError('The account has no permission for this', 'INTEGRATION_FAILED', { cause: error, problem: 'forbidden', status: 403 })
  }
  if (code === '42P01' || code === '3F000' || code === '3D000') {
    return new IntegrationError(
      'The requested database, schema, or table was not found',
      'INTEGRATION_FAILED',
      { cause: error, problem: 'not-found', status: 404 },
    )
  }
  if (code === '57014') {
    return localizedAppError('error.queryTimeout', 'INTEGRATION_FAILED', { cause: error, problem: 'rejected' })
  }
  if (code !== undefined && (/^(?:0A|22|23|25|42)/u.test(code))) {
    return new IntegrationError('The database refused the query', 'INTEGRATION_FAILED', { cause: error, problem: 'rejected' })
  }
  if (
    code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT'
    || code === 'EHOSTUNREACH' || code === 'ECONNRESET' || code === 'EAI_AGAIN'
  ) {
    return new IntegrationError('The server could not be reached', 'INTEGRATION_FAILED', { cause: error, problem: 'unreachable' })
  }
  return new IntegrationError('The database request failed', 'INTEGRATION_FAILED', { cause: error, problem: 'server-error' })
}

async function withReadOnlyTransaction<T>(
  factory: PostgresClientFactory,
  context: AppContext,
  timeoutMs: number,
  resolveHost: HostResolver | undefined,
  work: (client: PostgresClient) => Promise<T>,
): Promise<T> {
  const isAborted = (): boolean => context.signal.aborted
  if (isAborted()) {
    throw localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED')
  }
  const settings = await readSettings(context, resolveHost)
  if (isAborted()) {
    throw localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED')
  }
  const client = factory(buildClientConfig(settings, timeoutMs + QUERY_TIMEOUT_GRACE_MS))
  const state = { connected: false, inTransaction: false, destroyed: false }
  const { promise: aborted, reject: rejectAbort } = Promise.withResolvers<never>()
  aborted.catch(() => undefined)
  const onAbort = (): void => {
    state.destroyed = true
    client.destroy?.()
    rejectAbort(localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED'))
  }
  context.signal.addEventListener('abort', onAbort, { once: true })
  const run = async (): Promise<T> => {
    await client.connect()
    state.connected = true
    await client.query({ text: 'BEGIN TRANSACTION READ ONLY' })
    state.inTransaction = true
    await client.query({ text: "SELECT set_config('statement_timeout', $1, true)", values: [String(timeoutMs)] })
    return await work(client)
  }
  const task = run()
  task.catch(() => undefined)
  try {
    return await Promise.race([task, aborted])
  } catch (error: unknown) {
    if (isQueryTimeout(error)) {
      state.destroyed = true
      client.destroy?.()
    }
    throw classifyError(error, context.signal)
  } finally {
    context.signal.removeEventListener('abort', onAbort)
    if (state.inTransaction && !state.destroyed && !isAborted()) {
      try {
        await client.query({ text: 'ROLLBACK' })
      } catch (_rollbackError: unknown) {
        // Connection close below tears down any aborted transaction.
      }
    }
    if (state.destroyed || isAborted()) {
      client.destroy?.()
    }
    if (state.connected) {
      try {
        await client.end()
      } catch (_endError: unknown) {
        // Ignore teardown failures after the operation result or primary error is decided.
      }
    }
  }
}

function parseRows<T>(schema: z.ZodType<T>, rows: readonly Record<string, unknown>[]): readonly T[] {
  const checked = z.array(schema).safeParse(rows)
  if (!checked.success) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: checked.error, problem: 'bad-answer' })
  }
  return checked.data
}

/**
 * Validate and normalize one read-only SQL query: strips leading comments/whitespace and one optional trailing
 * semicolon, rejects any extra semicolon outside literals or comments, and requires a leading SELECT/WITH/VALUES/TABLE.
 */
function prepareSingleReadOnlyQuery(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') {
    throw new IntegrationError('SQL query must not be empty', 'INTEGRATION_INVALID_INPUT')
  }
  const semicolons: number[] = []
  let firstKeywordStart = -1
  let index = 0
  while (index < trimmed.length) {
    const ch = trimmed[index] ?? ''
    const next = trimmed[index + 1] ?? ''
    if (ch === '-' && next === '-') {
      index += 2
      while (index < trimmed.length && trimmed[index] !== '\n') index++
      continue
    }
    if (ch === '/' && next === '*') {
      index += 2
      let depth = 1
      while (index < trimmed.length && depth > 0) {
        if (trimmed[index] === '/' && trimmed[index + 1] === '*') {
          depth++
          index += 2
        } else if (trimmed[index] === '*' && trimmed[index + 1] === '/') {
          depth--
          index += 2
        } else {
          index++
        }
      }
      if (depth !== 0) {
        throw new IntegrationError('SQL query contains an unclosed block comment', 'INTEGRATION_INVALID_INPUT')
      }
      continue
    }
    if (ch === "'") {
      index++
      while (index < trimmed.length) {
        if (trimmed[index] === "'") {
          if (trimmed[index + 1] === "'") {
            index += 2
            continue
          }
          index++
          break
        }
        index++
      }
      continue
    }
    if (ch === '"') {
      index++
      while (index < trimmed.length) {
        if (trimmed[index] === '"') {
          if (trimmed[index + 1] === '"') {
            index += 2
            continue
          }
          index++
          break
        }
        index++
      }
      continue
    }
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(trimmed.slice(index))
      if (tagMatch !== null) {
        const tag = tagMatch[0]
        const end = trimmed.indexOf(tag, index + tag.length)
        if (end === -1) {
          throw new IntegrationError('SQL query contains an unclosed dollar-quoted string', 'INTEGRATION_INVALID_INPUT')
        }
        index = end + tag.length
        continue
      }
    }
    if (firstKeywordStart === -1 && !/\s/u.test(ch)) {
      firstKeywordStart = index
    }
    if (ch === ';') {
      semicolons.push(index)
    }
    index++
  }
  if (firstKeywordStart === -1) {
    throw new IntegrationError('SQL query must not be empty', 'INTEGRATION_INVALID_INPUT')
  }
  let body = trimmed
  if (semicolons.length > 1) {
    throw new IntegrationError('Only one SQL statement is allowed per query', 'INTEGRATION_INVALID_INPUT')
  }
  if (semicolons.length === 1) {
    const semiPos = semicolons[0] ?? -1
    if (trimmed.slice(semiPos + 1).trim() !== '') {
      throw new IntegrationError('Only one SQL statement is allowed per query', 'INTEGRATION_INVALID_INPUT')
    }
    body = trimmed.slice(0, semiPos).trimEnd()
  }
  const headMatch = /^([A-Za-z]+)/u.exec(body.slice(firstKeywordStart))
  const keyword = (headMatch?.[1] ?? '').toUpperCase()
  if (keyword !== 'SELECT' && keyword !== 'WITH' && keyword !== 'VALUES' && keyword !== 'TABLE') {
    throw new IntegrationError('Only SELECT, WITH, VALUES, or TABLE queries are allowed', 'INTEGRATION_INVALID_INPUT')
  }
  return body
}

function toJsonValue(value: unknown, depth = 0): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return clip(value, MAX_CELL_CHARS)
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (value instanceof Uint8Array) return clip(`\\x${Buffer.from(value).toString('hex')}`, MAX_CELL_CHARS)
  if (depth >= 4) {
    const serialized: unknown = JSON.stringify(value)
    return clip(typeof serialized === 'string' ? serialized : '', MAX_CELL_CHARS)
  }
  if (Array.isArray(value)) return value.slice(0, 100).map(item => toJsonValue(item, depth + 1))
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    const out: Record<string, JsonValue> = {}
    for (const [key, item] of entries.slice(0, 100)) {
      out[key] = toJsonValue(item, depth + 1)
    }
    return out
  }
  return clip(typeof value === 'symbol' ? value.toString() : '', MAX_CELL_CHARS)
}

function formatRow(row: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(row)) {
    out[key] = toJsonValue(value)
  }
  return out
}

function sliceQueryRows(result: PostgresQueryResponse, limit: number) {
  const more = result.rows.length > limit
  const slice = result.rows.slice(0, limit)
  const columns = result.fields?.map(field => field.name) ?? (slice[0] === undefined ? [] : Object.keys(slice[0]))
  return {
    more,
    data: {
      columns,
      rowCount: slice.length,
      rows: slice.map(formatRow),
    },
  }
}

const CheckRow = z.object({
  account: z.string().min(1),
  database: z.string().min(1),
  version: z.string().min(1),
})

const SchemaRow = z.object({
  schema_name: z.string(),
  schema_owner: z.string().nullish(),
})

const TableRow = z.object({
  table_schema: z.string(),
  table_name: z.string(),
  table_type: z.string(),
})

const ColumnRow = z.object({
  column_name: z.string(),
  data_type: z.string(),
  udt_name: z.string().nullish(),
  is_nullable: z.string(),
  column_default: z.string().nullish(),
  character_maximum_length: z.number().nullish(),
})

const ConstraintRow = z.object({
  constraint_name: z.string(),
  constraint_type: z.string(),
  column_name: z.string().nullish(),
})

const IndexRow = z.object({
  indexname: z.string(),
  indexdef: z.string(),
})

const identifier = z.string().min(1).max(128).describe('PostgreSQL identifier')
const queryParam = z.union([z.string(), z.number(), z.boolean(), z.null()])

const postgresqlPresentation: AppPresentation = {
  accent: '#4169e1',
  views: [
    {
      id: 'tables',
      title: { en: 'Tables', zh: '数据表' },
      operation: 'tables.list',
      input: {},
      empty: { en: 'No user tables', zh: '没有用户数据表' },
    },
    {
      id: 'schemas',
      title: { en: 'Schemas', zh: '架构' },
      operation: 'schemas.list',
      input: {},
      empty: { en: 'No user schemas', zh: '没有用户架构' },
    },
  ],
  results: {
    'schemas.list': { kind: 'items', title: 'schema', details: ['owner'] },
    'tables.list': { kind: 'items', title: 'table', details: ['schema', 'type'], group: 'schema' },
    'tables.describe': {
      kind: 'table',
      rows: 'columns',
      columns: [
        { field: 'name', label: { en: 'Column', zh: '列名' } },
        { field: 'type', label: { en: 'Type', zh: '类型' } },
        { field: 'nullable', label: { en: 'Nullable', zh: '可空' } },
        { field: 'default', label: { en: 'Default', zh: '默认值' } },
      ],
    },
    'tables.sample': { kind: 'table', rows: 'rows' },
    'query.select': { kind: 'table', rows: 'rows' },
  },
  scope: {
    title: { en: 'Schemas', zh: '架构' },
    operation: 'schemas.list',
    input: {},
    value: 'schema',
    parameter: 'schema',
  },
}

/**
 * Create the PostgreSQL app definition with an optional client factory and DNS resolver for testing.
 * @param clientFactory - creates a {@link PostgresClient} from `pg` config; defaults to `pg.Client`.
 * @param options - optional resolver overrides.
 * @returns the PostgreSQL {@link AppDefinition}.
 */
export function createPostgresqlApp(
  clientFactory: PostgresClientFactory = defaultClientFactory,
  options: PostgresAppOptions = {},
): AppDefinition {
  const { resolveHost } = options
  const operations: readonly OperationDefinition[] = [
    operation({
      id: 'schemas.list',
      title: { en: 'List schemas', zh: '列出架构' },
      description: 'List non-system schemas in the connected PostgreSQL database with their owner names.',
      effect: 'read',
      input: z.object({}).strict(),
      async run(context) {
        return withReadOnlyTransaction(clientFactory, context, DEFAULT_STATEMENT_TIMEOUT_MS, resolveHost, async (client) => {
          const result = await client.query({
            text: [
              'SELECT schema_name, schema_owner',
              'FROM information_schema.schemata',
              "WHERE schema_name NOT IN ('pg_catalog', 'information_schema') AND schema_name NOT LIKE 'pg_toast%'",
              'ORDER BY schema_name',
              'LIMIT $1',
            ].join(' '),
            values: [context.maxItems + 1],
          })
          const rows = parseRows(SchemaRow, result.rows)
          const more = rows.length > context.maxItems
          return {
            more,
            data: rows.slice(0, context.maxItems).map(row => ({
              schema: row.schema_name,
              owner: row.schema_owner ?? '',
            })),
          }
        })
      },
    }),
    operation({
      id: 'tables.list',
      title: { en: 'List tables', zh: '列出数据表' },
      description: 'List tables and views in a schema or across all non-system schemas, optionally filtered by name.',
      effect: 'read',
      input: z.object({
        schema: identifier.optional().describe('Schema name; omits system schemas and lists all user schemas when absent'),
        search: z.string().min(1).max(128).optional().describe('Case-insensitive substring to match table names'),
      }).strict(),
      async run(context, input) {
        return withReadOnlyTransaction(clientFactory, context, DEFAULT_STATEMENT_TIMEOUT_MS, resolveHost, async (client) => {
          const conditions = ["table_schema NOT IN ('pg_catalog', 'information_schema')"]
          const values: unknown[] = []
          if (input.schema !== undefined) {
            values.push(input.schema)
            conditions.push(`table_schema = $${values.length}`)
          }
          if (input.search !== undefined) {
            values.push(`%${input.search}%`)
            conditions.push(`table_name ILIKE $${values.length}`)
          }
          values.push(context.maxItems + 1)
          const result = await client.query({
            text: [
              'SELECT table_schema, table_name, table_type',
              'FROM information_schema.tables',
              `WHERE ${conditions.join(' AND ')}`,
              'ORDER BY table_schema, table_name',
              `LIMIT $${values.length}`,
            ].join(' '),
            values,
          })
          const rows = parseRows(TableRow, result.rows)
          const more = rows.length > context.maxItems
          return {
            more,
            data: rows.slice(0, context.maxItems).map(row => ({
              schema: row.table_schema,
              table: row.table_name,
              type: row.table_type,
            })),
          }
        })
      },
    }),
    operation({
      id: 'tables.describe',
      title: { en: 'Describe a table', zh: '查看表结构' },
      description: 'Read columns, types, nullability, defaults, constraints, and indexes of one table or view.',
      effect: 'read',
      input: z.object({
        schema: identifier.default('public').describe('Schema name; defaults to public'),
        table: identifier.describe('Table or view name'),
      }).strict(),
      async run(context, input) {
        return withReadOnlyTransaction(clientFactory, context, DEFAULT_STATEMENT_TIMEOUT_MS, resolveHost, async (client) => {
          const columnsResult = await client.query({
            text: [
              'SELECT column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length',
              'FROM information_schema.columns',
              'WHERE table_schema = $1 AND table_name = $2',
              'ORDER BY ordinal_position',
            ].join(' '),
            values: [input.schema, input.table],
          })
          const columns = parseRows(ColumnRow, columnsResult.rows)
          if (columns.length === 0) {
            throw new IntegrationError(
              `Table "${input.schema}.${input.table}" was not found`,
              'INTEGRATION_FAILED',
              { problem: 'not-found', status: 404 },
            )
          }
          const constraintsResult = await client.query({
            text: [
              'SELECT con.conname AS constraint_name,',
              "CASE con.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY'",
              "WHEN 'c' THEN 'CHECK' WHEN 'x' THEN 'EXCLUDE' ELSE con.contype::text END AS constraint_type,",
              'att.attname AS column_name',
              'FROM pg_catalog.pg_constraint con',
              'JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid',
              'JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace',
              'LEFT JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true',
              'LEFT JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum',
              "WHERE nsp.nspname = $1 AND rel.relname = $2 AND con.contype IN ('p', 'u', 'f', 'c', 'x')",
              'ORDER BY con.conname, k.ord',
            ].join(' '),
            values: [input.schema, input.table],
          })
          const constraints = parseRows(ConstraintRow, constraintsResult.rows)
          const indexesResult = await client.query({
            text: [
              'SELECT indexname, indexdef',
              'FROM pg_catalog.pg_indexes',
              'WHERE schemaname = $1 AND tablename = $2',
              'ORDER BY indexname',
            ].join(' '),
            values: [input.schema, input.table],
          })
          const indexes = parseRows(IndexRow, indexesResult.rows)
          return {
            data: {
              schema: input.schema,
              table: input.table,
              columns: columns.map(column => ({
                name: column.column_name,
                type: column.data_type,
                udt: column.udt_name ?? '',
                nullable: column.is_nullable === 'YES',
                default: column.column_default ?? null,
                maxLength: column.character_maximum_length ?? null,
              })),
              constraints: constraints.map(constraint => ({
                name: constraint.constraint_name,
                type: constraint.constraint_type,
                column: constraint.column_name ?? null,
              })),
              indexes: indexes.map(index => ({
                name: index.indexname,
                definition: clip(index.indexdef, 500),
              })),
            },
          }
        })
      },
    }),
    operation({
      id: 'tables.sample',
      title: { en: 'Sample table rows', zh: '抽样查看数据' },
      description: 'Read a small sample of rows from one table or view inside a read-only transaction.',
      effect: 'read',
      input: z.object({
        schema: identifier.default('public').describe('Schema name; defaults to public'),
        table: identifier.describe('Table or view name'),
        limit: z.number().int().positive().max(200).optional().describe('Maximum rows to return; capped by connection limit'),
      }).strict(),
      async run(context, input) {
        const limit = Math.min(input.limit ?? 20, context.maxItems)
        return withReadOnlyTransaction(clientFactory, context, DEFAULT_STATEMENT_TIMEOUT_MS, resolveHost, async (client) => {
          const exists = await client.query({
            text: 'SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2 LIMIT $3',
            values: [input.schema, input.table, 1],
          })
          const matched = parseRows(TableRow, exists.rows)[0]
          if (matched === undefined) {
            throw new IntegrationError(
              `Table "${input.schema}.${input.table}" was not found`,
              'INTEGRATION_FAILED',
              { problem: 'not-found', status: 404 },
            )
          }
          const qualified = `${escapeIdentifier(matched.table_schema)}.${escapeIdentifier(matched.table_name)}`
          const result = await client.query({
            text: `SELECT * FROM ${qualified} LIMIT $1`,
            values: [limit + 1],
          })
          const page = sliceQueryRows(result, limit)
          return {
            more: page.more,
            data: {
              schema: matched.table_schema,
              table: matched.table_name,
              ...page.data,
            },
          }
        })
      },
    }),
    operation({
      id: 'query.select',
      title: { en: 'Run a SELECT query', zh: '执行只读查询' },
      description: 'Run one read-only SELECT, WITH, VALUES, or TABLE query inside a READ ONLY transaction with a timeout and wrapping row limit.',
      effect: 'read',
      unscoped: true,
      input: z.object({
        sql: z.string().min(1).max(20_000).describe('Single read-only SELECT, WITH, VALUES, or TABLE query'),
        params: z.array(queryParam).max(50).default([]).describe('Positional parameters for $1, $2, ... placeholders'),
        limit: z.number().int().positive().max(1_000).optional().describe('Maximum rows to return; capped by connection limit'),
        timeoutMs: z.number().int().min(100).max(MAX_STATEMENT_TIMEOUT_MS).default(DEFAULT_STATEMENT_TIMEOUT_MS)
          .describe('Statement timeout in milliseconds'),
      }).strict(),
      async run(context, input) {
        const cleanSql = prepareSingleReadOnlyQuery(input.sql)
        const limit = Math.min(input.limit ?? context.maxItems, context.maxItems)
        const limitParam = input.params.length + 1
        return withReadOnlyTransaction(clientFactory, context, input.timeoutMs, resolveHost, async (client) => {
          const result = await client.query({
            text: `SELECT * FROM (\n${cleanSql}\n) AS _orsus_query LIMIT $${limitParam}`,
            values: [...input.params, limit + 1],
          })
          return sliceQueryRows(result, limit)
        })
      },
    }),
  ]

  async function check(context: AppContext): Promise<CheckResult> {
    return withReadOnlyTransaction(clientFactory, context, DEFAULT_STATEMENT_TIMEOUT_MS, resolveHost, async (client) => {
      const result = await client.query({
        text: "SELECT current_user AS account, current_database() AS database, current_setting('server_version') AS version WHERE $1::boolean",
        values: [true],
      })
      const row = parseRows(CheckRow, result.rows)[0]
      if (row === undefined) {
        throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
      }
      return {
        account: row.account,
        version: row.version,
        detail: { en: `Database ${row.database}`, zh: `数据库 ${row.database}` },
      }
    })
  }

  return defineApp({
    id: 'postgresql',
    name: 'PostgreSQL',
    summary: { en: 'Browse schemas and tables and run read-only SQL queries on PostgreSQL', zh: '浏览 PostgreSQL 架构与数据表，并执行只读 SQL 查询' },
    family: 'data',
    cost: 'free',
    mark: 'postgresql',
    server: { kind: 'fields', address: displayAddress },
    auth: [{
      id: 'connection',
      label: { en: 'Database credentials', zh: '数据库凭据' },
      kind: 'fields',
      fields: [
        { key: 'host', label: { en: 'Host', zh: '主机' }, kind: 'text', placeholder: 'db.example.com' },
        { key: 'port', label: { en: 'Port', zh: '端口' }, kind: 'text', placeholder: '5432', required: false },
        { key: 'database', label: { en: 'Database', zh: '数据库' }, kind: 'text', placeholder: 'app' },
        { key: 'user', label: { en: 'User name', zh: '用户名' }, kind: 'text', placeholder: 'readonly' },
        { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
        { key: 'tls', label: { en: 'TLS mode', zh: 'TLS 模式' }, kind: 'text', placeholder: 'verify-full', required: false },
      ],
      help: {
        en: 'Enter a read-only PostgreSQL role and database details. Set TLS mode to verify-full (default), require, or disable (localhost only).',
        zh: '填写只读 PostgreSQL 角色和数据库连接信息。TLS 模式可填 verify-full（默认）、require 或 disable（仅限 localhost）。',
      },
      authorize: request => request,
    }],
    operations,
    presentation: postgresqlPresentation,
    examples: [
      { en: 'List the tables in the public schema', zh: '列出 public 架构中的所有数据表' },
      { en: 'Describe the orders table and show 10 sample rows', zh: '查看 orders 表的结构并抽样显示 10 行数据' },
      { en: 'Count active users created this month', zh: '统计本月创建的活跃用户数' },
    ],
    tested: 'PostgreSQL 17.12',
    check,
  })
}

/** The PostgreSQL app. */
export const postgresql: AppDefinition = createPostgresqlApp()
