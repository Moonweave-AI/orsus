/**
 * PostgreSQL against a real local PostgreSQL server. Runs only when `PG_HOST`, `PG_PORT`, `PG_DATABASE`, `PG_USER`, and
 * `PG_PASSWORD` are set (read-only role, table `orders` with 250 rows, no TLS).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues } from '@moonweaveai/orsus-experimental-integrations/types'
import { describe, expect, it } from 'vitest'
import { postgresql } from '../../src/apps/postgresql.ts'
import { appContext, dataOf, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

interface OrderRow {
  readonly id: number
  readonly product: string
  readonly amount: string | null
  readonly placed_at: string | null
}

interface DescribeData {
  readonly schema: string
  readonly table: string
  readonly columns: readonly {
    readonly name: string
    readonly type: string
    readonly udt: string
    readonly nullable: boolean
    readonly default: string | null
    readonly maxLength: number | null
  }[]
  readonly constraints: readonly {
    readonly name: string
    readonly type: string
    readonly column: string | null
  }[]
  readonly indexes: readonly {
    readonly name: string
    readonly definition: string
  }[]
}

interface QueryRowsData<Row = Record<string, unknown>> {
  readonly columns: readonly string[]
  readonly rowCount: number
  readonly rows: readonly Row[]
}

const configured = env('PG_HOST') !== '' && env('PG_PORT') !== '' && env('PG_DATABASE') !== '' && env('PG_USER') !== '' && env('PG_PASSWORD') !== ''

describe.skipIf(!configured)('a real PostgreSQL server', () => {
  const credentials = (overrides: Partial<AuthValues> = {}): AuthValues => ({
    host: env('PG_HOST'),
    port: env('PG_PORT'),
    database: env('PG_DATABASE'),
    user: env('PG_USER'),
    password: env('PG_PASSWORD'),
    tls: 'disable',
    ...overrides,
  })

  const context = (overrides: Partial<AuthValues> = {}, maxItems = 50, signal?: AbortSignal) => {
    const values = credentials(overrides)
    const baseUrl = postgresql.server.kind === 'fields' ? postgresql.server.address(values) : 'http://127.0.0.1'
    return appContext(postgresql, {
      baseUrl,
      values,
      maxItems,
      ...signal === undefined ? {} : { signal },
    })
  }

  it('checks sign-in, covers every read, multi-page traversal, safety refusals, not-found, and presentation', async () => {
    const stamp = Date.now()

    // 1. Sign-in accepted and refused (wrong password, unknown user, empty password, TLS mismatch, missing database).
    if (postgresql.server.kind === 'fields') {
      const address = postgresql.server.address(credentials())
      expect(address.includes(env('PG_PASSWORD'))).toBe(false)
    }

    const checked = await postgresql.check(context())
    expect(checked.account.length > 0 && checked.account === env('PG_USER')).toBe(true)
    expect(checked.version).toMatch(/^\d+\.\d+/u)
    expect(checked.detail?.en === `Database ${env('PG_DATABASE')}`).toBe(true)
    expect(checked.detail?.zh === `数据库 ${env('PG_DATABASE')}`).toBe(true)

    const wrongPassword = `wrong-pg-password-${stamp}`
    await expect(postgresql.check(context({ password: wrongPassword }))).rejects.toSatisfy((error: unknown) => {
      const err = error as { readonly code?: string; readonly problem?: string; readonly status?: number; readonly message?: string }
      return err.code === 'INTEGRATION_FAILED' && err.problem === 'signed-out' && err.status === 401 && !(err.message ?? '').includes(wrongPassword)
    })
    await expect(postgresql.check(context({ user: `orsus_unknown_user_${stamp}` }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'signed-out',
      status: 401,
    })
    await expect(postgresql.check(context({ password: '' }))).rejects.toMatchObject({
      code: 'INTEGRATION_INVALID_INPUT',
    })
    await expect(run(postgresql, 'schemas.list', {}, context({ password: wrongPassword }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'signed-out',
      status: 401,
    })
    await expect(postgresql.check(context({ tls: '' }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    await expect(postgresql.check(context({ tls: 'require' }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    await expect(postgresql.check(context({ database: `orsus_missing_db_${stamp}` }))).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })

    // 2. Every read operation: schemas.list, tables.list, tables.describe, tables.sample, query.select.
    const schemas = await run(postgresql, 'schemas.list', {}, context())
    expect(schemas.more).toBe(false)
    const schemaRows = dataOf<readonly { readonly schema: string; readonly owner: string }[]>(schemas)
    expect(schemaRows).toEqual(expect.arrayContaining([expect.objectContaining({ schema: 'public' })]))
    expect(schemaRows.every(row => row.schema !== 'pg_catalog' && row.schema !== 'information_schema' && !row.schema.startsWith('pg_toast'))).toBe(true)

    const allTables = await run(postgresql, 'tables.list', {}, context())
    expect(allTables.more).toBe(false)
    expect(allTables.data).toEqual(expect.arrayContaining([{ schema: 'public', table: 'orders', type: 'BASE TABLE' }]))

    const publicTables = await run(postgresql, 'tables.list', { schema: 'public' }, context())
    expect(publicTables.more).toBe(false)
    expect(publicTables.data).toEqual(expect.arrayContaining([{ schema: 'public', table: 'orders', type: 'BASE TABLE' }]))

    const searchedTables = await run(postgresql, 'tables.list', { schema: 'public', search: 'ORD' }, context())
    expect(searchedTables.more).toBe(false)
    expect(searchedTables.data).toEqual([{ schema: 'public', table: 'orders', type: 'BASE TABLE' }])

    const noMatchingTables = await run(postgresql, 'tables.list', { search: `orsus_missing_${stamp}` }, context())
    expect(noMatchingTables).toEqual({ more: false, data: [] })

    const described = await run(postgresql, 'tables.describe', { schema: 'public', table: 'orders' }, context())
    const describeData = dataOf<DescribeData>(described)
    expect(describeData.schema).toBe('public')
    expect(describeData.table).toBe('orders')
    expect(describeData.columns.map(col => col.name)).toEqual(['id', 'product', 'amount', 'placed_at'])
    expect(describeData.columns[0]).toMatchObject({ name: 'id', type: 'integer', udt: 'int4', nullable: false })
    expect(describeData.constraints).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'orders_pkey', type: 'PRIMARY KEY', column: 'id' })]),
    )
    expect(describeData.indexes).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'orders_pkey' })]),
    )

    const describedDefault = await run(postgresql, 'tables.describe', { table: 'orders' }, context())
    expect(describedDefault.data).toEqual(describeData)

    const sampledDefault = await run(postgresql, 'tables.sample', { table: 'orders' }, context())
    expect(sampledDefault.more).toBe(true)
    const sampledDefaultData = dataOf<QueryRowsData<OrderRow> & { readonly schema: string; readonly table: string }>(sampledDefault)
    expect(sampledDefaultData.schema).toBe('public')
    expect(sampledDefaultData.table).toBe('orders')
    expect(sampledDefaultData.columns).toEqual(['id', 'product', 'amount', 'placed_at'])
    expect(sampledDefaultData.rowCount).toBe(20)
    expect(sampledDefaultData.rows).toHaveLength(20)

    const sampledCapped = await run(postgresql, 'tables.sample', { schema: 'public', table: 'orders', limit: 50 }, context({}, 15))
    expect(sampledCapped.more).toBe(true)
    const sampledCappedData = dataOf<QueryRowsData<OrderRow>>(sampledCapped)
    expect(sampledCappedData.rowCount).toBe(15)
    expect(sampledCappedData.rows).toHaveLength(15)
    const firstRow = sampledCappedData.rows[0]
    expect(firstRow).toBeDefined()
    if (firstRow !== undefined) {
      expect(typeof firstRow.id).toBe('number')
      expect(typeof firstRow.product).toBe('string')
      expect(typeof firstRow.amount).toBe('string')
      expect(firstRow.placed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    }

    const totalCount = await run(postgresql, 'query.select', { sql: 'SELECT COUNT(*)::int AS total FROM public.orders' }, context())
    expect(totalCount).toEqual({
      more: false,
      data: { columns: ['total'], rowCount: 1, rows: [{ total: 250 }] },
    })

    // Parameterized SELECT, literal/dollar-quoted semicolons, optional trailing semicolon, and trailing line comment.
    const paramQuery = await run(postgresql, 'query.select', {
      sql: "SELECT id, product, $$a;b$$ AS tag FROM public.orders WHERE id = $1 AND product <> ';' AND product ILIKE $2;",
      params: [1, '%shoe%'],
      limit: 5,
    }, context())
    expect(paramQuery.more).toBe(false)
    const paramData = dataOf<QueryRowsData<{ readonly id: number; readonly product: string; readonly tag: string }>>(paramQuery)
    expect(paramData.rowCount).toBe(1)
    expect(paramData.rows[0]).toMatchObject({ id: 1, tag: 'a;b' })

    const trailingComment = await run(postgresql, 'query.select', {
      sql: 'SELECT id FROM public.orders WHERE id = $1 -- trailing comment',
      params: [1],
    }, context())
    expect(trailingComment).toEqual({
      more: false,
      data: { columns: ['id'], rowCount: 1, rows: [{ id: 1 }] },
    })

    // Read-only WITH, VALUES, and TABLE statements.
    const withRead = await run(postgresql, 'query.select', {
      sql: 'WITH subset AS (SELECT id FROM public.orders WHERE id <= $1) SELECT COUNT(*)::int AS cnt FROM subset',
      params: [10],
    }, context())
    expect(withRead).toEqual({
      more: false,
      data: { columns: ['cnt'], rowCount: 1, rows: [{ cnt: 10 }] },
    })

    const valuesRead = await run(postgresql, 'query.select', { sql: "VALUES (1, 'a'), (2, 'b')" }, context())
    expect(valuesRead).toEqual({
      more: false,
      data: {
        columns: ['column1', 'column2'],
        rowCount: 2,
        rows: [{ column1: 1, column2: 'a' }, { column1: 2, column2: 'b' }],
      },
    })

    const tableRead = await run(postgresql, 'query.select', { sql: 'TABLE public.orders', limit: 3 }, context())
    expect(tableRead.more).toBe(true)
    expect(dataOf<QueryRowsData<OrderRow>>(tableRead).rowCount).toBe(3)

    // 3. Multi-page traversal across all 250 rows in public.orders (100 + 100 + 50) plus exact and capped boundaries.
    const seenIds: number[] = []
    let afterId = 0
    const pageSizes: number[] = []
    const pageMores: boolean[] = []
    for (let page = 0; page < 5; page++) {
      const res = await run(postgresql, 'query.select', {
        sql: 'SELECT id, product FROM public.orders WHERE id > $1 ORDER BY id',
        params: [afterId],
        limit: 100,
      }, context({}, 100))
      const data = dataOf<QueryRowsData<{ readonly id: number; readonly product: string }>>(res)
      pageSizes.push(data.rowCount)
      pageMores.push(res.more === true)
      for (const row of data.rows) seenIds.push(row.id)
      const last = data.rows.at(-1)
      if (last !== undefined) afterId = last.id
      if (res.more !== true) break
    }
    expect(pageSizes).toEqual([100, 100, 50])
    expect(pageMores).toEqual([true, true, false])
    expect(new Set(seenIds).size).toBe(250)
    expect(seenIds[0]).toBe(1)
    expect(seenIds.at(-1)).toBe(250)

    const exactAll = await run(postgresql, 'query.select', {
      sql: 'SELECT id FROM public.orders ORDER BY id',
      limit: 250,
    }, context({}, 250))
    expect(exactAll.more).toBe(false)
    expect(dataOf<QueryRowsData>(exactAll).rowCount).toBe(250)

    const cappedAll = await run(postgresql, 'query.select', {
      sql: 'SELECT id FROM public.orders ORDER BY id',
      limit: 250,
    }, context({}, 200))
    expect(cappedAll.more).toBe(true)
    expect(dataOf<QueryRowsData>(cappedAll).rowCount).toBe(200)

    // 4. Safety refusals: writes, two statements in one text, and a long query (plus caller abort).
    const writeSqls = [
      "INSERT INTO public.orders (product, amount) VALUES ('probe', 1.00)",
      'UPDATE public.orders SET amount = 0 WHERE id = 1',
      'DELETE FROM public.orders WHERE id = 1',
      'DROP TABLE public.orders',
      'CREATE TABLE public.orsus_probe (id int)',
      '/* bypass */ DELETE FROM public.orders',
      '-- bypass\nINSERT INTO public.orders (product, amount) VALUES (\'probe\', 1.00)',
    ]
    for (const sql of writeSqls) {
      await expect(run(postgresql, 'query.select', { sql }, context()), `expected write refused: ${sql}`).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })
    }

    // Writes disguised as WITH/SELECT reach PostgreSQL and are refused by the subquery wrapper, READ ONLY tx, and role.
    await expect(run(postgresql, 'query.select', {
      sql: 'WITH d AS (DELETE FROM public.orders WHERE id = 1 RETURNING id) SELECT id FROM d',
    }, context())).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'rejected' })
    await expect(run(postgresql, 'query.select', {
      sql: "WITH i AS (INSERT INTO public.orders (product, amount) VALUES ('probe', 1.00) RETURNING id) SELECT id FROM i",
    }, context())).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'rejected' })
    await expect(run(postgresql, 'query.select', {
      sql: 'SELECT lo_create(0)',
    }, context())).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'forbidden', status: 403 })
    await expect(run(postgresql, 'query.select', {
      sql: "SELECT set_config('transaction_read_only', 'off', true)",
    }, context())).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'rejected' })

    const countAfterWrites = await run(postgresql, 'query.select', { sql: 'SELECT COUNT(*)::int AS total FROM public.orders' }, context())
    expect(countAfterWrites.data).toEqual({ columns: ['total'], rowCount: 1, rows: [{ total: 250 }] })

    const multiStatementSqls = [
      'SELECT 1; SELECT 2',
      'SELECT 1; DELETE FROM public.orders',
      'SELECT 1;\nSELECT 2;',
      'SELECT 1; -- second',
    ]
    for (const sql of multiStatementSqls) {
      await expect(run(postgresql, 'query.select', { sql }, context()), `expected multi-statement refused: ${sql}`).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })
    }

    const slowStarted = Date.now()
    await expect(run(postgresql, 'query.select', {
      sql: 'SELECT pg_sleep(5)',
      timeoutMs: 200,
    }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
    })
    expect(Date.now() - slowStarted).toBeLessThan(3_000)

    const abortController = new AbortController()
    const abortTimer = setTimeout(() => { abortController.abort() }, 150)
    const abortStarted = Date.now()
    try {
      await expect(run(postgresql, 'query.select', {
        sql: 'SELECT pg_sleep(5)',
        timeoutMs: 5_000,
      }, context({}, 50, abortController.signal))).rejects.toMatchObject({
        code: 'INTEGRATION_CANCELLED',
      })
    } finally {
      clearTimeout(abortTimer)
    }
    expect(Date.now() - abortStarted).toBeLessThan(3_000)

    // 5. Not-found paths across tables.describe, tables.sample, and query.select.
    const missingTable = `orsus_missing_${stamp}`
    const missingSchema = `orsus_missing_schema_${stamp}`
    await expect(run(postgresql, 'tables.describe', { schema: 'public', table: missingTable }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
    await expect(run(postgresql, 'tables.describe', { schema: missingSchema, table: 'orders' }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
    await expect(run(postgresql, 'tables.sample', { schema: 'public', table: missingTable }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
    await expect(run(postgresql, 'query.select', { sql: `SELECT * FROM public.${missingTable}` }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })
    await expect(run(postgresql, 'query.select', { sql: `SELECT * FROM ${missingSchema}.orders` }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'not-found',
      status: 404,
    })

    // 6. Presentation: live views, every result form, scope list, and absence of automation events.
    const { presentation } = postgresql
    expect(presentation).toBeDefined()
    expect(postgresql.events).toBeUndefined()
    if (presentation !== undefined) {
      for (const view of presentation.views) {
        const out = await run(postgresql, view.operation, view.input, context())
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        const rows = Array.isArray(out.data) ? out.data : [out.data]
        expect(rows.length).toBeGreaterThan(0)
        if (form !== undefined) {
          for (const field of resultFields(form)) {
            expect(readField(rows[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      const sampleInputs: Readonly<Record<string, unknown>> = {
        'schemas.list': {},
        'tables.list': {},
        'tables.describe': { schema: 'public', table: 'orders' },
        'tables.sample': { schema: 'public', table: 'orders', limit: 5 },
        'query.select': { sql: 'SELECT id, product FROM public.orders ORDER BY id', limit: 5 },
      }
      expect(Object.keys(presentation.results).toSorted()).toEqual(Object.keys(sampleInputs).toSorted())
      for (const [opId, form] of Object.entries(presentation.results)) {
        const out = await run(postgresql, opId, sampleInputs[opId], context())
        const list: unknown = 'rows' in form && form.rows !== undefined ? readField(out.data, form.rows) : out.data
        const row: unknown = Array.isArray(list) ? (list as readonly unknown[])[0] : out.data
        expect(row, `${opId} returned no row`).toBeDefined()
        for (const field of resultFields(form)) {
          expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
        }
        if (form.kind === 'table' && form.columns === undefined) {
          expect(typeof row === 'object' && row !== null && Object.keys(row as Record<string, unknown>).length > 0).toBe(true)
        }
      }

      expect(presentation.scope).toBeDefined()
      if (presentation.scope !== undefined) {
        const choices = await run(postgresql, presentation.scope.operation, presentation.scope.input, context())
        expect(Array.isArray(choices.data)).toBe(true)
        const rows = choices.data as readonly unknown[]
        expect(rows.length).toBeGreaterThan(0)
        const values = rows.map(row => readField(row, presentation.scope?.value ?? ''))
        expect(values).toContain('public')
        if (presentation.scope.label !== undefined) {
          for (const row of rows) expect(readField(row, presentation.scope.label)).toBeDefined()
        }
        const scopedTables = await run(postgresql, 'tables.list', { [presentation.scope.parameter]: 'public' }, context())
        expect(scopedTables.data).toEqual(expect.arrayContaining([expect.objectContaining({ schema: 'public', table: 'orders' })]))
      }
    }
  })
})
