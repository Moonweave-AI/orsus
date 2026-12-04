import { afterEach, describe, expect, it } from 'vitest'
import { bootVerify, callOptions, rejectedCode, type BootedVerify } from './support/harness.ts'

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const COLUMNS = [
  { name: 'ticker', type: 'string' },
  { name: 'price', type: 'number', min: 0, unit: { column: 'currency', expected: 'USD' } },
  { name: 'shares', type: 'integer', required: false },
  { name: 'decided_at', type: 'timestamp' },
  { name: 'available_at', type: 'timestamp' },
  { name: 'active', type: 'boolean', required: false },
]

const VALID_ROWS = [
  { ticker: 'AAA', price: 10.5, currency: 'USD', shares: 3, decided_at: '2024-01-02T00:00:00Z', available_at: '2024-01-01T00:00:00Z', active: true },
  { ticker: 'BBB', price: 20, currency: 'USD', decided_at: 1_704_240_000_000, available_at: 1_704_153_600_000 },
]

function inline(rows: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { data: { kind: 'inline', rows }, columns: COLUMNS, ...extra }
}

async function findingCodes(artifact: unknown, files: Record<string, string> = {}): Promise<string[]> {
  booted = await bootVerify({ files })
  const result = await booted.verifiers.verifyDetailed('data', artifact, callOptions())
  await booted.dispose()
  booted = undefined
  return result.findings.map(finding => finding.code)
}

