/** Read and append to pages from shared Notion content, the active Logseq graph and an authorized SiYuan workspace. */
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { noteGraph } from './note-links.ts'

const append = { en: 'Append block', zh: '追加区块' }
const text = z.string().min(1).max(2000).refine(value => value.trim() !== '')
const pages = { en: 'Pages', zh: '页面' }
const read = { en: 'Read page', zh: '读取页面' }
const title = z.string().trim().min(1).max(1024)
const offset = z.number().int().nonnegative().default(0)

function knowledge(spec: Pick<AppDefinition, 'name' | 'summary' | 'auth' | 'server' | 'operations' | 'check' | 'events'> & {
  id: string
  accent: string
}): AppDefinition {
  const { accent, ...definition } = spec
  return defineApp({
    ...definition, family: 'pages', cost: spec.server.kind === 'fixed' ? 'own-account' : 'free',
    presentation: {
      accent,
      scope: { title: pages, operation: 'pages.list', input: {}, value: 'id', label: 'title', parameter: 'id' },
      views: [{ id: 'pages', title: pages, operation: 'pages.list', input: {}, empty: { en: 'No pages', zh: '没有页面' } }],
      results: {
        'pages.list': { kind: 'items', title: 'title' },
        'pages.read': { kind: 'document', text: 'text', format: 'markdown' },
      },
    },
    examples: [
      { en: `List my ${spec.name} pages`, zh: `列出我的 ${spec.name} 页面` },
      { en: `Summarize the planning page in ${spec.name}`, zh: `总结 ${spec.name} 中的规划页面` },
    ],
    tested: 'Local HTTP fixtures',
  })
}

function document(title: string, text: string, truncated = false) {
  const excerpt = clip(text, 20_000)
  return { data: { title, text: excerpt }, more: truncated || text !== excerpt }
}

const headers = { 'Notion-Version': '2026-12-01' }
const notionId = z.string().regex(/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/iu)
const notionPage = z.object({
  id: notionId,
  last_edited_time: z.string().optional(),
  properties: z.record(z.string(), z.object({ title: z.array(z.object({ plain_text: z.string() })).optional() })),
})
const notion = knowledge({
  id: 'notion', name: 'Notion', accent: '#343434', server: { kind: 'fixed', url: 'https://api.notion.com', editable: true },
  summary: { en: 'Search shared pages and read Markdown', zh: '搜索已共享页面并读取 Markdown' },
  auth: [tokenAuth({ help: {
    en: 'Create a Notion internal connection with Read content and optional Insert content. Share the pages with it and paste its token.',
    zh: '在 Notion 创建具有读取内容权限的内部连接（如需追加，另授权插入内容），向它共享页面并粘贴令牌。',
  } })],
  events: {
    triggers: [{
      id: 'page.updated',
      title: { en: 'Shared page added or updated', zh: '共享页面新增或更新' },
      fields: {
        id: { en: 'Page ID', zh: '页面 ID' },
        title: { en: 'Page title', zh: '页面标题' },
      },
    }],
    async poll({ http, maxItems }, cursor) {
      const result = await http.json(z.object({ results: z.array(notionPage) }), {
        path: 'v1/search', method: 'POST', headers,
        json: { filter: { property: 'object', value: 'page' }, page_size: Math.min(50, maxItems) },
      })
      const entries = result.results.map((page) => {
        const pageTitle = Object.values(page.properties).find(prop => prop.title)?.title?.map(part => part.plain_text).join('') || page.id
        const stamp = page.last_edited_time ?? ''
        return { key: `${page.id}@${stamp}`, id: page.id, title: pageTitle, at: stamp ? Date.parse(stamp) : Date.now() }
      })
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const seen = new Set(previous)
      const events = cursor === undefined
        ? []
        : entries
          .filter(entry => !seen.has(entry.key))
          .map(entry => ({
            id: entry.key,
            trigger: 'page.updated',
            title: entry.title,
            subject: entry.id,
            at: Number.isFinite(entry.at) ? entry.at : Date.now(),
            data: { id: entry.id, title: entry.title },
          }))
      return {
        events,
        cursor: JSON.stringify([...new Set([...entries.map(item => item.key), ...previous])].slice(0, 200)),
      }
    },
  },
  async check({ http }) {
    const bot = await http.json(z.object({ id: notionId, name: title.nullish() }), { path: 'v1/users/me', headers })
    return { account: bot.name ?? bot.id }
  },
  operations: [
    operation({
      id: 'pages.list', title: pages, effect: 'read',
      description: 'Search shared Notion pages by optional title. Continue with nextCursor.',
      input: z.strictObject({ query: title.optional(), cursor: title.optional() }),
      async run({ http, maxItems }, { query, cursor }) {
        const result = await http.json(z.object({
          results: z.array(notionPage), has_more: z.boolean(), next_cursor: z.string().nullable(),
        }), {
          path: 'v1/search', method: 'POST', headers, json: {
            filter: { property: 'object', value: 'page' }, page_size: Math.min(100, maxItems),
            ...query ? { query } : {}, ...cursor ? { start_cursor: cursor } : {},
          },
        })
        return { more: result.has_more, data: result.results.slice(0, maxItems).map(page => ({
          id: page.id, nextCursor: result.next_cursor,
          title: Object.values(page.properties).find(prop => prop.title)?.title?.map(part => part.plain_text).join('') || page.id,
        })) }
      },
    }),
    operation({
      id: 'pages.read', title: read, effect: 'read', description: 'Read Notion Markdown by page ID. More indicates incomplete text.',
      input: z.strictObject({ id: notionId }),
      async run({ http }, { id }) {
        const page = await http.json(z.object({ markdown: z.string(), truncated: z.boolean() }), {
          path: 'v1/pages/{id}/markdown', headers, params: { id }, query: { markdown_version: 'v2' },
        })
        return document(id, page.markdown, page.truncated)
      },
    }),
    operation({
      id: 'pages.append', title: append, effect: 'write',
      description: 'Append one plain text paragraph to a shared Notion page with Insert content permission.',
      input: z.strictObject({ id: notionId, text }),
      preview: input => `Append paragraph to Notion page ${input.id}\n\n${input.text}`,
      async run({ http }, { id, text }) {
        const result = await http.json(z.object({ results: z.tuple([z.object({ id: notionId })]) }), {
          method: 'PATCH', path: 'v1/blocks/{id}/children', params: { id }, headers,
          json: { children: [{ type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: text } }] } }] },
        })
        return { data: { id, block: result.results[0].id } }
      },
    }),
  ],
})

