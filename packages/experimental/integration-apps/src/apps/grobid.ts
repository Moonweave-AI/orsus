/**
 * GROBID REST API app definition: service liveness and structured text parsing for citations, dates, affiliations, and author names.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppHttp, AppResponse, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  // Postcodes, page numbers, and issue numbers stay the text the paper prints.
  parseTagValue: false,
})

function badAnswer(status: number, cause?: unknown): IntegrationError {
  return new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
    cause, problem: 'bad-answer', status,
  })
}

function asArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Text of an XML attribute, or undefined when the element lacks it. */
function attribute(node: unknown, name: string): string | undefined {
  const value = asRecord(node)?.[`@_${name}`]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node).trim()
  const record = asRecord(node)
  if (record === undefined) return ''
  if (typeof record['#text'] === 'string' || typeof record['#text'] === 'number') return String(record['#text']).trim()
  const parts: string[] = []
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith('@_')) continue
    for (const entry of asArray(value)) {
      const part = textOf(entry)
      if (part !== '') parts.push(part)
    }
  }
  return parts.join(' ').trim()
}

function parseXml(raw: string, status: number): Record<string, unknown> {
  const trimmed = raw.trim()
  if (trimmed === '' || !trimmed.startsWith('<')) throw badAnswer(status)
  try {
    // Wrap fragment responses so multiple sibling elements parse into a single root.
    const wrapped = trimmed.startsWith('<?xml') ? trimmed : `<root>${trimmed}</root>`
    const parsed: unknown = xmlParser.parse(wrapped)
    const record = asRecord(parsed)
    if (record === undefined) throw badAnswer(status)
    return asRecord(record['root']) ?? record
  } catch (error: unknown) {
    if (error instanceof IntegrationError) throw error
    throw badAnswer(status, error)
  }
}

function extractPerson(node: unknown): { forenames: string[]; surname: string; full: string } | undefined {
  const record = asRecord(node)
  if (record === undefined) return undefined
  const forenames = asArray(record['forename']).map(textOf).filter(Boolean)
  const surname = textOf(record['surname'])
  const full = [...forenames, ...surname === '' ? [] : [surname]].join(' ').trim()
  if (full === '') return undefined
  return { forenames, surname, full }
}

function extractBiblStruct(node: unknown) {
  const record = asRecord(node)
  if (record === undefined) return undefined
  const analytic = asRecord(record['analytic'])
  const monogr = asRecord(record['monogr'])
  const imprint = asRecord(monogr?.['imprint'])
  const title = textOf(analytic?.['title']) || textOf(monogr?.['title'])
  const venue = analytic !== undefined ? textOf(monogr?.['title']) : ''
  const rawAuthors = [...asArray(analytic?.['author']), ...asArray(monogr?.['author'])]
  const authors = rawAuthors
    .map(author => extractPerson(asRecord(author)?.['persName'])?.full ?? textOf(author))
    .filter(Boolean)
  const dateNode = asRecord(imprint?.['date'])
  const date = typeof dateNode?.['@_when'] === 'string' ? dateNode['@_when'] : textOf(imprint?.['date'])
  const idnos = [...asArray(analytic?.['idno']), ...asArray(monogr?.['idno'])]
  const doiNode = idnos.find(entry => attribute(entry, 'type')?.toUpperCase() === 'DOI')
  const doi = textOf(doiNode)
  const scopes = asArray(imprint?.['biblScope'])
  const volume = textOf(scopes.find(entry => asRecord(entry)?.['@_unit'] === 'volume'))
  const issue = textOf(scopes.find(entry => asRecord(entry)?.['@_unit'] === 'issue'))
  const pageNode = asRecord(scopes.find(entry => asRecord(entry)?.['@_unit'] === 'page'))
  const from = attribute(pageNode, 'from')
  const to = attribute(pageNode, 'to')
  const pages = from !== undefined && to !== undefined
    ? `${from}-${to}`
    : textOf(pageNode)
  return {
    title,
    authors,
    ...venue === '' ? {} : { venue },
    ...date === '' ? {} : { date },
    ...doi === '' ? {} : { doi },
    ...volume === '' ? {} : { volume },
    ...issue === '' ? {} : { issue },
    ...pages === '' ? {} : { pages },
  }
}

const consolidateSchema = z.union([z.literal(0), z.literal(1), z.literal(2)])
  .default(0)
  .describe('Citation consolidation: 0 disables lookup, 1 adds metadata, 2 adds DOI only')

function citationHeaders(format: 'tei' | 'bibtex'): Readonly<Record<string, string>> {
  return { accept: format === 'bibtex' ? 'application/x-bibtex' : 'application/xml' }
}

function assertBibtexText(response: AppResponse): string {
  const raw = response.text().trim()
  if (raw === '' || !raw.startsWith('@')) throw badAnswer(response.status)
  return raw
}