describe('data verifier', () => {
  it('accepts a dataset that matches its schema, units, and timing rules', async () => {
    booted = await bootVerify()
    const artifact = inline(VALID_ROWS, {
      lookahead: { decisionColumn: 'decided_at', availableColumn: 'available_at' },
      survivorship: { entityColumn: 'ticker', periodStart: '2024-01-01', periodEnd: '2024-12-31', universe: [{ id: 'AAA' }, { id: 'BBB' }, { id: 'CCC', delistedAt: '2023-06-01' }] },
    })
    const result = await booted.verifiers.verifyDetailed('data', artifact, callOptions())
    expect(result).toMatchObject({ status: 'supported', findings: [] })
  })

  it('reports schema violations with row and column locations', async () => {
    booted = await bootVerify()
    const rows = [
      { ticker: 'AAA', price: -1, currency: 'EUR', decided_at: 'not a date', available_at: '2024-01-01' },
      { price: 'ten', currency: 'USD', shares: 1.5, decided_at: '2024-01-02', available_at: '2024-01-01', active: 'yes', extra: 1 },
      { ticker: 'CCC', price: 5, currency: 'USD', decided_at: '2024-01-02', available_at: '2024-01-01' },
    ]
    const result = await booted.verifiers.verifyDetailed('data', { ...inline(rows), columns: [...COLUMNS.slice(0, 2), { name: 'price_cap', type: 'number', max: 4 }, ...COLUMNS.slice(2)] }, callOptions())
    const byCode = new Map(result.findings.map(finding => [finding.code, finding.location]))

    expect(result.status).toBe('contradicted')
    expect(byCode.get('BELOW_MIN')).toBe('row 1, column "price"')
    expect(byCode.get('UNIT_MISMATCH')).toBe('row 1, column "price"')
    expect(byCode.get('WRONG_TYPE')).toBeDefined()
    expect(byCode.get('MISSING_VALUE')).toBeDefined()
    expect(byCode.get('UNDECLARED_COLUMN')).toBe('column "extra"')
    expect(byCode.has('ABOVE_MAX')).toBe(false)
  })

  it('reports an out-of-range upper bound', async () => {
    expect(await findingCodes({ ...inline([{ price: 100 }]), columns: [{ name: 'price', type: 'number', max: 10 }] })).toEqual(['ABOVE_MAX'])
  })

  it('allows undeclared columns when strictColumns is false and null for optional columns', async () => {
    const rows = [{ ticker: 'AAA', price: 1, currency: 'USD', shares: null, decided_at: 1, available_at: 0, extra: 'x' }]
    expect(await findingCodes(inline(rows, { strictColumns: false }))).toEqual([])
  })

  it('lists the first findings and counts the rest when a dataset has many', async () => {
    booted = await bootVerify({ config: { maxFindings: 3 } })
    const rows = Array.from({ length: 5 }, () => ({ ticker: 'AAA', price: -1, currency: 'USD', decided_at: 1, available_at: 0 }))
    const result = await booted.verifiers.verifyDetailed('data', inline(rows), callOptions())
    expect(result.findings.map(finding => finding.code)).toEqual(['BELOW_MIN', 'BELOW_MIN', 'FINDINGS_OMITTED'])
    expect(result.findings[2]?.message).toBe('3 more findings were omitted')
  })

  it('rejects an empty dataset', async () => {
    expect(await findingCodes(inline([]))).toEqual(['EMPTY_DATASET'])
  })

  it('rejects a value that became available after the decision made from it', async () => {
    const rows = [{ ticker: 'AAA', price: 1, currency: 'USD', decided_at: '2024-01-01', available_at: '2024-01-02' }]
    expect(await findingCodes(inline(rows, { lookahead: { decisionColumn: 'decided_at', availableColumn: 'available_at' } }))).toEqual(['LOOKAHEAD'])
  })

  it('reports lookahead columns that are not timestamps', async () => {
    const rows = [{ ticker: 'AAA', price: 1, currency: 'USD', decided_at: '2024-01-01', available_at: '2024-01-01' }]
    expect(await findingCodes(inline(rows, { lookahead: { decisionColumn: 'ticker', availableColumn: 'available_at' } }))).toEqual(['LOOKAHEAD_UNCHECKABLE'])
  })

  it('rejects a dataset that dropped an entity delisted during the period', async () => {
    const survivorship = { entityColumn: 'ticker', periodStart: 1_704_067_200_000, periodEnd: '2024-12-31', universe: [{ id: 'AAA' }, { id: 'ZZZ', delistedAt: '2024-06-30' }, { id: 'OLD', delistedAt: 1_000 }, { id: 'FUT', delistedAt: '2030-01-01' }] }
    const rows = [{ ticker: 'AAA', price: 1, currency: 'USD', decided_at: 1, available_at: 0 }]
    booted = await bootVerify()
    const result = await booted.verifiers.verifyDetailed('data', inline(rows, { survivorship }), callOptions())
    expect(result.findings).toEqual([{ code: 'SURVIVORSHIP', message: '"ZZZ" left the universe during the period but is absent from the data', location: 'entity "ZZZ"' }])
  })

  it('reports a survivorship period that is not a pair of timestamps', async () => {
    const rows = [{ ticker: 'AAA', price: 1, currency: 'USD', decided_at: 1, available_at: 0 }]
    const survivorship = { entityColumn: 'ticker', periodStart: 'soon', periodEnd: 'later', universe: [{ id: 'AAA' }] }
    expect(await findingCodes(inline(rows, { survivorship }))).toEqual(['SURVIVORSHIP_UNCHECKABLE'])
  })

  it('reads JSON and JSON Lines files from the environment and labels the source with the relative path', async () => {
    const rows = VALID_ROWS.map(row => JSON.stringify(row))
    const files = { 'data/prices.json': JSON.stringify(VALID_ROWS), 'data/prices.jsonl': `${rows.join('\n')}\n\n` }
    booted = await bootVerify({ files })
    for (const [path, format] of [['data/prices.json', 'json'], ['data/prices.jsonl', 'jsonl']] as const) {
      const result = await booted.verifiers.verifyDetailed('data', { data: { kind: 'file', path, format }, columns: COLUMNS }, callOptions({ claim: `Valid ${path}` }))
      expect(result.status).toBe('supported')
      const [link] = booted.ctx.evidence.linksOf(result.claimId)
      expect(booted.ctx.evidence.getSource(link!.sourceId)?.locator).toBe(path)
    }
  })

  it('rejects a file that is not valid in its declared format or not an array of flat records', async () => {
    booted = await bootVerify({ files: { 'bad.json': '{oops', 'bad.jsonl': '{"a":1}\n{oops', 'nested.json': '[{"a":{"b":1}}]', 'object.json': '{"a":1}' } })
    for (const [path, format] of [['bad.json', 'json'], ['bad.jsonl', 'jsonl'], ['nested.json', 'json'], ['object.json', 'json']] as const) {
      expect(await rejectedCode(booted.verifiers.verify('data', { data: { kind: 'file', path, format }, columns: COLUMNS }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
    }
  })

  it('surfaces an unreadable file as an error', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('data', { data: { kind: 'file', path: 'missing.json', format: 'json' }, columns: COLUMNS }, callOptions()))).toBe('VERIFY_FILE_UNREADABLE')
  })

  it('leaves a dataset above the row bound unverified', async () => {
    booted = await bootVerify({ config: { maxDataRows: 1 } })
    const result = await booted.verifiers.verifyDetailed('data', inline(VALID_ROWS), callOptions())
    expect(result).toMatchObject({ status: 'unverified' })
    expect(result.findings[0]?.code).toBe('TOO_MANY_ROWS')
  })

  it.each([
    ['an absolute path', { data: { kind: 'file', path: '/etc/prices.json', format: 'json' }, columns: COLUMNS }],
    ['a parent directory path', { data: { kind: 'file', path: '../prices.json', format: 'json' }, columns: COLUMNS }],
    ['a Windows path', { data: { kind: 'file', path: 'C:\\prices.json', format: 'json' }, columns: COLUMNS }],
    ['no columns', inline([], { columns: [] })],
    ['a nested cell', inline([{ a: { b: 1 } }])],
  ])('rejects %s', async (_name, artifact) => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('data', artifact, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
  })
})