const logseqPage = z.object({ name: title, originalName: title.optional() })
const block = z.object({ uuid: z.string().optional(), content: z.string(), children: z.array(z.unknown()).optional() })

function outline(tree: readonly z.infer<typeof block>[], ids?: Set<string>): string {
  const stack = tree.map(item => ({ item, depth: 0 })).reverse()
  const lines: string[] = []
  let length = 0
  while (length <= 20_000) {
    const next = stack.pop()
    if (next === undefined) break
    const { item, depth } = next
    if (item.uuid) ids?.add(item.uuid.toLowerCase())
    const line = '  '.repeat(depth) + '- ' + item.content
    lines.push(line)
    length += line.length + 1
    for (let i = (item.children?.length ?? 0) - 1; i >= 0; i--) {
      stack.push({ item: block.parse(item.children?.[i]), depth: depth + 1 })
    }
  }
  if (stack.length) lines.push('…')
  return lines.join('\n')
}

async function requireGraph(http: AppContext['http'], account: string): Promise<void> {
  await http.json(z.object({ name: z.literal(account) }), {
    method: 'POST', path: 'api', json: { method: 'logseq.App.getCurrentGraph', args: [] },
  })
}

const logseq = knowledge({
  id: 'logseq', name: 'Logseq', accent: '#087f8c',
  server: { kind: 'self-hosted', defaultUrl: 'http://127.0.0.1:12315', placeholder: 'http://127.0.0.1:12315' },
  summary: { en: 'Find pages and read nested blocks in the open graph', zh: '查找当前图谱中的页面并读取嵌套区块' },
  auth: [tokenAuth({ help: {
    en: 'Enable the Logseq local HTTP server, add an authorization token and open the graph.',
    zh: '启用 Logseq 本地 HTTP 服务，添加授权令牌并打开图谱。',
  } })],
  async check({ http }) {
    const graph = await http.json(z.object({ name: title }), {
      method: 'POST', path: 'api', json: { method: 'logseq.App.getCurrentGraph', args: [] },
    })
    return { account: graph.name }
  },
  operations: [
    operation({
      id: 'pages.list', title: pages, effect: 'read', description: 'List Logseq pages by optional name fragment and offset.',
      input: z.strictObject({ query: title.optional(), offset }),
      async run({ http, maxItems, connection }, { query, offset }) {
        await requireGraph(http, connection.account)
        const result = await http.json(z.array(logseqPage), {
          method: 'POST', path: 'api', json: { method: 'logseq.Editor.getAllPages', args: [] },
        })
        const matches = result.filter(row => !query || (row.originalName ?? row.name).toLowerCase().includes(query.toLowerCase()))
        return { more: matches.length > offset + maxItems, data: matches.slice(offset, offset + maxItems)
          .map(row => ({ id: row.name, title: row.originalName ?? row.name })) }
      },
    }),
    operation({
      id: 'pages.read', title: read, effect: 'read', description: 'Read the nested outline of a Logseq page by name. Pass an array of names, focus first, for cited references and backlinks within those pages.',
      input: z.strictObject({ id: z.union([title, z.array(title).min(1)]) }),
      async run({ http, connection, maxItems }, { id }) {
        async function readPage(name: string, ids?: Set<string>) {
          await requireGraph(http, connection.account)
          const result = await http.json(z.array(block), {
            method: 'POST', path: 'api', json: { method: 'logseq.Editor.getPageBlocksTree', args: [name] },
          })
          if (Array.isArray(id)) await requireGraph(http, connection.account)
          return outline(result, ids)
        }
        if (Array.isArray(id)) return noteGraph('logseq', id, maxItems, readPage)
        return document(id, await readPage(id))
      },
    }),
    operation({
      id: 'pages.append', title: append, effect: 'write',
      description: 'Append a block to an existing page in the connected Logseq graph by page name.',
      input: z.strictObject({ id: title, text }),
      preview: input => `Append block to Logseq page ${JSON.stringify(input.id)}\n\n${input.text}`,
      async run({ http, connection }, { id, text }) {
        await requireGraph(http, connection.account)
        const result = await http.json(z.object({ uuid: z.string().min(1) }), {
          method: 'POST', path: 'api', json: { method: 'logseq.Editor.appendBlockInPage', args: [id, text] },
        })
        return { data: { id, block: result.uuid } }
      },
    }),
  ],
})

