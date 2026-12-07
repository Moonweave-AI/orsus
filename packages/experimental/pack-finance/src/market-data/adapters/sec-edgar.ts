/**
 * Read-only point-in-time SEC EDGAR adapter covering full-text search, company submissions, and XBRL
 * companyfacts. Enforces `filingDate <= asOf` and XBRL `filed <= asOf` so restated numbers filed
 * after the cutoff never leak into historical analyses or backtests.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/adapters/sec-edgar
 */

import type { FinanceSpec } from '../../config.ts'
import { PackFinanceError } from '../../errors.ts'
import type { FinanceHttpClient } from '../http.ts'
import {
  createFinanceEvidenceSource,
  filterPointInTime,
  resolveAsOf,
  resolveDateBounds,
  resolveLimit,
} from '../pit.ts'
import type {
  SecCompanyFilingsRequest,
  SecCompanyFilingsResult,
  SecFilingHit,
  SecSearchRequest,
  SecSearchResult,
  SecXbrlFact,
  SecXbrlFactsRequest,
  SecXbrlFactsResult,
} from '../types.ts'

const DECODER = new TextDecoder()

function parseJsonObject(bytes: Uint8Array, label: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(DECODER.decode(bytes))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new PackFinanceError(`SEC EDGAR ${label} response must be a JSON object`, 'FINANCE_HTTP')
    }
    return parsed as Record<string, unknown>
  } catch (error: unknown) {
    if (error instanceof PackFinanceError) throw error
    throw new PackFinanceError(`SEC EDGAR ${label} returned malformed JSON`, 'FINANCE_HTTP', { cause: error })
  }
}

/**
 * Normalize a numeric SEC CIK to its canonical 10-digit zero-padded form.
 * @param rawCik - numeric CIK string with optional `CIK` prefix.
 * @returns 10-digit zero-padded CIK string.
 * @throws PackFinanceError `FINANCE_INPUT_INVALID` when `rawCik` is not 1 to 10 digits.
 */
export function normalizeSecCik(rawCik: string): string {
  const digits = rawCik.trim().replace(/^CIK/iu, '')
  if (!/^\d{1,10}$/u.test(digits)) {
    throw new PackFinanceError(`SEC CIK "${rawCik}" must consist of 1 to 10 digits`, 'FINANCE_INPUT_INVALID')
  }
  return digits.padStart(10, '0')
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && item.trim() !== '') return item.trim()
    }
  }
  return undefined
}

/**
 * Execute an SEC EDGAR full-text filing search bounded by `asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack configuration.
 * @param request - search query, optional form/CIK/date bounds, and `asOf`.
 * @returns filings filed on or before `asOf` plus point-in-time audit and SHA-256 evidence.
 */
