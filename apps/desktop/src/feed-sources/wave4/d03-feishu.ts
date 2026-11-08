/** Guest access to selected, publicly shared Feishu wiki documents. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const FEISHU = 'https://www.feishu.cn'
const WIKI_RESOURCE = 'https://[a-z0-9][a-z0-9-]{0,62}\\.feishu\\.cn/wiki/[A-Za-z0-9]{8,64}/?'
const WIKI_ORIGIN = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.feishu\.cn$/
const WIKI_PATH = /^\/wiki\/([A-Za-z0-9]{8,64})\/?$/
const MAX_PAGE_BYTES = 2 * 1024 * 1024
const MAX_TEXT = 32_000

async function readPublicWiki(page: IPage, input: unknown, detail: boolean) {
  const target = typeof input === 'string' ? URL.parse(input) : undefined
  const node = target && WIKI_PATH.exec(target.pathname)?.[1]
  if (!target || !node || !WIKI_ORIGIN.test(target.origin) || target.username || target.password || target.search || target.hash) {
    throw new Error('Invalid Feishu wiki URL')
  }
  const url = new URL(`/wiki/${node}`, target.origin)
  await page.goto(url.href)
  await page.wait({ selector: '[data-block-type="page"]' })
  const item = await page.evaluate(async ({ href, node, detail, maxPageBytes, maxText }) => {
    function record(value: unknown): Record<string, unknown> | undefined {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : undefined
    }
    const target = new URL(href)
    if (location.origin !== target.origin || location.pathname.replace(/\/$/, '') !== target.pathname) {
      throw new Error('Feishu opened a different wiki node')
    }
    const guest = record(Reflect.get(window, 'anonymousAccess'))
    const wiki = record(Reflect.get(window, 'current_space_wiki'))
    const state = record(Reflect.get(window, 'SERVER_DATA'))
    const meta = record(state?.meta)
    const token = wiki?.obj_token
    const title = typeof meta?.title === 'string' ? meta.title.trim() : ''
    if (guest?.isAnonymousAccess !== true || wiki?.wiki_token !== node || wiki.obj_type !== 22 || typeof token !== 'string'
      || !/^[A-Za-z0-9]{8,64}$/.test(token) || meta?.token !== token || meta.isPermitted !== true || meta.isDeleted !== false || !title) {
      throw new Error('Feishu did not grant public access to the selected wiki document')
    }

    const response = await fetch(target, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok || !response.body) throw new Error('Feishu document metadata unavailable')
    const stream = response.body.getReader()
    const decoder = new TextDecoder()
    let size = 0
    let html = ''
    try {
      for (;;) {
        const chunk = await stream.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > maxPageBytes) throw new Error('Feishu document response too large')
        html += decoder.decode(chunk.value, { stream: true })
      }
    } finally {
      await stream.cancel()
      stream.releaseLock()
    }
    html += decoder.decode()
    // The hydrated editor can discard the server-rendered modification timestamp.
    const encoded = /window\.__SSR_DOC_INFO__\s*=\s*JSON\.parse\(decodeURIComponent\('([^']+)'\)\)/.exec(html)?.[1]
    const info = encoded && record(JSON.parse(decodeURIComponent(encoded)))
    const changed = info && info.edit_timestamp
    if (!info || info.token !== token || typeof changed !== 'number' || !Number.isSafeInteger(changed)
      || changed < 1e9 || changed >= 1e10) throw new Error('Invalid Feishu document modification time')
    const base = { id: node, title, url: href, publishedAt: new Date(changed * 1000).toISOString() }
    if (!detail) return base

    const access = record(state?.anonymousLoginCheckInfo)
    if (access?.exemptScrollLoginPopup !== true || access.exemptCopyLoginPopup !== true) {
      throw new Error('Feishu requires sign-in to read this document body')
    }
    const model = /window\.DATA = Object\.assign\(\{\}, window\.DATA, \{ clientVars: Object\((\{[\s\S]+?\})\) \}\); window\.docxSSREditable/
      .exec(html)?.[1]
    const client = model && record(JSON.parse(model))
    const data = client && record(client.data)
    const blocks = data && record(data.block_map)
    if (!client || client.code !== 0 || !data || data.id !== token || !blocks || typeof data.has_more !== 'boolean') {
      throw new Error('Missing Feishu public document body')
    }
    const queue = [token]
    const visited = new Set<string>()
    const paragraphs: string[] = []
    let length = 0
    let truncated = data.has_more
    while (queue.length) {
      const id = queue.pop()
      if (!id || visited.has(id)) continue
      visited.add(id)
      const entry = record(blocks[id])
      const block = record(entry?.data)
      if (!block || entry?.id !== id || !Array.isArray(block.children)) {
        if (id === token) throw new Error('Missing Feishu document root')
        truncated = true
        continue
      }
      if (block.hidden === true) continue
      const lines = record(record(record(block.text)?.initialAttributedTexts)?.text)
      const text = lines && Object.values(lines).filter((line): line is string => typeof line === 'string').join('').replaceAll('\u200b', '').trim()
      if (id !== token && text) {
        const separator = paragraphs.length ? 2 : 0
        const remaining = maxText - length - separator
        if (text.length > remaining) {
          if (remaining > 0) paragraphs.push(text.slice(0, remaining))
          truncated = true
          break
        }
        paragraphs.push(text)
        length += text.length + separator
      }
      for (let index = block.children.length - 1; index >= 0; index--) {
        const child: unknown = block.children[index]
        if (typeof child === 'string') queue.push(child)
      }
    }
    const text = paragraphs.join('\n\n').trim()
    if (!text) throw new Error('Feishu public document has no readable text')
    return { ...base, content: { format: 'text', text, ...(truncated && { truncated: true }) } }
  }, { href: url.href, node, detail, maxPageBytes: MAX_PAGE_BYTES, maxText: MAX_TEXT })
  return [item]
}

function reader(detail: boolean): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Feishu public wiki requires a guest browser')
    return readPublicWiki(page, args.url, detail)
  }
}

const wikiCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  parameters: [{ name: 'url', required: true }],
  input: { kind: 'url', argument: 'url', pattern: WIKI_RESOURCE },
} as const

const readMetadata = reader(false)

/** Public wiki reads and selected subscriptions keyed by the publisher edit timestamp. */
export const feishuPublicWikiFeed = defineFeedSource('飞书知识库公开页', FEISHU, {
  F2: { ...wikiCommand, read: readMetadata },
  F5: { ...wikiCommand, read: readMetadata },
}, {
  detail: { input: 'url', command: { ...wikiCommand, read: reader(true) } },
})
