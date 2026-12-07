/** License-scoped article text and abstracts from NCBI's BioC API. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'

const ncbi = 'https://www.ncbi.nlm.nih.gov'
const pubmed = 'https://pubmed.ncbi.nlm.nih.gov'
const pmid = '[1-9][0-9]{0,11}'
const pmcid = /^PMC[1-9]\d{0,11}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function passages(value: unknown): readonly { info: Record<string, unknown>; text: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((raw) => {
    const entry = record(raw)
    const info = record(entry?.infons)
    const body = text(entry?.text)
    return info && body ? [{ info, text: body }] : []
  })
}

function documents(value: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Invalid NCBI BioC response')
  return value.flatMap((collection) => {
    const docs = record(collection)?.documents
    if (!Array.isArray(docs)) throw new Error('Invalid NCBI BioC document list')
    return docs.flatMap((raw) => {
      const document = record(raw)
      return document ? [document] : []
    })
  })
}

async function bioc(fetch: typeof globalThis.fetch, database: 'pmcoa' | 'pubmed', id: string): Promise<readonly Record<string, unknown>[]> {
  const endpoint = `${ncbi}/research/bionlp/RESTful/${database}.cgi/BioC_json/${id}/unicode`
  const response = await fetch(endpoint, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`NCBI BioC returned HTTP ${response.status}`)
  const body = await response.text()
  if (body.trimStart().startsWith('[Error] : No result can be found.')) return []
  return documents(JSON.parse(body))
}

function fullArticle(docs: readonly Record<string, unknown>[], id: string): ParsedFeedItem | undefined {
  for (const doc of docs) {
    const archive = text(doc.id)
    if (!archive || !pmcid.test(archive)) continue
    const blocks = passages(doc.passages)
    const front = blocks.find(block => block.info.type === 'front' && block.info['article-id_pmid'] === id
      && block.info['article-id_pmc'] === archive)
    const license = text(front?.info.license)
    if (!front || !license || !/\bCreative Commons Attribution License(?=[., (]|$)/i.test(license)
      || /non[ -]?commercial|no[ -]?deriv|share[ -]?alike|CC[ -]+BY[ -]+(?:NC|ND|SA)\b/i.test(license)) continue
    const authors = Object.entries(front.info).flatMap(([key, value]) => {
      const order = /^name_(\d+)$/.exec(key)?.[1]
      const name = /^surname:([^;]+)(?:;given-names:([^;]+))?$/.exec(text(value) ?? '')
      return order !== undefined && name?.[1] ? [{ order: Number(order), name: [name[2], name[1]].filter(Boolean).join(' ') }] : []
    }).sort((left, right) => left.order - right.order).map(author => author.name)
    const hasBody = blocks.some(block => block.info.type === 'paragraph' && typeof block.info.section_type === 'string'
      && !['ABSTRACT', 'REF', 'SUPPL', 'TITLE'].includes(block.info.section_type))
    if (!authors.length || !hasBody) continue
    const source = `https://pmc.ncbi.nlm.nih.gov/articles/${archive}/`
    const body = [front.text, authors.join(', '), source, license, ...blocks.filter(block => block !== front).map(block => block.text)]
    return { id, title: front.text, url: `${pubmed}/${id}/`, content: { text: body.join('\n\n'), format: 'text' } }
  }
  return undefined
}

const readArticle: LocalFeedReader = async ({ args, fetch }) => {
  const id = text(args.pmid)
  if (!id || !new RegExp(`^${pmid}$`).test(id)) throw new Error('Invalid PubMed ID')
  const full = fullArticle(await bioc(fetch, 'pmcoa', id), id)
  if (full) return [full]
  const doc = (await bioc(fetch, 'pubmed', id)).find(entry => entry.id === id)
  const blocks = passages(doc?.passages)
  const title = blocks.find(block => block.info.type === 'title')?.text
  if (!title) return []
  const summary = blocks.filter(block => block.info.type === 'abstract').map(block => block.text).join('\n\n')
  return [{ id, title, url: `${pubmed}/${id}/`, ...(summary && { summary }) }]
}

/** PubMed detail returns attributed CC BY text when the PMC record matches the exact PMID. */
export const pubMedArticle: NonNullable<FeedSourceOptions['detail']> = { input: 'id', command: {
  driver: 'local', browser: false, args: {}, networkOrigins: [ncbi], maxRequests: 2,
  input: { kind: 'account', argument: 'pmid', pattern: pmid }, parameters: [{ name: 'pmid', required: true }], read: readArticle,
} }