export async function querySecSearchFilings(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: SecSearchRequest,
): Promise<SecSearchResult> {
  const query = request.query.trim()
  if (query === '') {
    throw new PackFinanceError('sec-edgar search query must be non-empty', 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'sec_search_filings')
  const bounds = resolveDateBounds(asOf, request.startDate, request.endDate, 'sec_search_filings')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.secEdgarSearch}/LATEST/search-index`)
  url.searchParams.set('q', query)
  url.searchParams.set('dateRange', 'custom')
  url.searchParams.set('enddt', bounds.endDate)
  if (bounds.startDate !== undefined) url.searchParams.set('startdt', bounds.startDate)
  if (request.forms !== undefined && request.forms.length > 0) {
    url.searchParams.set('forms', request.forms.map(item => item.trim()).filter(Boolean).join(','))
  }
  if (request.cik !== undefined && request.cik.trim() !== '') {
    url.searchParams.set('ciks', normalizeSecCik(request.cik))
  }

  const { response, retrievedAt } = await client.get({
    adapter: 'sec-edgar',
    url: url.href,
    signal: request.signal,
  })
  const payload = parseJsonObject(response.body, 'search-index')
  const hitsNode = asRecord(payload['hits'])
  const rawHits = Array.isArray(hitsNode?.['hits']) ? hitsNode['hits'] : []

  interface CandidateHit {
    readonly hit: SecFilingHit
    readonly rawDate: unknown
  }

  const candidates: CandidateHit[] = []
  for (const entry of rawHits) {
    const entryObj = asRecord(entry)
    const source = asRecord(entryObj?.['_source']) ?? entryObj
    if (source === undefined) continue
    const accessionNumber = stringOf(source['adsh']) ?? stringOf(source['accessionNumber']) ?? stringOf(entryObj?.['_id']) ?? ''
    const form = stringOf(source['form']) ?? stringOf(source['root_form']) ?? ''
    const rawDate = source['file_date'] ?? source['filingDate']
    const filingDate = stringOf(rawDate) ?? ''
    if (accessionNumber === '' || form === '') continue
    const cikRaw = firstString(source['ciks']) ?? stringOf(source['cik'])
    candidates.push({
      rawDate,
      hit: {
        accessionNumber,
        form,
        filingDate,
        ...(stringOf(source['period_ending']) === undefined ? {} : { reportDate: stringOf(source['period_ending']) }),
        ...(cikRaw !== undefined && /^\d{1,10}$/u.test(cikRaw) ? { cik: cikRaw.padStart(10, '0') } : {}),
        ...(firstString(source['display_names']) === undefined ? {} : { entityName: firstString(source['display_names']) }),
        ...(stringOf(source['file_description']) === undefined ? {} : { description: stringOf(source['file_description']) }),
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawDate)
  const filings = kept.slice(0, limit).map(item => item.hit)
  return {
    adapter: 'sec-edgar',
    filings,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'sec-edgar',
      url: url.href,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `SEC EDGAR full-text search "${query}" (as of ${asOf})`,
    }),
  }
}

/**
 * Fetch company filings from SEC EDGAR `submissions/CIK{cik}.json`, filtered strictly to `filingDate <= asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack configuration.
 * @param request - CIK, optional form filter, and `asOf`.
 * @returns point-in-time filtered company filings and evidence descriptor.
 */
export async function querySecCompanyFilings(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: SecCompanyFilingsRequest,
): Promise<SecCompanyFilingsResult> {
  const cik = normalizeSecCik(request.cik)
  const asOf = resolveAsOf(request.asOf, spec, 'sec_company_filings')
  const limit = resolveLimit(request.limit, spec)
  const allowedForms = request.forms !== undefined && request.forms.length > 0
    ? new Set(request.forms.map(item => item.trim().toUpperCase()).filter(Boolean))
    : undefined

  const url = `${spec.baseUrls.secEdgar}/submissions/CIK${cik}.json`
  const { response, retrievedAt } = await client.get({
    adapter: 'sec-edgar',
    url,
    signal: request.signal,
  })
  const payload = parseJsonObject(response.body, 'submissions')
  const entityName = stringOf(payload['name']) ?? `CIK ${cik}`
  const recent = asRecord(asRecord(payload['filings'])?.['recent'])
  const accessions = Array.isArray(recent?.['accessionNumber']) ? recent['accessionNumber'] : []
  const forms = Array.isArray(recent?.['form']) ? recent['form'] : []
  const filingDates = Array.isArray(recent?.['filingDate']) ? recent['filingDate'] : []
  const acceptanceDates = Array.isArray(recent?.['acceptanceDateTime']) ? recent['acceptanceDateTime'] : []
  const reportDates = Array.isArray(recent?.['reportDate']) ? recent['reportDate'] : []
  const descriptions = Array.isArray(recent?.['primaryDocDescription']) ? recent['primaryDocDescription'] : []

  interface CandidateFiling {
    readonly hit: SecFilingHit
    readonly rawDate: unknown
  }

  const candidates: CandidateFiling[] = []
  for (let index = 0; index < accessions.length; index += 1) {
    const accessionNumber = stringOf(accessions[index])
    const form = stringOf(forms[index])
    if (accessionNumber === undefined || form === undefined) continue
    if (allowedForms !== undefined && !allowedForms.has(form.toUpperCase())) continue
    const rawDate: unknown = filingDates[index] ?? acceptanceDates[index]
    const filingDate = stringOf(rawDate) ?? ''
    const reportDate = stringOf(reportDates[index])
    const description = stringOf(descriptions[index])
    candidates.push({
      rawDate,
      hit: {
        accessionNumber,
        form,
        filingDate,
        cik,
        entityName,
        ...(reportDate === undefined ? {} : { reportDate }),
        ...(description === undefined ? {} : { description }),
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawDate)
  const filings = kept.slice(0, limit).map(item => item.hit)
  return {
    adapter: 'sec-edgar',
    cik,
    entityName,
    filings,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'sec-edgar',
      url,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `SEC EDGAR submissions for ${entityName} (${cik}, as of ${asOf})`,
    }),
  }
}

/**
 * Fetch XBRL companyfacts from SEC EDGAR and filter every observation strictly by its `filed` date `<= asOf`
 * (never solely by fiscal period `end`), preventing restatement and filing-lag lookahead bias.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack configuration.
 * @param request - CIK, concept, optional taxonomy/unit, and `asOf`.
 * @returns point-in-time XBRL facts and evidence descriptor.
 */
export async function querySecXbrlFacts(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: SecXbrlFactsRequest,
): Promise<SecXbrlFactsResult> {
  const cik = normalizeSecCik(request.cik)
  const taxonomy = (request.taxonomy ?? 'us-gaap').trim()
  const concept = request.concept.trim()
  if (taxonomy === '' || concept === '') {
    throw new PackFinanceError('sec-edgar XBRL query requires non-empty taxonomy and concept', 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'sec_xbrl_facts')
  const limit = resolveLimit(request.limit, spec)
  const unitFilter = request.unit?.trim()

  const url = `${spec.baseUrls.secEdgar}/api/xbrl/companyfacts/CIK${cik}.json`
  const { response, retrievedAt } = await client.get({
    adapter: 'sec-edgar',
    url,
    signal: request.signal,
  })
  const payload = parseJsonObject(response.body, 'companyfacts')
  const entityName = stringOf(payload['entityName']) ?? `CIK ${cik}`
  const taxonomyNode = asRecord(asRecord(payload['facts'])?.[taxonomy])
  const conceptNode = asRecord(taxonomyNode?.[concept])
  const unitsNode = asRecord(conceptNode?.['units'])

  interface CandidateFact {
    readonly fact: SecXbrlFact
    readonly rawFiled: unknown
  }

  const candidates: CandidateFact[] = []
  if (unitsNode !== undefined) {
    for (const [unitName, rows] of Object.entries(unitsNode)) {
      if (unitFilter !== undefined && unitFilter !== '' && unitName !== unitFilter) continue
      if (!Array.isArray(rows)) continue
      for (const row of rows) {
        const obj = asRecord(row)
        if (obj === undefined) continue
        const value = obj['val']
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        const rawFiled = obj['filed']
        const filedDate = stringOf(rawFiled) ?? ''
        const periodEnd = stringOf(obj['end'])
        const periodStart = stringOf(obj['start'])
        const fy = typeof obj['fy'] === 'number' && Number.isInteger(obj['fy']) ? obj['fy'] : undefined
        const fp = stringOf(obj['fp'])
        const form = stringOf(obj['form'])
        const accn = stringOf(obj['accn'])
        candidates.push({
          rawFiled,
          fact: {
            taxonomy,
            concept,
            unit: unitName,
            value,
            filedDate,
            ...(periodEnd === undefined ? {} : { periodEnd }),
            ...(periodStart === undefined ? {} : { periodStart }),
            ...(fy === undefined ? {} : { fiscalYear: fy }),
            ...(fp === undefined ? {} : { fiscalPeriod: fp }),
            ...(form === undefined ? {} : { form }),
            ...(accn === undefined ? {} : { accessionNumber: accn }),
          },
        })
      }
    }
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawFiled)
  const facts = kept.slice(0, limit).map(item => item.fact)
  return {
    adapter: 'sec-edgar',
    cik,
    entityName,
    facts,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'sec-edgar',
      url,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `SEC XBRL ${taxonomy}:${concept} for ${entityName} (${cik}, as of ${asOf})`,
    }),
  }
}
