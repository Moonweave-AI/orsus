/**
 * Generic declarative adapter compiler for public, documented REST, GraphQL, Atom/RSS/JSON-Feed, and local bridge APIs.
 * Every product below is a pure data specification compiled through {@link compileDeclarativeApp} without per-product classes.
 * @module
 */

import { basicAuth, clip, defineApp, hmacMatches, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type {
  AppContext, AppDefinition, AppEvent, AppFamily, AppServer, AuthMethod, EventSource, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { decodeSyndication } from './syndication.ts'

/** Declarative authentication descriptor. */
export type DeclarativeAuthSpec =
  | { readonly kind: 'none' }
  | { readonly kind: 'bearer'; readonly help: LocalText }
  | { readonly kind: 'header'; readonly header: string; readonly prefix?: string; readonly help: LocalText }
  | { readonly kind: 'basic'; readonly help: LocalText }
  | { readonly kind: 'query-key'; readonly param: string; readonly help: LocalText }

/** Declarative row field extraction paths (dot-separated object path, first non-empty string/number wins). */
export interface DeclarativeRowMap {
  readonly id: readonly string[]
  readonly title: readonly string[]
  readonly url?: readonly string[]
  readonly detail?: readonly string[]
  readonly at?: readonly string[]
}

/** Declarative read or write operation specification. */
export type DeclarativeOperationSpec =
  | {
    readonly kind: 'feed'
    readonly id: string
    readonly title: LocalText
    readonly description: string
    readonly path: string
    readonly queryParam?: string
    readonly defaultQuery?: string
    readonly staticQuery?: Readonly<Record<string, string | number>>
  }
  | {
    readonly kind: 'rest-list'
    readonly id: string
    readonly title: LocalText
    readonly description: string
    readonly path: string
    readonly method?: 'GET' | 'POST'
    readonly itemsPath?: readonly string[]
    readonly queryParam?: string
    readonly defaultQuery?: string
    readonly staticQuery?: Readonly<Record<string, string | number>>
    readonly headers?: Readonly<Record<string, string>>
    readonly postBody?: JsonValue
    readonly row: DeclarativeRowMap
  }
  | {
    readonly kind: 'graphql-list'
    readonly id: string
    readonly title: LocalText
    readonly description: string
    readonly path: string
    readonly graphql: string
    readonly itemsPath: readonly string[]
    readonly searchVariable?: string
    readonly defaultSearch?: string
    readonly row: DeclarativeRowMap
  }
  | {
    readonly kind: 'rest-write'
    readonly id: string
    readonly title: LocalText
    readonly description: string
    readonly effect: 'write' | 'send'
    readonly path: string
    readonly method?: 'POST' | 'PATCH' | 'PUT'
    readonly fields: readonly {
      readonly key: string
      readonly description: string
      readonly maxLength?: number
    }[]
  }

/** Pure data specification of one product integration. */
export interface DeclarativeAppSpec {
  readonly id: string
  readonly name: string
  readonly family: AppFamily
  readonly cost: 'free' | 'own-account'
  readonly accent: string
  readonly mark: string
  readonly summary: LocalText
  readonly server: AppServer
  readonly auth: DeclarativeAuthSpec
  readonly operations: readonly [DeclarativeOperationSpec, ...DeclarativeOperationSpec[]]
  readonly triggerTitle?: LocalText
  readonly webhook?: boolean
  readonly examples?: readonly [LocalText, LocalText]
  readonly tested: string
}

type ProjectedRow = {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly detail: string
  readonly published: string | null
}

function readPath(record: unknown, dotted: string): unknown {
  let cursor: unknown = record
  for (const segment of dotted.split('.')) {
    if (Array.isArray(cursor)) {
      const idx = Number(segment)
      cursor = Number.isInteger(idx) && idx >= 0 ? cursor[idx] : cursor[0]
      if (segment !== '0' && !Number.isInteger(idx) && typeof cursor === 'object' && cursor !== null) {
        cursor = (cursor as Record<string, unknown>)[segment]
      }
      continue
    }
    if (typeof cursor !== 'object' || cursor === null) return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

function pickString(record: unknown, candidates: readonly string[] | undefined): string {
  if (candidates === undefined) return ''
  for (const path of candidates) {
    const raw = readPath(record, path)
    if (typeof raw === 'string' && raw.trim() !== '') return clip(raw.trim(), 500)
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  }
  return ''
}

function extractItems(root: unknown, itemsPath: readonly string[] | undefined): readonly unknown[] {
  let cursor: unknown = root
  for (const segment of itemsPath ?? []) {
    if (typeof cursor !== 'object' || cursor === null) return []
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  if (Array.isArray(cursor)) return cursor
  if (typeof cursor === 'object' && cursor !== null) return Object.values(cursor as Record<string, unknown>)
  return []
}

function projectRows(items: readonly unknown[], map: DeclarativeRowMap): ProjectedRow[] {
  const out: ProjectedRow[] = []
  for (const item of items) {
    const id = pickString(item, map.id)
    const title = pickString(item, map.title) || id
    if (title === '') continue
    const rawUrl = pickString(item, map.url)
    const url = rawUrl !== '' && URL.canParse(rawUrl) ? rawUrl : ''
    const detail = pickString(item, map.detail)
    const rawAt = pickString(item, map.at)
    const parsedAt = rawAt !== '' ? Date.parse(rawAt) : NaN
    out.push({
      id: id || title,
      title,
      url,
      detail,
      published: Number.isFinite(parsedAt) ? new Date(parsedAt).toISOString() : null,
    })
  }
  return out
}

function buildAuth(spec: DeclarativeAuthSpec): AuthMethod {
  switch (spec.kind) {
    case 'none':
      return noAuth()
    case 'bearer':
      return tokenAuth({ help: spec.help })
    case 'header':
      return tokenAuth({
        header: spec.header,
        ...(spec.prefix === undefined ? {} : { prefix: spec.prefix }),
        help: spec.help,
      })
    case 'basic':
      return basicAuth({ help: spec.help })
    case 'query-key': {
      const base = tokenAuth({ help: spec.help })
      return {
        ...base,
        authorize(request, values) {
          const url = new URL(request.url)
          url.searchParams.set(spec.param, values['token'] ?? '')
          return { ...request, url: url.href }
        },
      }
    }
  }
}

async function runReadSpec(
  context: AppContext,
  spec: Extract<DeclarativeOperationSpec, { readonly kind: 'feed' | 'rest-list' | 'graphql-list' }>,
  searchValue?: string,
): Promise<ProjectedRow[]> {
  if (spec.kind === 'feed') {
    const queryValue = (searchValue ?? spec.defaultQuery ?? '').trim()
    const query: Record<string, string | number | undefined> = {
      ...spec.staticQuery,
      ...(spec.queryParam !== undefined && queryValue !== '' ? { [spec.queryParam]: queryValue } : {}),
    }
    const response = await context.http.send({
      path: spec.path,
      query,
      headers: {
        accept: 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json',
      },
    })
    const decoded = decodeSyndication(response.text())
    const needle = spec.queryParam === undefined && queryValue !== '' ? queryValue.toLowerCase() : ''
    const filtered = needle === '' ? decoded : decoded.filter(item => item.title.toLowerCase().includes(needle))
    return filtered.map(item => ({
      id: item.id,
      title: item.title,
      url: item.url,
      detail: '',
      published: item.published,
    }))
  }
  if (spec.kind === 'graphql-list') {
    const term = (searchValue ?? spec.defaultSearch ?? '').trim()
    const variables: Record<string, JsonValue> = spec.searchVariable !== undefined && term !== ''
      ? { [spec.searchVariable]: term }
      : {}
    const payload = await context.http.json(z.record(z.string(), z.unknown()), {
      method: 'POST',
      path: spec.path,
      json: { query: spec.graphql, variables },
    })
    if (Array.isArray(payload['errors']) && payload['errors'].length > 0 && payload['data'] == null) {
      throw new IntegrationError('GraphQL server returned an error response', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
    }
    return projectRows(extractItems(payload, spec.itemsPath), spec.row)
  }
  const queryValue = (searchValue ?? spec.defaultQuery ?? '').trim()
  const query: Record<string, string | number | undefined> = {
    ...spec.staticQuery,
    ...(spec.queryParam !== undefined && queryValue !== '' ? { [spec.queryParam]: queryValue } : {}),
  }
  const method = spec.method ?? 'GET'
  const raw = await context.http.json(z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]), {
    method,
    path: spec.path,
    query,
    ...(spec.headers === undefined ? {} : { headers: spec.headers }),
    ...(method === 'POST' ? { json: spec.postBody ?? {} } : {}),
  })
  const rows = projectRows(extractItems(raw, spec.itemsPath), spec.row)
  const needle = spec.queryParam === undefined && queryValue !== '' ? queryValue.toLowerCase() : ''
  return needle === ''
    ? rows
    : rows.filter(row => row.title.toLowerCase().includes(needle) || row.detail.toLowerCase().includes(needle))
}

/**
 * Compile one declarative product specification into a validated {@link AppDefinition}.
 * @param spec - pure product specification.
 * @returns compiled app definition ready for `ctx.integrations.registerApp`.
 */
export function compileDeclarativeApp(spec: DeclarativeAppSpec): AppDefinition {
  const primarySpec = spec.operations[0]
  if (primarySpec.kind === 'rest-write') {
    throw new Error(`Declarative app ${spec.id} must declare a read operation first`)
  }
  const results: Record<string, ResultView> = {}
  const drafts: Record<string, { readonly kind: 'message'; readonly to: readonly string[]; readonly text: string }> = {}
  const operations: OperationDefinition[] = spec.operations.map((opSpec) => {
    if (opSpec.kind === 'rest-write') {
      const shape: Record<string, z.ZodType<string>> = {}
      for (const field of opSpec.fields) {
        shape[field.key] = z.string().min(1).max(field.maxLength ?? 4000).describe(field.description)
      }
      if (opSpec.effect === 'send') {
        const firstKey = opSpec.fields[0]?.key ?? 'target'
        const lastKey = opSpec.fields.at(-1)?.key ?? firstKey
        drafts[opSpec.id] = { kind: 'message', to: [firstKey], text: lastKey }
      }
      return operation({
        id: opSpec.id,
        title: opSpec.title,
        description: opSpec.description,
        effect: opSpec.effect,
        input: z.strictObject(shape),
        preview: (input) => {
          const lines = opSpec.fields.map(field => `${field.key}: ${String((input as Record<string, string | number | boolean | undefined>)[field.key] ?? '')}`)
          return `${spec.name} · ${opSpec.title.en}\n\n${lines.join('\n')}`
        },
        async run({ http }, input) {
          const response = await http.json(z.record(z.string(), z.unknown()), {
            method: opSpec.method ?? 'POST',
            path: opSpec.path,
            json: input,
          })
          const receipt = typeof response['id'] === 'string' || typeof response['id'] === 'number'
            ? String(response['id'])
            : 'ok'
          return { data: { ok: true, receipt } }
        },
      })
    }
    results[opSpec.id] = {
      kind: 'items',
      title: 'title',
      ...(opSpec.kind !== 'feed' && opSpec.row.detail !== undefined ? { details: ['detail'] } : {}),
      url: 'url',
      at: 'published',
    }
    return operation({
      id: opSpec.id,
      title: opSpec.title,
      description: opSpec.description,
      effect: 'read',
      input: z.strictObject({
        query: z.string().max(200).optional().describe(`Optional search or filter query for ${spec.name}`),
      }),
      async run(context, input) {
        const rows = await runReadSpec(context, opSpec, input.query)
        return {
          data: rows.slice(0, context.maxItems),
          more: rows.length > context.maxItems,
        }
      },
    })
  })

  const triggerId = spec.id === 'vscode' ? 'diagnostic.opened' : 'entry.published'
  const triggerTitle = spec.triggerTitle ?? {
    en: `New ${spec.name} item`,
    zh: `${spec.name} 新增条目`,
  }
  const events: EventSource = {
    triggers: [{
      id: triggerId,
      title: triggerTitle,
      fields: {
        title: { en: 'Title', zh: '标题' },
        url: { en: 'Link', zh: '链接' },
        detail: { en: 'Detail', zh: '详情' },
      },
    }],
    async poll(context, cursor) {
      const rows = await runReadSpec(context, primarySpec)
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const seen = new Set(previous)
      const now = Date.now()
      const updates: AppEvent[] = cursor === undefined
        ? []
        : rows
          .filter(row => !seen.has(row.id))
          .map(row => ({
            id: row.id,
            trigger: triggerId,
            title: row.title,
            subject: row.title,
            ...(row.url !== '' ? { url: row.url } : {}),
            at: row.published !== null ? Date.parse(row.published) : now,
            data: { title: row.title, url: row.url, detail: row.detail },
          }))
      const nextIds = [...new Set([...rows.map(row => row.id), ...previous])].slice(0, 250)
      return {
        events: updates.slice(0, context.maxItems),
        cursor: JSON.stringify(nextIds),
      }
    },
    ...(spec.webhook !== true
      ? {}
      : {
        webhook: {
          setup: {
            en: `Configure ${spec.name} to POST JSON event payloads signed with HMAC-SHA256 in x-orsus-signature.`,
            zh: `配置 ${spec.name} 向推送地址发送以 x-orsus-signature 头进行 HMAC-SHA256 签名的 JSON 事件。`,
          },
          verify: (delivery, secret) => hmacMatches(
            delivery.body,
            secret,
            delivery.headers['x-orsus-signature'] ?? delivery.headers['x-hub-signature-256'],
          ),
          read(delivery) {
            let parsed: unknown
            try {
              parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(delivery.body))
            } catch (error: unknown) {
              throw new IntegrationError('Malformed webhook JSON body', 'INTEGRATION_BAD_ANSWER', { cause: error })
            }
            const env = z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              url: z.string().optional().default(''),
              detail: z.string().optional().default(''),
            }).safeParse(parsed)
            if (!env.success) {
              throw new IntegrationError('Invalid webhook payload fields', 'INTEGRATION_BAD_ANSWER')
            }
            return [{
              id: env.data.id,
              trigger: triggerId,
              title: clip(env.data.title, 200),
              subject: clip(env.data.title, 120),
              ...(env.data.url !== '' ? { url: env.data.url } : {}),
              at: Date.now(),
              data: { title: env.data.title, url: env.data.url, detail: env.data.detail },
            }]
          },
        },
      }),
  }

  return defineApp({
    id: spec.id,
    name: spec.name,
    family: spec.family,
    cost: spec.cost,
    mark: spec.mark,
    summary: spec.summary,
    server: spec.server,
    auth: [buildAuth(spec.auth)],
    operations,
    events,
    presentation: {
      accent: spec.accent,
      views: [{
        id: 'overview',
        title: primarySpec.title,
        operation: primarySpec.id,
        input: {},
        empty: { en: 'No items visible right now', zh: '当前暂无可见条目' },
      }],
      results,
      ...(Object.keys(drafts).length > 0 ? { drafts } : {}),
    },
    examples: spec.examples ?? [
      { en: `Show recent items from ${spec.name}`, zh: `查看 ${spec.name} 的最新内容` },
      { en: `Search ${spec.name} and summarize matching entries`, zh: `搜索 ${spec.name} 并总结相关条目` },
    ],
    tested: spec.tested,
    async check(context) {
      const rows = await runReadSpec(context, primarySpec)
      return {
        account: new URL(context.connection.baseUrl).host,
        detail: { en: `${rows.length} items available`, zh: `可读取 ${rows.length} 条记录` },
      }
    },
  })
}

function feedSpec(params: {
  readonly id: string
  readonly name: string
  readonly family: AppFamily
  readonly accent: string
  readonly mark: string
  readonly url: string
  readonly path: string
  readonly summary: LocalText
  readonly queryParam?: string
  readonly defaultQuery?: string
  readonly staticQuery?: Readonly<Record<string, string | number>>
}): DeclarativeAppSpec {
  return {
    id: params.id,
    name: params.name,
    family: params.family,
    cost: 'free',
    accent: params.accent,
    mark: params.mark,
    summary: params.summary,
    server: { kind: 'fixed', url: params.url, editable: true },
    auth: { kind: 'none' },
    tested: 'Atom 1.0 / RSS 2.0 / JSON Feed 1.1',
    operations: [{
      kind: 'feed',
      id: 'entries.list',
      title: { en: 'Recent entries', zh: '最新条目' },
      description: `Read and filter recent public entries published by ${params.name}.`,
      path: params.path,
      ...(params.queryParam === undefined ? {} : { queryParam: params.queryParam }),
      ...(params.defaultQuery === undefined ? {} : { defaultQuery: params.defaultQuery }),
      ...(params.staticQuery === undefined ? {} : { staticQuery: params.staticQuery }),
    }],
  }
}

/** Declarative specifications covering VS Code and documented public APIs and feeds from the ecosystem review. */
export const declarativeSpecs: readonly DeclarativeAppSpec[] = [
  // 1. VS Code local bridge (Top-11 featured developer tool)
  {
    id: 'vscode',
    name: 'VS Code',
    family: 'code',
    cost: 'free',
    accent: '#007acc',
    mark: 'generic:code',
    summary: {
      en: 'Inspect open editors, workspace diagnostics and propose reviewed edits in VS Code.',
      zh: '查看 VS Code 已打开文件与工作区诊断，并提交经审核的代码修改建议。',
    },
    server: { kind: 'self-hosted', defaultUrl: 'http://127.0.0.1:27125', placeholder: 'http://127.0.0.1:27125' },
    auth: {
      kind: 'bearer',
      help: {
        en: 'Enable the Orsus VS Code extension local bridge and paste its session token.',
        zh: '启用 Orsus VS Code 扩展本地桥接，并粘贴会话令牌。',
      },
    },
    triggerTitle: { en: 'New workspace diagnostic', zh: '工作区新增诊断问题' },
    webhook: true,
    tested: 'Orsus VS Code local bridge HTTP JSON API',
    examples: [
      { en: 'List current TypeScript diagnostics in VS Code', zh: '列出 VS Code 当前的诊断错误' },
      { en: 'Check which files are open in my VS Code editor', zh: '查看 VS Code 当前打开了哪些文件' },
    ],
    operations: [
      {
        kind: 'rest-list',
        id: 'diagnostics.list',
        title: { en: 'Diagnostics', zh: '诊断列表' },
        description: 'List active problems, warnings and errors reported by language servers in the open VS Code workspace.',
        path: 'api/diagnostics',
        itemsPath: ['diagnostics'],
        queryParam: 'query',
        row: { id: ['id', 'file'], title: ['message'], detail: ['file', 'severity'], at: ['updatedAt'] },
      },
      {
        kind: 'rest-list',
        id: 'editors.list',
        title: { en: 'Open editors', zh: '已打开编辑器' },
        description: 'List open editor tabs, active selections and workspace relative paths in VS Code.',
        path: 'api/editors',
        itemsPath: ['editors'],
        row: { id: ['path'], title: ['path'], detail: ['language'] },
      },
      {
        kind: 'rest-write',
        id: 'diff.propose',
        title: { en: 'Propose edit', zh: '提交修改建议' },
        description: 'Open a reviewed diff preview in VS Code for a workspace-relative file without overwriting unsaved buffers.',
        effect: 'write',
        path: 'api/diffs',
        fields: [
          { key: 'path', description: 'Workspace-relative file path', maxLength: 500 },
          { key: 'replacement', description: 'Proposed replacement text for review', maxLength: 20_000 },
        ],
      },
    ],
  },

  // 2. Existing catalogue entries promoted to full working apps
  feedSpec({
    id: 'arxiv',
    name: 'arXiv',
    family: 'research',
    accent: '#b31b1b',
    mark: 'arxiv',
    url: 'https://export.arxiv.org',
    path: 'api/query',
    queryParam: 'search_query',
    defaultQuery: 'all:machine+learning',
    staticQuery: { max_results: 20, sortBy: 'submittedDate', sortOrder: 'descending' },
    summary: { en: 'Search arXiv preprints across physics, mathematics and computer science.', zh: '检索物理、数学与计算机领域的 arXiv 预印本论文。' },
  }),
  {
    id: 'openalex',
    name: 'OpenAlex',
    family: 'research',
    cost: 'free',
    accent: '#e34234',
    mark: 'generic:book',
    summary: { en: 'Query OpenAlex scholarly works, authors, venues and citation counts.', zh: '检索 OpenAlex 学术论文、作者、期刊与引用数据。' },
    server: { kind: 'fixed', url: 'https://api.openalex.org', editable: true },
    auth: { kind: 'none' },
    tested: 'OpenAlex REST API /works',
    operations: [{
      kind: 'rest-list',
      id: 'works.search',
      title: { en: 'Works', zh: '学术著作' },
      description: 'Search OpenAlex works by topic or title and return DOI links and publication dates.',
      path: 'works',
      itemsPath: ['results'],
      queryParam: 'search',
      defaultQuery: 'large language models',
      staticQuery: { 'per-page': 20 },
      row: { id: ['id'], title: ['display_name', 'title'], url: ['doi', 'id'], detail: ['publication_year'], at: ['publication_date'] },
    }],
  },
  {
    id: 'linear',
    name: 'Linear',
    family: 'tasks',
    cost: 'own-account',
    accent: '#5e6ad2',
    mark: 'linear',
    summary: { en: 'Read Linear issues, cycles and team updates or create tracked issues.', zh: '读取 Linear 议题、迭代与团队动态，或创建新议题。' },
    server: { kind: 'fixed', url: 'https://api.linear.app', editable: true },
    auth: {
      kind: 'header',
      header: 'authorization',
      prefix: '',
      help: { en: 'Create a Personal API Key in Linear Settings → Security & Access.', zh: '在 Linear 设置 → 安全与访问中创建个人 API 密钥。' },
    },
    tested: 'Linear GraphQL API',
    operations: [
      {
        kind: 'graphql-list',
        id: 'issues.list',
        title: { en: 'Issues', zh: '议题列表' },
        description: 'List recent Linear issues with identifier, title, URL and last update time.',
        path: 'graphql',
        graphql: 'query Issues { issues(first: 25) { nodes { id identifier title url updatedAt } } }',
        itemsPath: ['data', 'issues', 'nodes'],
        row: { id: ['identifier', 'id'], title: ['title'], url: ['url'], detail: ['identifier'], at: ['updatedAt'] },
      },
    ],
  },
  {
    id: 'asana',
    name: 'Asana',
    family: 'tasks',
    cost: 'own-account',
    accent: '#f06a6a',
    mark: 'asana',
    summary: { en: 'List Asana workspaces and assigned tasks through a Personal Access Token.', zh: '使用个人访问令牌查看 Asana 工作区与任务列表。' },
    server: { kind: 'fixed', url: 'https://app.asana.com/api/1.0', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Create an Asana Personal Access Token in the Asana Developer Console.', zh: '在 Asana 开发者控制台创建个人访问令牌。' },
    },
    tested: 'Asana REST API v1.0',
    operations: [{
      kind: 'rest-list',
      id: 'workspaces.list',
      title: { en: 'Workspaces', zh: '工作区' },
      description: 'List accessible Asana workspaces and organizations for the authenticated account.',
      path: 'workspaces',
      itemsPath: ['data'],
      row: { id: ['gid'], title: ['name'], detail: ['resource_type'] },
    }],
  },
  {
    id: 'box',
    name: 'Box',
    family: 'files',
    cost: 'own-account',
    accent: '#0061d5',
    mark: 'box',
    summary: { en: 'List folders and shared files in Box using a developer or OAuth token.', zh: '在 Box 中列出文件夹与共享文件。' },
    server: { kind: 'fixed', url: 'https://api.box.com/2.0', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Provide a Box access token with root folder read permission.', zh: '填写具有根目录读取权限的 Box 访问令牌。' },
    },
    tested: 'Box Content API v2.0',
    operations: [{
      kind: 'rest-list',
      id: 'items.list',
      title: { en: 'Root items', zh: '根目录文件' },
      description: 'List files and folders inside the root Box directory.',
      path: 'folders/0/items',
      itemsPath: ['entries'],
      row: { id: ['id'], title: ['name'], detail: ['type'] },
    }],
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    family: 'files',
    cost: 'own-account',
    accent: '#0061ff',
    mark: 'dropbox',
    summary: { en: 'Browse files and folders in Dropbox with a scoped access token.', zh: '使用具备文件读取权限的访问令牌浏览 Dropbox 文件与目录。' },
    server: { kind: 'fixed', url: 'https://api.dropboxapi.com/2', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Generate a scoped token with files.metadata.read in the Dropbox App Console.', zh: '在 Dropbox 应用控制台生成具有 files.metadata.read 权限的访问令牌。' },
    },
    tested: 'Dropbox HTTP API v2',
    operations: [{
      kind: 'rest-list',
      id: 'files.list',
      title: { en: 'Files', zh: '文件列表' },
      description: 'List top-level files and folders in the connected Dropbox account.',
      path: 'files/list_folder',
      method: 'POST',
      postBody: { path: '' },
      itemsPath: ['entries'],
      row: { id: ['id', 'path_lower'], title: ['name'], detail: ['.tag'], at: ['server_modified'] },
    }],
  },
  {
    id: 'figma',
    name: 'Figma',
    family: 'design',
    cost: 'own-account',
    accent: '#f24e1e',
    mark: 'figma',
    summary: { en: 'Inspect Figma account profile, projects and file metadata via REST API.', zh: '通过 REST 接口读取 Figma 账号、项目与设计文件元数据。' },
    server: { kind: 'fixed', url: 'https://api.figma.com/v1', editable: true },
    auth: {
      kind: 'header',
      header: 'x-figma-token',
      help: { en: 'Create a Figma Personal Access Token in Figma Settings → Security.', zh: '在 Figma 设置 → 安全中创建个人访问令牌。' },
    },
    tested: 'Figma REST API v1',
    operations: [{
      kind: 'rest-list',
      id: 'account.info',
      title: { en: 'Account', zh: '当前账号' },
      description: 'Verify the Figma personal access token and inspect the active Figma user profile.',
      path: 'me',
      row: { id: ['id'], title: ['handle', 'email'], detail: ['email'] },
    }],
  },
  {
    id: 'sentry',
    name: 'Sentry',
    family: 'monitoring',
    cost: 'own-account',
    accent: '#362d59',
    mark: 'sentry',
    summary: { en: 'Monitor Sentry projects, unresolved error groups and recent release health.', zh: '查看 Sentry 项目、未解决错误聚合与版本健康状态。' },
    server: { kind: 'fixed', url: 'https://sentry.io/api/0', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Create an Auth Token with project:read and event:read in Sentry Settings.', zh: '在 Sentry 设置中创建具有 project:read 和 event:read 权限的令牌。' },
    },
    tested: 'Sentry Web API v0',
    operations: [{
      kind: 'rest-list',
      id: 'projects.list',
      title: { en: 'Projects', zh: '项目列表' },
      description: 'List accessible Sentry projects along with their organization slug and platform.',
      path: 'projects/',
      row: { id: ['id', 'slug'], title: ['name', 'slug'], detail: ['platform'] },
    }],
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    family: 'code',
    cost: 'own-account',
    accent: '#f38020',
    mark: 'cloudflare',
    summary: { en: 'List Cloudflare DNS zones, Workers status and domain health with a scoped token.', zh: '使用受限 API 令牌查看 Cloudflare 域名区域与运行状态。' },
    server: { kind: 'fixed', url: 'https://api.cloudflare.com/client/v4', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Create an API Token with Zone:Read permission in the Cloudflare Dashboard.', zh: '在 Cloudflare 控制台创建具有 Zone:Read 权限的 API 令牌。' },
    },
    tested: 'Cloudflare API v4',
    operations: [{
      kind: 'rest-list',
      id: 'zones.list',
      title: { en: 'Zones', zh: '域名区域' },
      description: 'List Cloudflare zones accessible to the API token with status and plan.',
      path: 'zones',
      itemsPath: ['result'],
      queryParam: 'name',
      row: { id: ['id'], title: ['name'], detail: ['status'], at: ['modified_on'] },
    }],
  },
  {
    id: 'greenhouse',
    name: 'Greenhouse Boards',
    family: 'business',
    cost: 'free',
    accent: '#24a47f',
    mark: 'greenhouse',
    summary: { en: 'Read public job openings and departments published on a Greenhouse Job Board.', zh: '读取 Greenhouse 公开招聘看板发布的职位与部门信息。' },
    server: { kind: 'self-hosted', defaultUrl: 'https://boards-api.greenhouse.io/v1/boards/greenhouse', placeholder: 'https://boards-api.greenhouse.io/v1/boards/acme' },
    auth: { kind: 'none' },
    tested: 'Greenhouse Job Board API v1',
    operations: [{
      kind: 'rest-list',
      id: 'jobs.list',
      title: { en: 'Open roles', zh: '公开职位' },
      description: 'List open roles published on the configured Greenhouse board URL.',
      path: 'jobs',
      itemsPath: ['jobs'],
      row: { id: ['id'], title: ['title'], url: ['absolute_url'], detail: ['location.name'], at: ['updated_at'] },
    }],
  },
  {
    id: 'qdrant',
    name: 'Qdrant',
    family: 'data',
    cost: 'free',
    accent: '#dc244c',
    mark: 'qdrant',
    summary: { en: 'List vector collections and index health on a Qdrant server.', zh: '查看 Qdrant 向量数据库集合列表与索引状态。' },
    server: { kind: 'self-hosted', defaultUrl: 'http://127.0.0.1:6333', placeholder: 'http://127.0.0.1:6333' },
    auth: {
      kind: 'header',
      header: 'api-key',
      help: { en: 'Enter the Qdrant api-key configured on your Qdrant instance.', zh: '填写 Qdrant 实例配置的 api-key。' },
    },
    tested: 'Qdrant REST API /collections',
    operations: [{
      kind: 'rest-list',
      id: 'collections.list',
      title: { en: 'Collections', zh: '向量集合' },
      description: 'List vector collections stored on the connected Qdrant instance.',
      path: 'collections',
      itemsPath: ['result', 'collections'],
      row: { id: ['name'], title: ['name'] },
    }],
  },
  {
    id: 'clickhouse',
    name: 'ClickHouse',
    family: 'data',
    cost: 'free',
    accent: '#ffad00',
    mark: 'clickhouse',
    summary: { en: 'Inspect tables and analytical schemas over the ClickHouse HTTP interface.', zh: '通过 ClickHouse HTTP 接口查看分析表与数据库结构。' },
    server: { kind: 'self-hosted', defaultUrl: 'http://127.0.0.1:8123', placeholder: 'http://127.0.0.1:8123' },
    auth: {
      kind: 'basic',
      help: { en: 'Enter a read-only ClickHouse HTTP user and password.', zh: '填写只读 ClickHouse HTTP 用户名与密码。' },
    },
    tested: 'ClickHouse HTTP JSON format',
    operations: [{
      kind: 'rest-list',
      id: 'tables.list',
      title: { en: 'Tables', zh: '数据表' },
      description: 'List non-system ClickHouse tables in JSON format via system.tables.',
      path: '',
      staticQuery: { query: "SELECT database, name, engine FROM system.tables WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') LIMIT 50 FORMAT JSON" },
      itemsPath: ['data'],
      row: { id: ['name'], title: ['name'], detail: ['database', 'engine'] },
    }],
  },
  {
    id: 'opensearch',
    name: 'OpenSearch',
    family: 'search',
    cost: 'free',
    accent: '#005eb8',
    mark: 'opensearch',
    summary: { en: 'Inspect OpenSearch cluster indices, document counts and health status.', zh: '查看 OpenSearch 集群索引、文档数量与健康状态。' },
    server: { kind: 'self-hosted', defaultUrl: 'https://127.0.0.1:9200', placeholder: 'https://127.0.0.1:9200' },
    auth: {
      kind: 'basic',
      help: { en: 'Enter an OpenSearch user and password with cluster/indices read access.', zh: '填写具有索引只读权限的 OpenSearch 用户名与密码。' },
    },
    tested: 'OpenSearch _cat/indices JSON API',
    operations: [{
      kind: 'rest-list',
      id: 'indices.list',
      title: { en: 'Indices', zh: '索引列表' },
      description: 'List OpenSearch indices with health status and document count.',
      path: '_cat/indices',
      staticQuery: { format: 'json' },
      row: { id: ['index'], title: ['index'], detail: ['health', 'docs.count'] },
    }],
  },

  // 3. Scholarly, Preprints & Open Science
  {
    id: 'openreview',
    name: 'OpenReview',
    family: 'research',
    cost: 'free',
    accent: '#8c1b13',
    mark: 'generic:book',
    summary: { en: 'Search peer-reviewed conference submissions and notes on OpenReview.', zh: '检索 OpenReview 学术会议投稿、评审意见与公开论文。' },
    server: { kind: 'fixed', url: 'https://api2.openreview.net', editable: true },
    auth: { kind: 'none' },
    tested: 'OpenReview API v2 /notes',
    operations: [{
      kind: 'rest-list',
      id: 'notes.list',
      title: { en: 'Submissions', zh: '最新论文' },
      description: 'List recent public submissions and forum notes from OpenReview API v2.',
      path: 'notes',
      itemsPath: ['notes'],
      queryParam: 'term',
      staticQuery: { limit: 20 },
      row: { id: ['id'], title: ['content.title.value', 'id'], detail: ['venueid'] },
    }],
  },
  {
    id: 'pubmed',
    name: 'PubMed',
    family: 'research',
    cost: 'free',
    accent: '#326599',
    mark: 'pubmed',
    summary: { en: 'Search biomedical literature and abstracts indexed by NCBI PubMed.', zh: '检索 NCBI PubMed 生物医学文献与索引记录。' },
    server: { kind: 'fixed', url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils', editable: true },
    auth: { kind: 'none' },
    tested: 'NCBI E-utilities esearch JSON API',
    operations: [{
      kind: 'rest-list',
      id: 'articles.search',
      title: { en: 'PubMed IDs', zh: '文献检索' },
      description: 'Search PubMed biomedical articles by query term via NCBI E-utilities.',
      path: 'esearch.fcgi',
      itemsPath: ['esearchresult', 'idlist'],
      queryParam: 'term',
      defaultQuery: 'immunotherapy',
      staticQuery: { db: 'pubmed', retmode: 'json', retmax: 20 },
      row: { id: ['0'], title: ['0'] },
    }],
  },
  {
    id: 'semantic-scholar',
    name: 'Semantic Scholar',
    family: 'research',
    cost: 'free',
    accent: '#1857b6',
    mark: 'semanticscholar',
    summary: { en: 'Search computer science and biomedical papers on Semantic Scholar.', zh: '在 Semantic Scholar 检索计算机与生物医学论文及引用信息。' },
    server: { kind: 'fixed', url: 'https://api.semanticscholar.org/graph/v1', editable: true },
    auth: { kind: 'none' },
    tested: 'Semantic Scholar Academic Graph API v1',
    operations: [{
      kind: 'rest-list',
      id: 'papers.search',
      title: { en: 'Papers', zh: '论文检索' },
      description: 'Search Semantic Scholar papers by keyword and return titles, years and URLs.',
      path: 'paper/search',
      itemsPath: ['data'],
      queryParam: 'query',
      defaultQuery: 'transformer',
      staticQuery: { limit: 20, fields: 'title,year,url' },
      row: { id: ['paperId'], title: ['title'], url: ['url'], detail: ['year'] },
    }],
  },
  feedSpec({
    id: 'biorxiv',
    name: 'bioRxiv',
    family: 'research',
    accent: '#b7272d',
    mark: 'generic:book',
    url: 'https://connect.biorxiv.org',
    path: 'biorxiv_xml.php',
    staticQuery: { subject: 'all' },
    summary: { en: 'Follow recent biology preprints published on bioRxiv.', zh: '订阅与检索 bioRxiv 最新生物学预印本。' },
  }),
  feedSpec({
    id: 'medrxiv',
    name: 'medRxiv',
    family: 'research',
    accent: '#0b5394',
    mark: 'generic:book',
    url: 'https://connect.medrxiv.org',
    path: 'medrxiv_xml.php',
    staticQuery: { subject: 'all' },
    summary: { en: 'Follow recent clinical and health science preprints on medRxiv.', zh: '订阅与检索 medRxiv 最新医学与健康科学预印本。' },
  }),
  {
    id: 'orcid',
    name: 'ORCID',
    family: 'research',
    cost: 'free',
    accent: '#a6ce39',
    mark: 'orcid',
    summary: { en: 'Search public researcher profiles and identifiers in the ORCID registry.', zh: '在 ORCID 公开名录中检索学者档案与唯一标识符。' },
    server: { kind: 'fixed', url: 'https://pub.orcid.org/v3.0', editable: true },
    auth: { kind: 'none' },
    tested: 'ORCID Public API v3.0',
    operations: [{
      kind: 'rest-list',
      id: 'researchers.search',
      title: { en: 'Researchers', zh: '学者名录' },
      description: 'Search public ORCID researcher records by name, affiliation or keyword.',
      path: 'search/',
      headers: { accept: 'application/json' },
      itemsPath: ['result'],
      queryParam: 'q',
      defaultQuery: 'artificial intelligence',
      row: { id: ['orcid-identifier.path'], title: ['orcid-identifier.path'], url: ['orcid-identifier.uri'] },
    }],
  },

  // 4. Package Registries & Software Releases
  feedSpec({
    id: 'pypi',
    name: 'PyPI',
    family: 'code',
    accent: '#3775a9',
    mark: 'pypi',
    url: 'https://pypi.org',
    path: 'rss/updates.xml',
    summary: { en: 'Watch newly published Python package releases on PyPI.', zh: '查看 PyPI 最新发布的 Python 软件包版本。' },
  }),
  {
    id: 'npm-registry',
    name: 'npm Registry',
    family: 'code',
    cost: 'free',
    accent: '#cb3837',
    mark: 'npm',
    summary: { en: 'Search JavaScript and TypeScript packages on the public npm registry.', zh: '在公开 npm 仓库搜索 JavaScript 与 TypeScript 软件包。' },
    server: { kind: 'fixed', url: 'https://registry.npmjs.org', editable: true },
    auth: { kind: 'none' },
    tested: 'npm Registry Search API v1',
    operations: [{
      kind: 'rest-list',
      id: 'packages.search',
      title: { en: 'Packages', zh: '软件包检索' },
      description: 'Search npm packages by keyword and return package names, versions and links.',
      path: '-/v1/search',
      itemsPath: ['objects'],
      queryParam: 'text',
      defaultQuery: 'mcp',
      staticQuery: { size: 20 },
      row: { id: ['package.name'], title: ['package.name'], url: ['package.links.npm'], detail: ['package.version'], at: ['package.date'] },
    }],
  },
  {
    id: 'crates-io',
    name: 'crates.io',
    family: 'code',
    cost: 'free',
    accent: '#dea584',
    mark: 'rust',
    summary: { en: 'Search Rust crates, versions and downloads on crates.io.', zh: '在 crates.io 搜索 Rust 软件包与最新版本。' },
    server: { kind: 'fixed', url: 'https://crates.io/api/v1', editable: true },
    auth: { kind: 'none' },
    tested: 'crates.io HTTP API v1',
    operations: [{
      kind: 'rest-list',
      id: 'crates.search',
      title: { en: 'Crates', zh: 'Rust 包检索' },
      description: 'Search Rust crates published on crates.io with newest version metadata.',
      path: 'crates',
      itemsPath: ['crates'],
      queryParam: 'q',
      defaultQuery: 'tokio',
      staticQuery: { per_page: 20 },
      row: { id: ['id'], title: ['name'], url: ['homepage', 'repository'], detail: ['max_version'], at: ['updated_at'] },
    }],
  },
  {
    id: 'rubygems',
    name: 'RubyGems',
    family: 'code',
    cost: 'free',
    accent: '#e9573f',
    mark: 'rubygems',
    summary: { en: 'Inspect newly updated Ruby gems and search the RubyGems registry.', zh: '查看最新更新的 RubyGems 软件包并检索版本详情。' },
    server: { kind: 'fixed', url: 'https://rubygems.org/api/v1', editable: true },
    auth: { kind: 'none' },
    tested: 'RubyGems REST API v1',
    operations: [{
      kind: 'rest-list',
      id: 'gems.updated',
      title: { en: 'Updated gems', zh: '最新更新' },
      description: 'List recently updated gems published on RubyGems.org.',
      path: 'activity/just_updated.json',
      row: { id: ['name'], title: ['name'], url: ['project_uri'], detail: ['version'] },
    }],
  },
  {
    id: 'docker-hub',
    name: 'Docker Hub',
    family: 'code',
    cost: 'free',
    accent: '#2496ed',
    mark: 'docker',
    summary: { en: 'Search official and community container images on Docker Hub.', zh: '在 Docker Hub 搜索官方与社区容器镜像。' },
    server: { kind: 'fixed', url: 'https://hub.docker.com/v2', editable: true },
    auth: { kind: 'none' },
    tested: 'Docker Hub Search API v2',
    operations: [{
      kind: 'rest-list',
      id: 'repositories.search',
      title: { en: 'Images', zh: '容器镜像' },
      description: 'Search public container repositories on Docker Hub.',
      path: 'search/repositories/',
      itemsPath: ['results'],
      queryParam: 'query',
      defaultQuery: 'postgres',
      staticQuery: { page_size: 20 },
      row: { id: ['repo_name'], title: ['repo_name'], detail: ['short_description'] },
    }],
  },
  {
    id: 'homebrew',
    name: 'Homebrew',
    family: 'code',
    cost: 'free',
    accent: '#fbb040',
    mark: 'homebrew',
    summary: { en: 'Browse Homebrew formulae metadata and stable package versions.', zh: '浏览 Homebrew 软件包配方目录与稳定版本号。' },
    server: { kind: 'fixed', url: 'https://formulae.brew.sh/api', editable: true },
    auth: { kind: 'none' },
    tested: 'formulae.brew.sh JSON API',
    operations: [{
      kind: 'rest-list',
      id: 'formulae.list',
      title: { en: 'Formulae', zh: '软件包列表' },
      description: 'Read Homebrew formulae metadata and filter by package name or description.',
      path: 'formula.json',
      row: { id: ['name'], title: ['full_name', 'name'], url: ['homepage'], detail: ['versions.stable'] },
    }],
  },
  {
    id: 'aur',
    name: 'Arch User Repository',
    family: 'code',
    cost: 'free',
    accent: '#1793d1',
    mark: 'archlinux',
    summary: { en: 'Search community package builds in the Arch User Repository (AUR).', zh: '在 Arch Linux 用户软件仓库（AUR）中搜索社区软件包。' },
    server: { kind: 'fixed', url: 'https://aur.archlinux.org/rpc/v5', editable: true },
    auth: { kind: 'none' },
    tested: 'ArchWeb AUR RPC v5',
    operations: [{
      kind: 'rest-list',
      id: 'packages.search',
      title: { en: 'AUR packages', zh: 'AUR 软件包' },
      description: 'Search AUR package builds by keyword using RPC v5.',
      path: 'search/ripgrep',
      itemsPath: ['results'],
      row: { id: ['Name'], title: ['Name'], url: ['URL'], detail: ['Version'] },
    }],
  },

  // 5. Developer & Social Communities with documented open protocols
  {
    id: 'bluesky',
    name: 'Bluesky',
    family: 'feeds',
    cost: 'free',
    accent: '#0285ff',
    mark: 'bluesky',
    summary: { en: 'Search public posts and feeds on Bluesky over the AT Protocol AppView API.', zh: '通过 AT Protocol 公开接口搜索 Bluesky 动态与话题讨论。' },
    server: { kind: 'fixed', url: 'https://public.api.bsky.app/xrpc', editable: true },
    auth: { kind: 'none' },
    tested: 'Bluesky AT Protocol AppView searchPosts',
    operations: [{
      kind: 'rest-list',
      id: 'posts.search',
      title: { en: 'Public posts', zh: '公开动态' },
      description: 'Search public Bluesky posts by keyword via app.bsky.feed.searchPosts.',
      path: 'app.bsky.feed.searchPosts',
      itemsPath: ['posts'],
      queryParam: 'q',
      defaultQuery: 'open source',
      staticQuery: { limit: 20 },
      row: { id: ['uri'], title: ['record.text'], detail: ['author.handle'], at: ['record.createdAt'] },
    }],
  },
  {
    id: 'mastodon',
    name: 'Mastodon',
    family: 'feeds',
    cost: 'free',
    accent: '#6364ff',
    mark: 'mastodon',
    summary: { en: 'Read public timeline posts and trending statuses from any Mastodon instance.', zh: '读取任意 Mastodon 实例的公开时间线与热门动态。' },
    server: { kind: 'self-hosted', defaultUrl: 'https://mastodon.social', placeholder: 'https://mastodon.social' },
    auth: { kind: 'none' },
    tested: 'Mastodon REST API /api/v1/timelines/public',
    operations: [{
      kind: 'rest-list',
      id: 'timeline.public',
      title: { en: 'Public timeline', zh: '公开时间线' },
      description: 'List recent public posts from the connected Mastodon server.',
      path: 'api/v1/timelines/public',
      staticQuery: { limit: 20 },
      row: { id: ['id'], title: ['content', 'url'], url: ['url'], detail: ['account.acct'], at: ['created_at'] },
    }],
  },
  {
    id: 'hacker-news',
    name: 'Hacker News',
    family: 'feeds',
    cost: 'free',
    accent: '#ff6600',
    mark: 'ycombinator',
    summary: { en: 'Search front-page stories and discussions on Hacker News.', zh: '查看与搜索 Hacker News 首页技术资讯和社区讨论。' },
    server: { kind: 'fixed', url: 'https://hn.algolia.com/api/v1', editable: true },
    auth: { kind: 'none' },
    tested: 'HN Algolia Search REST API v1',
    operations: [{
      kind: 'rest-list',
      id: 'stories.search',
      title: { en: 'Stories', zh: '热门文章' },
      description: 'Search Hacker News stories by query or read current front-page items.',
      path: 'search',
      itemsPath: ['hits'],
      queryParam: 'query',
      staticQuery: { tags: 'story', hitsPerPage: 20 },
      row: { id: ['objectID'], title: ['title'], url: ['url'], detail: ['author'], at: ['created_at'] },
    }],
  },
  feedSpec({
    id: 'lobsters',
    name: 'Lobsters',
    family: 'feeds',
    accent: '#ac130d',
    mark: 'lobsters',
    url: 'https://lobste.rs',
    path: 'rss',
    summary: { en: 'Read curated computing links and discussions from Lobsters.', zh: '阅读 Lobsters 精选计算机技术链接与社区讨论。' },
  }),
  {
    id: 'v2ex',
    name: 'V2EX',
    family: 'feeds',
    cost: 'free',
    accent: '#333344',
    mark: 'v2ex',
    summary: { en: 'Read hot developer community topics published on V2EX.', zh: '浏览 V2EX 开发者社区热门话题与最新讨论。' },
    server: { kind: 'fixed', url: 'https://www.v2ex.com/api', editable: true },
    auth: { kind: 'none' },
    tested: 'V2EX Public JSON API',
    operations: [{
      kind: 'rest-list',
      id: 'topics.hot',
      title: { en: 'Hot topics', zh: '热门主题' },
      description: 'List current hot discussion topics on V2EX.',
      path: 'topics/hot.json',
      row: { id: ['id'], title: ['title'], url: ['url'], detail: ['node.title'] },
    }],
  },
  {
    id: 'stack-overflow',
    name: 'Stack Overflow',
    family: 'code',
    cost: 'free',
    accent: '#f58025',
    mark: 'stackoverflow',
    summary: { en: 'Search programming questions and accepted answers on Stack Overflow.', zh: '在 Stack Overflow 检索编程问题与高票解答。' },
    server: { kind: 'fixed', url: 'https://api.stackexchange.com/2.3', editable: true },
    auth: { kind: 'none' },
    tested: 'Stack Exchange API v2.3',
    operations: [{
      kind: 'rest-list',
      id: 'questions.search',
      title: { en: 'Questions', zh: '问答检索' },
      description: 'Search recent active Stack Overflow questions with links and tags.',
      path: 'questions',
      itemsPath: ['items'],
      queryParam: 'tagged',
      staticQuery: { order: 'desc', sort: 'activity', site: 'stackoverflow', pagesize: 20 },
      row: { id: ['question_id'], title: ['title'], url: ['link'], detail: ['owner.display_name'] },
    }],
  },
  feedSpec({
    id: 'reddit',
    name: 'Reddit',
    family: 'feeds',
    accent: '#ff4500',
    mark: 'reddit',
    url: 'https://www.reddit.com',
    path: 'r/programming/.rss',
    summary: { en: 'Follow public subreddit feeds over Reddit Atom syndication.', zh: '通过公开 Atom 订阅源关注 Reddit 社区版块热帖。' },
  }),
  feedSpec({
    id: 'product-hunt',
    name: 'Product Hunt',
    family: 'feeds',
    accent: '#da552f',
    mark: 'producthunt',
    url: 'https://www.producthunt.com',
    path: 'feed',
    summary: { en: 'Track newly launched software products featured on Product Hunt.', zh: '跟踪 Product Hunt 每日新上架的软件与产品。' },
  }),
  feedSpec({
    id: 'medium',
    name: 'Medium',
    family: 'feeds',
    accent: '#242424',
    mark: 'medium',
    url: 'https://medium.com',
    path: 'feed/tag/programming',
    summary: { en: 'Read public engineering and design essays published on Medium.', zh: '阅读 Medium 公开技术与产品设计专栏文章。' },
  }),
  feedSpec({
    id: 'substack',
    name: 'Substack',
    family: 'feeds',
    accent: '#ff6719',
    mark: 'substack',
    url: 'https://on.substack.com',
    path: 'feed',
    summary: { en: 'Follow public Substack newsletter editions and watch for new posts.', zh: '订阅 Substack 公开专栏通讯并在更新时触发自动化。' },
  }),

  // 6. Video, Audio, Podcasts & Social APIs
  {
    id: 'youtube',
    name: 'YouTube Data API',
    family: 'feeds',
    cost: 'own-account',
    accent: '#ff0000',
    mark: 'youtube',
    summary: { en: 'Search YouTube videos, channels and playlists with a YouTube Data API v3 key.', zh: '使用 YouTube Data API v3 密钥检索视频、频道与播放列表。' },
    server: { kind: 'fixed', url: 'https://www.googleapis.com/youtube/v3', editable: true },
    auth: {
      kind: 'query-key',
      param: 'key',
      help: { en: 'Enter a Google Cloud API key restricted to YouTube Data API v3.', zh: '填写仅启用了 YouTube Data API v3 权限的 Google Cloud API 密钥。' },
    },
    tested: 'YouTube Data API v3 /search',
    operations: [{
      kind: 'rest-list',
      id: 'videos.search',
      title: { en: 'Videos', zh: '视频检索' },
      description: 'Search public YouTube videos and channels using YouTube Data API v3.',
      path: 'search',
      itemsPath: ['items'],
      queryParam: 'q',
      defaultQuery: 'coding',
      staticQuery: { part: 'snippet', type: 'video', maxResults: 20 },
      row: { id: ['id.videoId'], title: ['snippet.title'], detail: ['snippet.channelTitle'], at: ['snippet.publishedAt'] },
    }],
  },
  {
    id: 'bilibili',
    name: 'Bilibili Open Platform',
    family: 'feeds',
    cost: 'own-account',
    accent: '#00a1d6',
    mark: 'bilibili',
    summary: { en: 'Read authorized creator archives and video updates through Bilibili Open Platform.', zh: '通过哔哩哔哩开放平台授权接口读取稿件与动态更新。' },
    server: { kind: 'fixed', url: 'https://member.bilibili.com', editable: true },
    auth: {
      kind: 'header',
      header: 'access-token',
      help: { en: 'Enter an authorized Bilibili Open Platform OAuth access_token.', zh: '填写哔哩哔哩开放平台已授权应用的 access_token。' },
    },
    tested: 'Bilibili Open Platform arcopen API',
    operations: [{
      kind: 'rest-list',
      id: 'archives.list',
      title: { en: 'Creator videos', zh: '投稿列表' },
      description: 'List videos submitted by the authorized Bilibili creator account.',
      path: 'arcopen/fn/archive/viewlist',
      itemsPath: ['data', 'list'],
      row: { id: ['resource_id'], title: ['title'], detail: ['desc'] },
    }],
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    family: 'feeds',
    cost: 'own-account',
    accent: '#1ab7ea',
    mark: 'vimeo',
    summary: { en: 'Browse uploaded and public videos on Vimeo with a personal access token.', zh: '使用个人访问令牌浏览与检索 Vimeo 视频内容。' },
    server: { kind: 'fixed', url: 'https://api.vimeo.com', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Generate a Personal Access Token with public/private read scope on developer.vimeo.com.', zh: '在 developer.vimeo.com 生成具有读取权限的个人访问令牌。' },
    },
    tested: 'Vimeo REST API v3.4',
    operations: [{
      kind: 'rest-list',
      id: 'videos.list',
      title: { en: 'Videos', zh: '视频列表' },
      description: 'Search or list Vimeo videos visible to the authenticated token.',
      path: 'videos',
      itemsPath: ['data'],
      queryParam: 'query',
      defaultQuery: 'animation',
      staticQuery: { per_page: 20 },
      row: { id: ['uri'], title: ['name'], url: ['link'], detail: ['user.name'], at: ['created_time'] },
    }],
  },
  {
    id: 'peertube',
    name: 'PeerTube',
    family: 'feeds',
    cost: 'free',
    accent: '#f1680d',
    mark: 'peertube',
    summary: { en: 'Browse federated videos and channels on any public PeerTube instance.', zh: '浏览任意公开 PeerTube 实例上的联邦视频与频道更新。' },
    server: { kind: 'self-hosted', defaultUrl: 'https://framatube.org', placeholder: 'https://peertube.example.org' },
    auth: { kind: 'none' },
    tested: 'PeerTube REST API v1 /api/v1/videos',
    operations: [{
      kind: 'rest-list',
      id: 'videos.list',
      title: { en: 'Recent videos', zh: '最新视频' },
      description: 'List public videos published on the connected PeerTube instance.',
      path: 'api/v1/videos',
      itemsPath: ['data'],
      queryParam: 'search',
      staticQuery: { count: 20 },
      row: { id: ['uuid'], title: ['name'], url: ['url'], detail: ['channel.displayName'], at: ['publishedAt'] },
    }],
  },
  {
    id: 'x-api',
    name: 'X (API v2)',
    family: 'feeds',
    cost: 'own-account',
    accent: '#1d9bf0',
    mark: 'x',
    summary: { en: 'Search recent public posts with an official X Developer API v2 Bearer Token.', zh: '使用官方 X 开发者平台 API v2 令牌检索近期公开帖子。' },
    server: { kind: 'fixed', url: 'https://api.x.com/2', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Paste an official X Developer Portal Bearer Token with tweets.read access.', zh: '填写具有 tweets.read 权限的官方 X 开发者平台 Bearer Token。' },
    },
    tested: 'X API v2 /tweets/search/recent',
    operations: [{
      kind: 'rest-list',
      id: 'posts.search',
      title: { en: 'Recent posts', zh: '近期帖子' },
      description: 'Search recent public posts on X using an authorized API v2 bearer token.',
      path: 'tweets/search/recent',
      itemsPath: ['data'],
      queryParam: 'query',
      defaultQuery: 'from:XDevelopers',
      staticQuery: { max_results: 20 },
      row: { id: ['id'], title: ['text'], at: ['created_at'] },
    }],
  },
  {
    id: 'apple-podcasts',
    name: 'Apple Podcasts Directory',
    family: 'feeds',
    cost: 'free',
    accent: '#9933cc',
    mark: 'applepodcasts',
    summary: { en: 'Discover podcast shows and RSS feed URLs in the Apple Podcasts directory.', zh: '在 Apple 播客公开目录中检索节目名称与 RSS 订阅源。' },
    server: { kind: 'fixed', url: 'https://itunes.apple.com', editable: true },
    auth: { kind: 'none' },
    tested: 'Apple iTunes Podcast Search API',
    operations: [{
      kind: 'rest-list',
      id: 'podcasts.search',
      title: { en: 'Podcasts', zh: '播客检索' },
      description: 'Search podcast shows and their public feed URLs in the Apple Podcasts directory.',
      path: 'search',
      itemsPath: ['results'],
      queryParam: 'term',
      defaultQuery: 'technology',
      staticQuery: { media: 'podcast', limit: 20 },
      row: { id: ['collectionId'], title: ['collectionName'], url: ['collectionViewUrl', 'feedUrl'], detail: ['artistName'], at: ['releaseDate'] },
    }],
  },
  {
    id: 'spotify',
    name: 'Spotify Web API',
    family: 'feeds',
    cost: 'own-account',
    accent: '#1db954',
    mark: 'spotify',
    summary: { en: 'Search podcasts, episodes, albums and playlists via Spotify Web API.', zh: '通过 Spotify Web API 检索播客节目、单集、专辑与歌单。' },
    server: { kind: 'fixed', url: 'https://api.spotify.com/v1', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Enter a current Spotify Web API OAuth access token.', zh: '填写有效的 Spotify Web API OAuth 访问令牌。' },
    },
    tested: 'Spotify Web API v1 /search',
    operations: [{
      kind: 'rest-list',
      id: 'shows.search',
      title: { en: 'Shows', zh: '播客节目' },
      description: 'Search podcast shows and audio catalogs on Spotify.',
      path: 'search',
      itemsPath: ['shows', 'items'],
      queryParam: 'q',
      defaultQuery: 'science',
      staticQuery: { type: 'show', limit: 20 },
      row: { id: ['id'], title: ['name'], url: ['external_urls.spotify'], detail: ['publisher'] },
    }],
  },

  // 7. Anime, Design, Illustration & Gaming
  {
    id: 'bangumi',
    name: 'Bangumi',
    family: 'feeds',
    cost: 'free',
    accent: '#f09199',
    mark: 'generic:video',
    summary: { en: 'Browse seasonal anime broadcast schedules and subject entries on Bangumi.', zh: '查看 Bangumi 番组计划每日放送时间表与条目元数据。' },
    server: { kind: 'fixed', url: 'https://api.bgm.tv', editable: true },
    auth: { kind: 'none' },
    tested: 'Bangumi Open API /calendar',
    operations: [{
      kind: 'rest-list',
      id: 'calendar.list',
      title: { en: 'Broadcast calendar', zh: '每日放送' },
      description: 'List weekday broadcast schedules from the public Bangumi calendar endpoint.',
      path: 'calendar',
      row: { id: ['weekday.en'], title: ['weekday.cn', 'weekday.en'], detail: ['weekday.ja'] },
    }],
  },
  {
    id: 'anilist',
    name: 'AniList',
    family: 'feeds',
    cost: 'free',
    accent: '#02a9ff',
    mark: 'anilist',
    summary: { en: 'Query anime and manga metadata through the public AniList GraphQL API.', zh: '通过 AniList 公开 GraphQL 接口检索动画与漫画资料。' },
    server: { kind: 'fixed', url: 'https://graphql.anilist.co', editable: true },
    auth: { kind: 'none' },
    tested: 'AniList GraphQL API v2',
    operations: [{
      kind: 'graphql-list',
      id: 'media.trending',
      title: { en: 'Trending media', zh: '热门作品' },
      description: 'Query trending anime titles and site links from AniList GraphQL.',
      path: '',
      graphql: 'query Trending($search: String) { Page(perPage: 20) { media(search: $search, type: ANIME, sort: TRENDING_DESC) { id siteUrl format title { romaji english } } } }',
      itemsPath: ['data', 'Page', 'media'],
      searchVariable: 'search',
      row: { id: ['id'], title: ['title.english', 'title.romaji'], url: ['siteUrl'], detail: ['format'] },
    }],
  },
  {
    id: 'myanimelist',
    name: 'MyAnimeList',
    family: 'feeds',
    cost: 'own-account',
    accent: '#2e51a2',
    mark: 'myanimelist',
    summary: { en: 'Query anime rankings and seasonal listings with a MyAnimeList Client ID.', zh: '使用 MyAnimeList Client ID 查询动画排行榜与季度新番。' },
    server: { kind: 'fixed', url: 'https://api.myanimelist.net/v2', editable: true },
    auth: {
      kind: 'header',
      header: 'x-mal-client-id',
      help: { en: 'Enter your X-MAL-CLIENT-ID from MyAnimeList API Preferences.', zh: '填写在 MyAnimeList API 设置中申请的 X-MAL-CLIENT-ID。' },
    },
    tested: 'MyAnimeList API v2 /anime/ranking',
    operations: [{
      kind: 'rest-list',
      id: 'anime.ranking',
      title: { en: 'Top anime', zh: '排行榜' },
      description: 'List top-ranked anime entries from MyAnimeList API v2.',
      path: 'anime/ranking',
      itemsPath: ['data'],
      staticQuery: { ranking_type: 'all', limit: 20 },
      row: { id: ['node.id'], title: ['node.title'], detail: ['ranking.rank'] },
    }],
  },
  {
    id: 'dribbble',
    name: 'Dribbble',
    family: 'design',
    cost: 'own-account',
    accent: '#ea4c89',
    mark: 'dribbble',
    summary: { en: 'List shots and portfolio work for an authorized Dribbble account.', zh: '读取已授权 Dribbble 设计师账号的作品集与设计稿。' },
    server: { kind: 'fixed', url: 'https://api.dribbble.com/v2', editable: true },
    auth: {
      kind: 'bearer',
      help: { en: 'Enter a Dribbble OAuth v2 access token with public scope.', zh: '填写具有 public 权限的 Dribbble OAuth v2 访问令牌。' },
    },
    tested: 'Dribbble API v2 /user/shots',
    operations: [{
      kind: 'rest-list',
      id: 'shots.list',
      title: { en: 'Shots', zh: '设计作品' },
      description: 'List design shots published by the authenticated Dribbble user.',
      path: 'user/shots',
      row: { id: ['id'], title: ['title'], url: ['html_url'], at: ['published_at'] },
    }],
  },
  feedSpec({
    id: 'artstation',
    name: 'ArtStation',
    family: 'design',
    accent: '#13aff0',
    mark: 'artstation',
    url: 'https://magazine.artstation.com',
    path: 'feed/',
    summary: { en: 'Follow featured digital art showcases and interviews on ArtStation Magazine.', zh: '关注 ArtStation 精选数字艺术作品展示与创作者专访。' },
  }),
  feedSpec({
    id: 'deviantart',
    name: 'DeviantArt',
    family: 'design',
    accent: '#05cc47',
    mark: 'deviantart',
    url: 'https://backend.deviantart.com',
    path: 'rss.xml',
    staticQuery: { q: 'boost:popular' },
    summary: { en: 'Browse popular illustrations and digital artwork feeds on DeviantArt.', zh: '浏览 DeviantArt 热门插画与数字艺术公开订阅源。' },
  }),
  feedSpec({
    id: 'awwwards',
    name: 'Awwwards',
    family: 'design',
    accent: '#222222',
    mark: 'awwwards',
    url: 'https://www.awwwards.com',
    path: 'blog/feed/',
    summary: { en: 'Track Sites of the Day and web interaction design articles from Awwwards.', zh: '跟踪 Awwwards 每日获奖网站与网页交互设计文章。' },
  }),
  {
    id: 'steam-news',
    name: 'Steam News',
    family: 'feeds',
    cost: 'free',
    accent: '#1b2838',
    mark: 'steam',
    summary: { en: 'Read patch notes and official game announcements from the Steam Web API.', zh: '通过 Steam Web API 读取游戏更新日志与官方公告。' },
    server: { kind: 'fixed', url: 'https://api.steampowered.com', editable: true },
    auth: { kind: 'none' },
    tested: 'Steam Web API ISteamNews/GetNewsForApp/v2',
    operations: [{
      kind: 'rest-list',
      id: 'news.list',
      title: { en: 'App announcements', zh: '游戏公告' },
      description: 'Read recent patch notes and announcements for a Steam AppID.',
      path: 'ISteamNews/GetNewsForApp/v2/',
      itemsPath: ['appnews', 'newsitems'],
      queryParam: 'appid',
      defaultQuery: '570',
      staticQuery: { count: 20 },
      row: { id: ['gid'], title: ['title'], url: ['url'], detail: ['author'] },
    }],
  },
  feedSpec({
    id: 'itch-io',
    name: 'itch.io',
    family: 'feeds',
    accent: '#fa5c5c',
    mark: 'itchdotio',
    url: 'https://itch.io',
    path: 'games/newest.xml',
    summary: { en: 'Follow newly released indie games and tools published on itch.io.', zh: '关注 itch.io 最新上架的独立游戏与创作工具。' },
  }),

  // 8. Global & Chinese Tech Media, AI Lab Blogs & Public Macro Data
  feedSpec({
    id: 'bbc-news',
    name: 'BBC News',
    family: 'feeds',
    accent: '#bb1919',
    mark: 'generic:globe',
    url: 'https://feeds.bbci.co.uk',
    path: 'news/world/rss.xml',
    summary: { en: 'Read international headlines from the official BBC News RSS feed.', zh: '阅读 BBC News 官方国际新闻 RSS 摘要与原文链接。' },
  }),
  feedSpec({
    id: 'the-guardian',
    name: 'The Guardian',
    family: 'feeds',
    accent: '#052962',
    mark: 'theguardian',
    url: 'https://www.theguardian.com',
    path: 'world/rss',
    summary: { en: 'Read world and technology reporting from The Guardian RSS feeds.', zh: '阅读《卫报》国际与科技报道公开订阅源。' },
  }),
  feedSpec({
    id: 'npr-news',
    name: 'NPR News',
    family: 'feeds',
    accent: '#d62021',
    mark: 'generic:rss',
    url: 'https://feeds.npr.org',
    path: '1001/rss.xml',
    summary: { en: 'Follow top stories and science reporting from National Public Radio.', zh: '订阅美国国家公共广播电台（NPR）新闻与科学报道。' },
  }),
  feedSpec({
    id: 'nytimes',
    name: 'The New York Times',
    family: 'feeds',
    accent: '#121212',
    mark: 'generic:globe',
    url: 'https://rss.nytimes.com',
    path: 'services/xml/rss/nyt/Technology.xml',
    summary: { en: 'Read technology and world headlines from New York Times RSS feeds.', zh: '阅读《纽约时报》科技与全球新闻公开 RSS 订阅源。' },
  }),
  feedSpec({
    id: 'sspai',
    name: '少数派 sspai',
    family: 'feeds',
    accent: '#d71a1b',
    mark: 'generic:rss',
    url: 'https://sspai.com',
    path: 'feed',
    summary: { en: 'Read productivity workflows, software reviews and guides from sspai.', zh: '阅读少数派效率工具评测、数字生活与工作流指南。' },
  }),
  feedSpec({
    id: 'ithome',
    name: 'IT之家',
    family: 'feeds',
    accent: '#d22222',
    mark: 'generic:rss',
    url: 'https://www.ithome.com',
    path: 'rss/',
    summary: { en: 'Follow Chinese consumer tech, software and hardware news on ITHome.', zh: '关注 IT之家数码、软件与科技行业快讯。' },
  }),
  feedSpec({
    id: 'kr36',
    name: '36氪',
    family: 'feeds',
    accent: '#1878f3',
    mark: 'generic:rss',
    url: 'https://36kr.com',
    path: 'feed',
    summary: { en: 'Track startup, venture capital and technology industry news from 36Kr.', zh: '跟踪 36氪商业科技、创投与产业资讯。' },
  }),
  feedSpec({
    id: 'ifanr',
    name: '爱范儿',
    family: 'feeds',
    accent: '#d93732',
    mark: 'generic:rss',
    url: 'https://www.ifanr.com',
    path: 'feed',
    summary: { en: 'Read consumer hardware, AI product and design coverage from ifanr.', zh: '阅读爱范儿智能硬件、AI 产品与设计报道。' },
  }),
  feedSpec({
    id: 'qbitai',
    name: '量子位 QbitAI',
    family: 'feeds',
    accent: '#1f5eff',
    mark: 'generic:rss',
    url: 'https://www.qbitai.com',
    path: 'feed',
    summary: { en: 'Follow AI research breakthroughs and industry briefings from QbitAI.', zh: '关注量子位人工智能前沿论文解读与行业快讯。' },
  }),
  feedSpec({
    id: 'techcrunch',
    name: 'TechCrunch',
    family: 'feeds',
    accent: '#0a9e01',
    mark: 'techcrunch',
    url: 'https://techcrunch.com',
    path: 'feed/',
    summary: { en: 'Read startup launches, funding announcements and tech news on TechCrunch.', zh: '阅读 TechCrunch 创业公司发布、融资动态与科技新闻。' },
  }),
  feedSpec({
    id: 'the-verge',
    name: 'The Verge',
    family: 'feeds',
    accent: '#e5127d',
    mark: 'generic:rss',
    url: 'https://www.theverge.com',
    path: 'rss/index.xml',
    summary: { en: 'Follow technology, gadget reviews and digital culture on The Verge.', zh: '阅读 The Verge 科技产品评测与数字文化报道。' },
  }),
  feedSpec({
    id: 'ars-technica',
    name: 'Ars Technica',
    family: 'feeds',
    accent: '#ff4e00',
    mark: 'arstechnica',
    url: 'https://feeds.arstechnica.com',
    path: 'arstechnica/index',
    summary: { en: 'Read in-depth systems, security and science journalism from Ars Technica.', zh: '阅读 Ars Technica 深度系统工程、安全与科学报道。' },
  }),
  feedSpec({
    id: 'ieee-spectrum',
    name: 'IEEE Spectrum',
    family: 'research',
    accent: '#00629b',
    mark: 'ieee',
    url: 'https://spectrum.ieee.org',
    path: 'feeds/feed.rss',
    summary: { en: 'Follow robotics, semiconductor and electrical engineering news from IEEE Spectrum.', zh: '关注 IEEE Spectrum 机器人、半导体与电子工程前沿报道。' },
  }),
  feedSpec({
    id: 'mit-tech-review',
    name: 'MIT Technology Review',
    family: 'research',
    accent: '#e01b24',
    mark: 'generic:book',
    url: 'https://www.technologyreview.com',
    path: 'feed/',
    summary: { en: 'Read emerging technology analysis from MIT Technology Review.', zh: '阅读《麻省理工科技评论》新兴技术深度分析。' },
  }),
  feedSpec({
    id: 'openai-news',
    name: 'OpenAI News',
    family: 'ai',
    accent: '#10a37f',
    mark: 'generic:model',
    url: 'https://openai.com',
    path: 'news/rss.xml',
    summary: { en: 'Track official model releases, safety research and product updates from OpenAI.', zh: '跟踪 OpenAI 官方模型发布、安全研究与产品更新。' },
  }),
  feedSpec({
    id: 'deepmind-blog',
    name: 'Google DeepMind Blog',
    family: 'ai',
    accent: '#4285f4',
    mark: 'generic:model',
    url: 'https://deepmind.google',
    path: 'blog/rss.xml',
    summary: { en: 'Follow AI and science research publications from Google DeepMind.', zh: '关注 Google DeepMind 人工智能与科学计算研究博文。' },
  }),
  feedSpec({
    id: 'bair-blog',
    name: 'BAIR Blog',
    family: 'research',
    accent: '#003262',
    mark: 'generic:book',
    url: 'https://bair.berkeley.edu',
    path: 'blog/feed.xml',
    summary: { en: 'Read research essays from Berkeley Artificial Intelligence Research.', zh: '阅读伯克利人工智能研究实验室（BAIR）学术博客。' },
  }),
  feedSpec({
    id: 'huggingface-blog',
    name: 'Hugging Face Blog',
    family: 'ai',
    accent: '#ffcc00',
    mark: 'huggingface',
    url: 'https://huggingface.co',
    path: 'blog/feed.xml',
    summary: { en: 'Follow open-weights model guides and benchmarks on the Hugging Face Blog.', zh: '订阅 Hugging Face 官方开源模型教程与评测博客。' },
  }),
  feedSpec({
    id: 'nature-news',
    name: 'Nature',
    family: 'research',
    accent: '#c41230',
    mark: 'generic:book',
    url: 'https://www.nature.com',
    path: 'nature.rss',
    summary: { en: 'Read multidisciplinary scientific research highlights from Nature.', zh: '阅读《自然》（Nature）多学科前沿科学研究摘要。' },
  }),
  {
    id: 'who-gho',
    name: 'WHO Global Health Observatory',
    family: 'data',
    cost: 'free',
    accent: '#0093d5',
    mark: 'worldhealthorganization',
    summary: { en: 'Query public global health indicators from the WHO OData API.', zh: '查询世界卫生组织（WHO）全球卫生观察站公开统计指标。' },
    server: { kind: 'fixed', url: 'https://ghoapi.azureedge.net/api', editable: true },
    auth: { kind: 'none' },
    tested: 'WHO GHO OData REST API',
    operations: [{
      kind: 'rest-list',
      id: 'indicators.list',
      title: { en: 'Health indicators', zh: '健康统计指标' },
      description: 'List global health statistical indicators published by the World Health Organization.',
      path: 'Indicator',
      itemsPath: ['value'],
      row: { id: ['IndicatorCode'], title: ['IndicatorName'], detail: ['Language'] },
    }],
  },
  {
    id: 'nasa',
    name: 'NASA Open Data',
    family: 'research',
    cost: 'free',
    accent: '#0b3d91',
    mark: 'nasa',
    summary: { en: 'Search public NASA mission imagery and earth/space datasets.', zh: '检索美国宇航局（NASA）公开任务影像与航天科学数据。' },
    server: { kind: 'fixed', url: 'https://images-api.nasa.gov', editable: true },
    auth: { kind: 'none' },
    tested: 'NASA Image and Video Library REST API',
    operations: [{
      kind: 'rest-list',
      id: 'assets.search',
      title: { en: 'Mission media', zh: '航天影像检索' },
      description: 'Search public NASA imagery and mission archives without requiring a private key.',
      path: 'search',
      itemsPath: ['collection', 'items'],
      queryParam: 'q',
      defaultQuery: 'artemis',
      row: { id: ['data.0.nasa_id'], title: ['data.0.title'], detail: ['data.0.center'], at: ['data.0.date_created'] },
    }],
  },
]

/** Compiled declarative apps exported into the main app registry. */
export const declarativeApps: readonly AppDefinition[] = declarativeSpecs.map(compileDeclarativeApp)
