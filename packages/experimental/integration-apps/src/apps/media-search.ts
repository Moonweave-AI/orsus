/** Metadata-only discovery. Results link to source pages without fetching assets or thumbnails. */
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AuthMethod, LocalText, OperationResult } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { publicRead } from './public-read.ts'

const input = z.strictObject({
  query: z.string().trim().min(1).max(256).describe('Keywords to send to this provider'),
  limit: z.number().int().min(1).max(20).default(10),
})
const title = z.string().nullish()
const label = (en: string, zh: string): LocalText => ({ en, zh })
const agent = 'Orsus/0.2 (https://github.com/Moonweave-AI/orsus)'
const initial = { query: 'Mount Rainier', limit: 5 }
type Search = (context: AppContext, query: string, limit: number) => Promise<OperationResult>

function app(
  id: string, name: string, url: string, accent: string, auth: AuthMethod, noun: string,
  summary: LocalText, search: Search,
): AppDefinition {
  const action = operation({
    id: noun + '.search', title: summary, input, effect: 'read', unscoped: true,
    description: `Search ${name} for ${noun} by keyword. Return source-page links and available credits and licenses. Preserve attribution links. Check the source before reuse.`,
    run: (context, args) => search(context, args.query, Math.min(args.limit, context.maxItems)),
  })
  return defineApp({
    id, name, family: 'design', cost: 'own-account', server: { kind: 'fixed', url },
    summary, auth: [auth], operations: [action], tested: `${name} search API · local metadata fixtures`,
    examples: [
      label(`Find mountain references on ${name}`, `在 ${name} 上查找山景参考`),
      label(`Search ${name} for architecture and include source links`, `在 ${name} 上搜索建筑作品并列出来源链接`),
    ],
    presentation: {
      accent,
      views: [{ id: 'mountains', title: label('Mount Rainier', '雷尼尔山'), empty: label('No matches', '没有匹配结果'),
        operation: action.id, input: initial }],
      results: { [action.id]: { kind: 'items', title: 'title', details: ['credit', 'license'], url: 'url' } },
    },
    async check(context) {
      await search(context, initial.query, 1)
      return { account: new URL(url).host }
    },
  })
}

type Reference = {
  title: string
  credit: string
  url: string
  profile?: string
  license?: string
  licenseUrl?: string
}

function page(rows: Reference[], limit: number, more: boolean): OperationResult {
  return { data: rows.slice(0, limit).map(row => ({ ...row, title: clip(row.title, 240), credit: clip(row.credit, 240) })),
    more: more || rows.length > limit }
}

const link = z.url({ protocol: /^https?$/u }).refine((value) => {
  if (!URL.canParse(value)) return false
  const parsed = new URL(value)
  return !parsed.username && !parsed.password
})

const openverse = app('openverse', 'Openverse', 'https://api.openverse.org', '#ffe033', noAuth(), 'images',
  label('Search openly licensed images', '搜索开放许可图片'), async ({ http }, query, limit) => {
    const result = await http.json(z.object({
      page_count: z.number(), results: z.array(z.object({
        title, creator: title, creator_url: link.nullish(), foreign_landing_url: link.nullish(),
        license: z.string(), license_version: title, license_url: link.nullish(),
      })),
    }), { path: 'v1/images/', query: { q: query, page_size: limit, mature: false }, headers: { 'user-agent': agent } })
    return page(result.results.flatMap(row => row.foreign_landing_url ? [{
      title: row.title || row.foreign_landing_url, credit: row.creator ?? '', url: row.foreign_landing_url,
      license: [row.license.toUpperCase(), row.license_version].filter(Boolean).join(' '),
      ...row.creator_url ? { profile: row.creator_url } : {},
      ...row.license_url ? { licenseUrl: row.license_url } : {},
    }] : []), limit, result.page_count > 1)
  })

const field = z.object({ value: z.string() }).optional()
const commonsInfo = z.object({ extmetadata: z.object({ Artist: field, LicenseShortName: field, LicenseUrl: field }).optional() })

/** Wikimedia Artist is HTML. Only a short plain-text credit leaves this adapter. */
function artist(value = ''): string {
  return value.slice(0, 4096).replace(/<[^>]*>/gu, ' ').replaceAll('&amp;', '&').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').replace(/\s+/gu, ' ').trim()
}

const commons = app('wikimedia-commons', 'Wikimedia Commons', 'https://commons.wikimedia.org', '#006699', noAuth(), 'files',
  label('Search Commons file descriptions', '搜索维基共享资源文件说明'), async ({ http }, query, limit) => {
    const result = await publicRead(http, 'Wikimedia Commons', z.union([z.object({ error: z.object({ code: z.string() }) }), z.object({
      batchcomplete: z.boolean(), continue: z.object({ gsroffset: z.number() }).optional(),
      query: z.object({ pages: z.array(z.object({
        pageid: z.number(), title: z.string(), index: z.number(), imageinfo: z.array(commonsInfo).optional(),
      })) }).optional(),
    })]), {
      path: 'w/api.php',
      query: { action: 'query', format: 'json', formatversion: 2, generator: 'search', gsrnamespace: 6,
        gsrsearch: query, gsrlimit: limit, prop: 'imageinfo', iiprop: 'extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl' },
    })
    if ('error' in result) {
      const busy = result.error.code === 'cirrussearch-too-busy-error'
      const local = busy
        ? label('Commons search is busy. Try again later.', '维基共享资源搜索繁忙，请稍后重试。')
        : label('Commons rejected this search. Check the keywords.', '维基共享资源拒绝了搜索请求，请检查关键词。')
      throw new IntegrationError(local.en, 'INTEGRATION_FAILED', { local, problem: busy ? 'server-error' : 'rejected' })
    }
    return page((result.query?.pages ?? []).sort((a, b) => a.index - b.index).map((row) => {
      const fields = row.imageinfo?.[0]?.extmetadata
      const license = fields?.LicenseShortName?.value
      const licenseUrl = link.safeParse(fields?.LicenseUrl?.value)
      return { title: row.title, url: `https://commons.wikimedia.org/?curid=${row.pageid}`, credit: artist(fields?.Artist?.value),
        ...license ? { license } : {}, ...licenseUrl.success ? { licenseUrl: licenseUrl.data } : {} }
    }), limit, result.continue !== undefined)
  })

