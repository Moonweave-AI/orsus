/**
 * BookStack REST API app definition: books, chapters, pages, and search.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AuthMethod, OperationDefinition, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { localizedAppError } from '../locales.ts'

const PAGES: PageStyle = { kind: 'offset', offset: 'offset', size: 'count', perPage: 100 }

const BookSummary = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
})

const BookPageNode = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  type: z.string().optional(),
  url: z.string().nullish(),
  updated_at: z.string().nullish(),
})

const BookContentNode = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  type: z.string(),
  url: z.string().nullish(),
  updated_at: z.string().nullish(),
  pages: z.array(BookPageNode).nullish(),
})

const BookDetail = BookSummary.extend({
  contents: z.array(BookContentNode).nullish(),
})

const PageSummary = z.object({
  id: z.number().int(),
  book_id: z.number().int(),
  chapter_id: z.number().int().nullish(),
  name: z.string(),
  slug: z.string(),
  draft: z.boolean().default(false),
  priority: z.number().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
})

const PageDetail = PageSummary.extend({
  markdown: z.string().nullish(),
  html: z.string().nullish(),
  revision_count: z.number().nullish(),
})

const SearchHit = z.object({
  id: z.number().int(),
  type: z.string(),
  name: z.string(),
  slug: z.string().nullish(),
  book_id: z.number().int().nullish(),
  chapter_id: z.number().int().nullish(),
  url: z.string().nullish(),
  updated_at: z.string().nullish(),
  preview_html: z.object({
    content: z.string().nullish(),
  }).nullish(),
})

const CheckBooks = z.object({
  total: z.number().int(),
  data: z.array(z.unknown()),
})

const positiveId = z.number().int().positive()

function bookRow(book: z.infer<typeof BookSummary>): Record<string, string | number> {
  return {
    id: book.id,
    name: book.name,
    slug: book.slug,
    description: clip(book.description, 300),
    ...book.updated_at == null ? {} : { updated: book.updated_at },
  }
}

function pageRow(page: z.infer<typeof PageSummary>): Record<string, string | number | boolean> {
  return {
    id: page.id,
    bookId: page.book_id,
    ...page.chapter_id == null || page.chapter_id === 0 ? {} : { chapterId: page.chapter_id },
    name: page.name,
    slug: page.slug,
    draft: page.draft,
    ...page.updated_at == null ? {} : { updated: page.updated_at },
  }
}

const bookstackAuth: AuthMethod = {
  id: 'token',
  label: { en: 'API token', zh: 'API 令牌' },
  kind: 'fields',
  fields: [
    { key: 'tokenId', label: { en: 'Token ID', zh: '令牌 ID' }, kind: 'text' },
    { key: 'tokenSecret', label: { en: 'Token secret', zh: '令牌密钥' }, kind: 'secret' },
  ],
  help: {
    en: 'Open your profile menu › My Account › API Tokens, create a token, and paste its Token ID and Token Secret here.',
    zh: '打开个人菜单 ›「我的账户」›「API 令牌」，创建令牌并在此粘贴令牌 ID 和令牌密钥。',
  },
  authorize: (request, values) => ({
    ...request,
    headers: { ...request.headers, authorization: `Token ${values['tokenId'] ?? ''}:${values['tokenSecret'] ?? ''}` },
  }),
}

const bookstackOperations: readonly OperationDefinition[] = [
  operation({
    id: 'books.list',
    title: { en: 'List books', zh: '列出书籍' },
    description: 'List books visible to the account, newest change first. Returns id, name, slug, description, and update time.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const read = (body: unknown) => z.object({ data: z.array(BookSummary) }).parse(body).data
      const { items, more } = await http.list(read, { path: 'api/books', query: { sort: '-updated_at' } }, PAGES, maxItems)
      return { more, data: items.map(bookRow) }
    },
  }),
  operation({
    id: 'books.read',
    title: { en: 'Read a book', zh: '查看书籍目录' },
    description: 'Read one book with its description and table of contents (chapters and pages).',
    effect: 'read',
    input: z.strictObject({ bookId: positiveId.describe('Book id') }),
    async run({ http }, { bookId }) {
      const book = await http.json(BookDetail, { path: 'api/books/{id}', params: { id: bookId } })
      return {
        data: {
          ...bookRow(book),
          contents: (book.contents ?? []).map(item => ({
            id: item.id,
            type: item.type,
            name: item.name,
            slug: item.slug,
            ...item.url == null ? {} : { url: item.url },
            ...item.pages == null ? {} : {
              pages: item.pages.map(page => ({
                id: page.id,
                name: page.name,
                slug: page.slug,
                ...page.url == null ? {} : { url: page.url },
              })),
            },
          })),
        },
      }
    },
  }),
  operation({
    id: 'pages.list',
    title: { en: 'List pages', zh: '列出页面' },
    description: 'List pages, optionally filtered to one book or chapter, newest change first. Returns id, name, parent ids, draft flag, and update time.',
    effect: 'read',
    input: z.strictObject({
      bookId: positiveId.optional().describe('Only pages inside this book'),
      chapterId: positiveId.optional().describe('Only pages inside this chapter'),
    }),
    async run({ http, maxItems }, input) {
      const read = (body: unknown) => z.object({ data: z.array(PageSummary) }).parse(body).data
      const { items, more } = await http.list(read, {
        path: 'api/pages',
        query: {
          sort: '-updated_at',
          'filter[book_id]': input.bookId,
          'filter[chapter_id]': input.chapterId,
        },
      }, PAGES, maxItems)
      return { more, data: items.map(pageRow) }
    },
  }),
  operation({
    id: 'pages.read',
    title: { en: 'Read a page', zh: '阅读页面' },
    description: 'Read one BookStack page by id, returning its metadata and clipped Markdown or HTML text.',
    effect: 'read',
    input: z.strictObject({ id: positiveId.describe('Page id') }),
    async run({ http }, { id }) {
      const page = await http.json(PageDetail, { path: 'api/pages/{id}', params: { id } })
      const markdown = page.markdown ?? ''
      const text = markdown.trim() !== '' ? markdown : (page.html ?? '')
      const format = markdown.trim() !== '' ? 'markdown' : 'html'
      return {
        data: {
          ...pageRow(page),
          format,
          ...page.revision_count == null ? {} : { revisions: page.revision_count },
          text: clip(text, 40_000),
        },
      }
    },
  }),
  operation({
    id: 'content.search',
    title: { en: 'Search wiki', zh: '搜索知识库' },
    description: 'Search across books, chapters, pages, and shelves using BookStack search syntax. Returns type, id, name, address, and excerpt.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('Search terms or BookStack query filters such as {type:page}'),
    }),
    async run({ http, maxItems }, { query }) {
      const read = (body: unknown) => z.object({ data: z.array(SearchHit) }).parse(body).data
      const { items, more } = await http.list(read, { path: 'api/search', query: { query } }, PAGES, maxItems)
      return {
        more,
        data: items.map(hit => ({
          id: hit.id,
          type: hit.type,
          name: hit.name,
          ...hit.book_id != null ? { bookId: hit.book_id } : hit.type === 'book' ? { bookId: hit.id } : {},
          ...hit.chapter_id == null || hit.chapter_id === 0 ? {} : { chapterId: hit.chapter_id },
          ...hit.url == null ? {} : { url: hit.url },
          ...hit.updated_at == null ? {} : { updated: hit.updated_at },
          ...hit.preview_html?.content == null ? {} : { excerpt: clip(hit.preview_html.content, 300) },
        })),
      }
    },
  }),
  operation({
    id: 'pages.create',
    title: { en: 'Create a page', zh: '新建页面' },
    description: 'Create a new page inside a book or chapter using Markdown content. Returns the created page id and metadata.',
    effect: 'write',
    input: z.strictObject({
      name: z.string().min(1).max(255).describe('Page title'),
      bookId: positiveId.optional().describe('Book id when creating directly in a book'),
      chapterId: positiveId.optional().describe('Chapter id when creating inside a chapter'),
      markdown: z.string().describe('Page body in Markdown'),
    }).refine(value => value.bookId !== undefined || value.chapterId !== undefined, {
      message: 'Provide bookId or chapterId',
    }),
    preview(input) {
      const target = input.chapterId !== undefined ? `chapter ${input.chapterId}` : `book ${input.bookId}`
      return `Create page "${input.name}" in ${target}\n\n${input.markdown}`
    },
    // BookStack files a page by its chapter when one is given, so the chapter's book is the one that counts.
    async locate({ http }, input) {
      if (input.chapterId === undefined) return [String(input.bookId)]
      const chapter = await http.json(z.object({ book_id: positiveId }), { path: 'api/chapters/{id}', params: { id: input.chapterId } })
      if (input.bookId !== undefined && input.bookId !== chapter.book_id) {
        throw localizedAppError('error.chapterBook', 'INTEGRATION_INVALID_INPUT')
      }
      return [String(chapter.book_id)]
    },
    async run({ http }, input) {
      const page = await http.json(PageDetail, {
        method: 'POST',
        path: 'api/pages',
        json: {
          name: input.name,
          markdown: input.markdown,
          ...input.bookId === undefined ? {} : { book_id: input.bookId },
          ...input.chapterId === undefined ? {} : { chapter_id: input.chapterId },
        },
      })
      return { data: pageRow(page) }
    },
  }),
  operation({
    id: 'pages.update',
    title: { en: 'Update a page', zh: '更新页面' },
    description: 'Update the title or Markdown content of an existing BookStack page. Returns the updated page metadata.',
    effect: 'write',
    input: z.strictObject({
      id: positiveId.describe('Page id'),
      name: z.string().min(1).max(255).optional().describe('New page title'),
      markdown: z.string().optional().describe('Replacement Markdown body'),
    }).refine(value => value.name !== undefined || value.markdown !== undefined, {
      message: 'Provide name or markdown to update',
    }),
    preview(input) {
      const lines = [`Update page ${input.id}`]
      if (input.name !== undefined) lines.push(`Title: ${input.name}`)
      if (input.markdown !== undefined) lines.push('', input.markdown)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const page = await http.json(PageDetail, {
        method: 'PUT',
        path: 'api/pages/{id}',
        params: { id: input.id },
        json: {
          ...input.name === undefined ? {} : { name: input.name },
          ...input.markdown === undefined ? {} : { markdown: input.markdown },
        },
      })
      return { data: pageRow(page) }
    },
  }),
  operation({
    id: 'pages.delete',
    title: { en: 'Delete a page', zh: '删除页面' },
    description: 'Delete a BookStack page by id.',
    effect: 'delete',
    input: z.strictObject({ id: positiveId.describe('Page id') }),
    preview: input => `Delete page ${input.id}`,
    async run({ http }, { id }) {
      await http.send({ method: 'DELETE', path: 'api/pages/{id}', params: { id } })
      return { data: { id, deleted: true } }
    },
  }),
]

const bookstackPresentation: AppPresentation = {
  accent: '#0288d1',
  views: [
    {
      id: 'pages',
      title: { en: 'Recent pages', zh: '最近页面' },
      operation: 'pages.list',
      input: {},
      empty: { en: 'No pages yet', zh: '暂无页面' },
    },
    {
      id: 'books',
      title: { en: 'Books', zh: '书籍' },
      operation: 'books.list',
      input: {},
      empty: { en: 'No books yet', zh: '暂无书籍' },
    },
  ],
  results: {
    'books.list': { kind: 'items', title: 'name', details: ['slug', 'description'], at: 'updated' },
    'books.read': { kind: 'items', rows: 'contents', title: 'name', details: ['type', 'slug'], url: 'url' },
    'pages.list': { kind: 'items', title: 'name', details: ['slug'], at: 'updated' },
    'pages.read': { kind: 'document', title: 'name', text: 'text', format: 'markdown' },
    'content.search': { kind: 'items', title: 'name', details: ['type', 'excerpt'], url: 'url' },
  },
  drafts: {
    'pages.create': { kind: 'entry', place: 'bookId', title: 'name', text: 'markdown' },
  },
  scope: {
    title: { en: 'Books', zh: '书籍' },
    operation: 'books.list',
    input: {},
    value: 'id',
    label: 'name',
    parameter: 'bookId',
  },
}

/** The BookStack app. */
export const bookstack = defineApp({
  id: 'bookstack',
  name: 'BookStack',
  summary: { en: 'Books, chapters, and pages on your own BookStack wiki', zh: '自有 BookStack 知识库中的书籍、章节与页面' },
  family: 'pages',
  cost: 'free',
  mark: 'bookstack',
  server: { kind: 'self-hosted', placeholder: 'https://docs.example.com' },
  auth: [bookstackAuth],
  operations: bookstackOperations,
  presentation: bookstackPresentation,
  examples: [
    { en: 'Search our BookStack wiki for the production deploy runbook and summarize each step', zh: '在 BookStack 知识库中搜索生产环境部署手册并总结步骤' },
    { en: 'Check the Onboarding book for outdated setup pages', zh: '检查入职手册书籍中需要更新的环境配置页面' },
    { en: 'Draft a troubleshooting page in the Operations book from this incident note', zh: '根据这次故障记录在运维书籍中起草一篇排查页面' },
  ],
  tested: 'BookStack REST API (documentation of December 2026)',
  async check({ connection, http }) {
    const { total } = await http.json(CheckBooks, { path: 'api/books', query: { count: 1 } })
    return {
      account: new URL(connection.baseUrl).host,
      detail: { en: `${total} books`, zh: `${total} 本书` },
    }
  },
})