async function parseNames(http: AppHttp, path: string, text: string) {
  const response = await http.send({
    method: 'POST',
    path,
    form: { names: text },
    headers: { accept: 'application/xml' },
  })
  const raw = response.text().trim()
  const parsed = parseXml(raw, response.status)
  const people = asArray(parsed['persName'])
    .map(extractPerson)
    .filter((person): person is NonNullable<typeof person> => person !== undefined)
  if (people.length === 0) throw badAnswer(response.status)
  return { data: { names: people, tei: clip(raw, 10_000) } }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'service.status',
    title: { en: 'Check service status', zh: '查看服务状态' },
    description: 'Check whether the GROBID server is alive and read its version string.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http }) {
      const alive = await http.send({ path: 'api/isalive', headers: { accept: 'text/plain' } })
      const ready = alive.text().trim() === 'true'
      if (!ready) throw badAnswer(alive.status)
      const versionResponse = await http.send({ path: 'api/version', headers: { accept: 'text/plain' }, accept: [404] })
      const version = versionResponse.status === 200 ? versionResponse.text().trim() : ''
      return { data: { alive: ready, version } }
    },
  }),
  operation({
    id: 'citations.parse',
    title: { en: 'Parse a citation', zh: '解析单条引文' },
    description: 'Parse one raw bibliographic reference string into structured fields (title, authors, venue, date, DOI, pages) or BibTeX via GROBID.',
    effect: 'read',
    input: z.strictObject({
      citation: z.string().min(1).describe('Raw bibliographic citation string'),
      format: z.enum(['tei', 'bibtex']).default('tei').describe('Output format: tei parses structured fields and TEI XML; bibtex returns BibTeX'),
      consolidate: consolidateSchema,
    }),
    async run({ http }, input) {
      const response = await http.send({
        method: 'POST',
        path: 'api/processCitation',
        form: { citations: input.citation, consolidateCitations: String(input.consolidate) },
        headers: citationHeaders(input.format),
      })
      if (input.format === 'bibtex') {
        const clipped = clip(assertBibtexText(response), 20_000)
        return { data: { format: 'bibtex', title: '', text: clipped, bibtex: clipped } }
      }
      const raw = response.text().trim()
      const parsed = parseXml(raw, response.status)
      const citation = extractBiblStruct(parsed['biblStruct'])
      if (citation === undefined) throw badAnswer(response.status)
      const clipped = clip(raw, 20_000)
      return { data: { format: 'tei', ...citation, text: clipped, tei: clipped } }
    },
  }),
  operation({
    id: 'citations.parse-list',
    title: { en: 'Parse a citation list', zh: '批量解析引文' },
    description: 'Parse multiple raw bibliographic reference strings in one GROBID call into structured citation objects or BibTeX.',
    effect: 'read',
    input: z.strictObject({
      citations: z.array(z.string().min(1)).min(1).max(100).describe('List of raw bibliographic citation strings'),
      format: z.enum(['tei', 'bibtex']).default('tei').describe('Output format: tei or bibtex'),
      consolidate: consolidateSchema,
    }),
    async run({ http, maxItems }, input) {
      const params = new URLSearchParams()
      for (const citation of input.citations) params.append('citations', citation)
      params.append('consolidateCitations', String(input.consolidate))
      const response = await http.send({
        method: 'POST',
        path: 'api/processCitationList',
        body: { type: 'application/x-www-form-urlencoded', data: params.toString() },
        headers: citationHeaders(input.format),
      })
      if (input.format === 'bibtex') {
        return { data: { format: 'bibtex', count: input.citations.length, bibtex: clip(assertBibtexText(response), 40_000) } }
      }
      const raw = response.text().trim()
      const parsed = parseXml(raw, response.status)
      const listBibl = asRecord(parsed['listBibl'])
      const structs = asArray(listBibl?.['biblStruct'] ?? parsed['biblStruct'])
        .map(extractBiblStruct)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
      if (structs.length === 0) throw badAnswer(response.status)
      return {
        more: structs.length > maxItems,
        data: structs.slice(0, maxItems),
      }
    },
  }),
  operation({
    id: 'dates.parse',
    title: { en: 'Parse a date string', zh: '解析日期文本' },
    description: 'Normalize a raw date string from a paper or reference into ISO-8601 form via GROBID.',
    effect: 'read',
    input: z.strictObject({
      text: z.string().min(1).describe('Raw date string such as "September 16th, 2001"'),
    }),
    async run({ http }, { text }) {
      const response = await http.send({
        method: 'POST',
        path: 'api/processDate',
        form: { date: text },
        headers: { accept: 'application/xml' },
      })
      const raw = response.text().trim()
      const parsed = parseXml(raw, response.status)
      const dateNode = asRecord(parsed['date'])
      if (dateNode === undefined) throw badAnswer(response.status)
      const normalized = typeof dateNode['@_when'] === 'string' ? dateNode['@_when'] : ''
      return { data: { input: text, normalized, tei: clip(raw, 4_000) } }
    },
  }),
  operation({
    id: 'affiliations.parse',
    title: { en: 'Parse affiliations', zh: '解析机构与地址' },
    description: 'Parse a raw author affiliation and address string into institution names, city, and country via GROBID.',
    effect: 'read',
    input: z.strictObject({
      text: z.string().min(1).describe('Raw affiliation and address block'),
    }),
    async run({ http }, { text }) {
      const response = await http.send({
        method: 'POST',
        path: 'api/processAffiliations',
        form: { affiliations: text },
        headers: { accept: 'application/xml' },
      })
      const raw = response.text().trim()
      const parsed = parseXml(raw, response.status)
      const nodes = asArray(parsed['affiliation'])
      if (nodes.length === 0) throw badAnswer(response.status)
      const affiliations = nodes.map((node) => {
        const record = asRecord(node)
        const address = asRecord(record?.['address'])
        const organizations = asArray(record?.['orgName']).map(textOf).filter(Boolean)
        const city = textOf(address?.['settlement'])
        const country = textOf(address?.['country'])
        const postCode = textOf(address?.['postCode'])
        return {
          organizations,
          ...city === '' ? {} : { city },
          ...country === '' ? {} : { country },
          ...postCode === '' ? {} : { postCode },
        }
      })
      return { data: { affiliations, tei: clip(raw, 10_000) } }
    },
  }),
  operation({
    id: 'names.parse-header',
    title: { en: 'Parse header author names', zh: '解析文首作者姓名' },
    description: 'Parse a raw sequence of author names from a document header into forenames and surnames via GROBID.',
    effect: 'read',
    input: z.strictObject({
      text: z.string().min(1).describe('Raw author names from a paper header'),
    }),
    run: ({ http }, { text }) => parseNames(http, 'api/processHeaderNames', text),
  }),
  operation({
    id: 'names.parse-citation',
    title: { en: 'Parse citation author names', zh: '解析引文作者姓名' },
    description: 'Parse a raw sequence of author names from a bibliographic reference into forenames and surnames via GROBID.',
    effect: 'read',
    input: z.strictObject({
      text: z.string().min(1).describe('Raw author names from a citation'),
    }),
    run: ({ http }, { text }) => parseNames(http, 'api/processCitationNames', text),
  }),
]