const syId = z.string().regex(/^\d{14}-[a-z0-9]{7}$/u)
const success = z.object({ code: z.literal(0) })
const siyuan = knowledge({
  id: 'siyuan', name: 'SiYuan', accent: '#c34740',
  server: { kind: 'self-hosted', defaultUrl: 'http://127.0.0.1:6806', placeholder: 'http://127.0.0.1:6806' },
  summary: { en: 'List documents and read Markdown exports', zh: '列出思源笔记文档并读取 Markdown 导出内容' },
  auth: [tokenAuth({ prefix: 'Token ', help: {
    en: 'Copy the SiYuan API token from Settings → About. Use a trusted kernel address.',
    zh: '从思源笔记设置 → 关于复制 API 令牌，使用可信的内核地址。',
  } })],
  async check({ http, connection }) {
    await http.json(success.extend({ data: z.object({ notebooks: z.array(z.object({ id: syId })) }) }), {
      method: 'POST', path: 'api/notebook/lsNotebooks', json: {},
    })
    return { account: new URL(connection.baseUrl).host }
  },
  operations: [
    operation({
      id: 'pages.list', title: pages, effect: 'read', description: 'List SiYuan documents in path order from a zero-based offset.',
      input: z.strictObject({ offset }),
      async run({ http, maxItems }, { offset }) {
        const result = await http.json(success.extend({ data: z.array(z.object({ id: syId, hpath: title })) }), {
          method: 'POST', path: 'api/query/sql', json: {
            mode: 'readonly',
            stmt: `SELECT id, hpath FROM blocks WHERE type = 'd' ORDER BY hpath, id LIMIT ${maxItems + 1} OFFSET ${offset}`,
          },
        })
        return { more: result.data.length > maxItems, data: result.data.slice(0, maxItems).map(row => ({ id: row.id, title: row.hpath })) }
      },
    }),
    operation({
      id: 'pages.read', title: read, effect: 'read', description: 'Read a SiYuan document in Markdown by document ID. Pass an array of IDs, focus first, for raw Kramdown with cited block links and backlinks within those documents.',
      input: z.strictObject({ id: z.union([syId, z.array(syId).min(1)]) }),
      async run({ http, maxItems }, { id }) {
        if (Array.isArray(id)) {
          return noteGraph('siyuan', id, maxItems, async (name) => {
            const result = await http.json(success.extend({ data: z.object({ id: z.literal(name), kramdown: z.string() }) }), {
              method: 'POST', path: 'api/block/getBlockKramdown', json: { id: name },
            })
            return result.data.kramdown
          })
        }
        const result = await http.json(success.extend({ data: z.object({ hPath: z.string(), content: z.string() }) }), {
          method: 'POST', path: 'api/export/exportMdContent', json: { id },
        })
        return document(result.data.hPath, result.data.content)
      },
    }),
    operation({
      id: 'pages.append', title: append, effect: 'write',
      description: 'Append Markdown under a SiYuan document or block identified by its ID.',
      input: z.strictObject({ id: syId, text }),
      preview: input => `Append Markdown to SiYuan block ${input.id}\n\n${input.text}`,
      async run({ http }, { id, text }) {
        const inserted = z.object({ action: z.literal('insert'), id: syId })
        const transaction = z.object({ doOperations: z.tuple([inserted], inserted) })
        const result = await http.json(success.extend({
          data: z.tuple([transaction], transaction),
        }), {
          method: 'POST', path: 'api/block/appendBlock', json: { dataType: 'markdown', parentID: id, data: text },
        })
        return { data: { id, block: result.data[0].doOperations[0].id } }
      },
    }),
  ],
})

/** Knowledge connections for the app catalogue. */
export const knowledgeApps: readonly AppDefinition[] = [notion, logseq, siyuan]