const arena = app('arena', 'Are.na', 'https://api.are.na', '#595959',
  tokenAuth({ help: label('Use a personal access token from Are.na settings. Search requires Premium.', '使用 Are.na 设置中的个人访问令牌。搜索需要 Premium 订阅。') }),
  'blocks', label('Find image blocks on Are.na', '搜索 Are.na 图片块'), async ({ http }, query, limit) => {
    const result = await http.json(z.object({
      data: z.array(z.object({ id: z.number(), type: z.literal('Image'), title, user: z.object({ name: z.string() }).nullish() })),
      meta: z.object({ has_more_pages: z.boolean() }),
    }), { path: 'v3/search', query: { query, type: 'Image', per: limit } })
    return page(result.data.map(row => ({ title: row.title || `Are.na #${row.id}`, url: `https://www.are.na/block/${row.id}`,
      credit: 'Are.na', ...row.user ? { collector: row.user.name } : {} })), limit, result.meta.has_more_pages)
  })

const pexels = app('pexels', 'Pexels', 'https://api.pexels.com', '#05a081',
  tokenAuth({ prefix: '', help: label('Enter your Pexels API key without a prefix.', '填写 Pexels API 密钥，无需前缀。') }),
  'photos', label('Find photos on Pexels', '搜索 Pexels 摄影作品'), async ({ http }, query, limit) => {
    const result = await http.json(z.object({
      total_results: z.number(), photos: z.array(z.object({ alt: title, photographer: z.string(), photographer_url: link, url: link })),
    }), { path: 'v1/search', query: { query, per_page: limit } })
    return page(result.photos.map(row => ({
      title: row.alt || row.photographer, credit: `${row.photographer} · Pexels`, profile: row.photographer_url, url: row.url,
      license: 'Pexels', licenseUrl: 'https://www.pexels.com/license/',
    })), limit, result.total_results > limit)
  })

const referral = link.refine(value => new URL(value).hostname === 'unsplash.com').transform((value) => {
  const url = new URL(value)
  url.searchParams.set('utm_source', 'orsus')
  url.searchParams.set('utm_medium', 'referral')
  return url.href
})
const unsplash = app('unsplash', 'Unsplash', 'https://api.unsplash.com', '#111111',
  tokenAuth({ prefix: 'Client-ID ', help: label('Use your Unsplash application access key. Keep its secret key private.', '填写 Unsplash 应用的 Access Key，请勿填写 Secret Key。') }),
  'photos', label('Find photos on Unsplash', '搜索 Unsplash 摄影作品'), async ({ http }, query, limit) => {
    const links = z.object({ html: referral })
    const result = await http.json(z.object({
      total_pages: z.number(), results: z.array(z.object({
        alt_description: title, description: title, links, user: z.object({ name: z.string(), links }),
      })),
    }), { path: 'search/photos', headers: { 'accept-version': 'v1' }, query: { query, per_page: limit, content_filter: 'high' } })
    return page(result.results.map(row => ({
      title: row.alt_description || row.description || row.user.name, credit: `${row.user.name} · Unsplash`,
      url: row.links.html, profile: row.user.links.html, license: 'Unsplash', licenseUrl: referral.parse('https://unsplash.com/license'),
    })), limit, result.total_pages > 1)
  })

const sketchfab = app('sketchfab', 'Sketchfab', 'https://api.sketchfab.com', '#1caad9', noAuth(), 'models',
  label('Find 3D models on Sketchfab', '搜索 Sketchfab 三维模型'), async ({ http }, query, limit) => {
    const result = await http.json(z.object({
      next: z.string().nullish(), results: z.array(z.object({
        name: z.string(), viewerUrl: link, user: z.object({ displayName: z.string(), profileUrl: link }),
        license: z.object({ label: z.string() }).nullish(),
      })),
    }), { path: 'v3/search', query: { type: 'models', q: query, count: limit, restricted: false } })
    return page(result.results.map(row => ({ title: row.name, url: row.viewerUrl, credit: row.user.displayName,
      profile: row.user.profileUrl, ...row.license ? { license: row.license.label } : {} })), limit, Boolean(result.next))
  })

/** Fixed-host metadata search integrations. No asset downloads or publication operations. */
export const mediaSearchApps: AppDefinition[] = [openverse, commons, arena, pexels, unsplash, sketchfab]