const presentation: AppPresentation = {
  accent: '#2980b9',
  views: [
    {
      id: 'status',
      title: { en: 'Service status', zh: '服务状态' },
      operation: 'service.status',
      input: {},
      empty: { en: 'No status reported', zh: '未报告服务状态' },
    },
  ],
  results: {
    'service.status': {
      kind: 'table',
      columns: [
        { field: 'alive', label: { en: 'Ready', zh: '就绪' } },
        { field: 'version', label: { en: 'Version', zh: '版本' } },
      ],
    },
    'citations.parse': { kind: 'document', title: 'title', text: 'text', format: 'code' },
    'citations.parse-list': { kind: 'items', title: 'title', details: ['authors'] },
    'dates.parse': {
      kind: 'table',
      columns: [
        { field: 'input', label: { en: 'Input', zh: '原始文本' } },
        { field: 'normalized', label: { en: 'ISO date', zh: '标准日期' } },
      ],
    },
    'affiliations.parse': { kind: 'items', rows: 'affiliations', title: 'organizations' },
    'names.parse-header': { kind: 'items', rows: 'names', title: 'full', details: ['surname'] },
    'names.parse-citation': { kind: 'items', rows: 'names', title: 'full', details: ['surname'] },
  },
}

/** The GROBID app. */
export const grobid = defineApp({
  id: 'grobid',
  name: 'GROBID',
  summary: { en: 'Parse scholarly citations, dates, affiliations, and author names into structured TEI or BibTeX', zh: '将学术引文、日期、机构和作者姓名解析为结构化 TEI 或 BibTeX' },
  family: 'research',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:8070', defaultUrl: 'http://localhost:8070' },
  auth: [noAuth()],
  operations,
  presentation,
  examples: [
    { en: 'Parse this bibliography section into clean BibTeX entries', zh: '把这段参考文献解析成整洁的 BibTeX 条目' },
    { en: 'Extract institution names and countries from these author affiliations', zh: '从这些作者署名单位中提取机构名称和国家' },
    { en: 'Normalize messy publication dates from these citations into ISO format', zh: '将这些引文中的出版日期统一标准化为 ISO 格式' },
  ],
  tested: 'REST API (documentation of December 2026)',
  async check({ http }) {
    const alive = await http.send({ path: 'api/isalive', headers: { accept: 'text/plain' } })
    if (alive.text().trim() !== 'true') {
      throw new IntegrationError('The GROBID server is not ready', 'INTEGRATION_BAD_ANSWER', {
        problem: 'bad-answer', status: alive.status,
      })
    }
    const versionResponse = await http.send({ path: 'api/version', headers: { accept: 'text/plain' }, accept: [404] })
    const version = versionResponse.status === 200 ? versionResponse.text().trim() : ''
    return {
      account: version === '' ? 'GROBID' : `GROBID ${version}`,
      ...version === '' ? {} : { version },
    }
  },
})
