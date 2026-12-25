/**
 * Paperless-ngx document archive over its REST API (`Authorization: Token`).
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppEvent, CheckResult, LocalText, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

const PageMeta = z.object({
  count: z.number().optional(),
  next: z.string().nullish(),
})

const PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'page',
  read: (body) => {
    const nextUrl = PageMeta.parse(body).next
    if (nextUrl == null || nextUrl === '') return undefined
    if (!URL.canParse(nextUrl, 'http://local/')) return undefined
    return new URL(nextUrl, 'http://local/').searchParams.get('page') ?? undefined
  },
}

const Note = z.object({
  id: z.number(),
  note: z.string(),
  created: z.string().nullish(),
  user: z.union([z.number(), z.object({ username: z.string() })]).nullish(),
})

const Document = z.object({
  id: z.number(),
  correspondent: z.number().nullish(),
  document_type: z.number().nullish(),
  storage_path: z.number().nullish(),
  title: z.string(),
  content: z.string().nullish(),
  tags: z.array(z.number()).default([]),
  created: z.string().nullish(),
  created_date: z.string().nullish(),
  modified: z.string().nullish(),
  added: z.string().nullish(),
  archive_serial_number: z.number().nullish(),
  original_file_name: z.string().nullish(),
  notes: z.array(Note).nullish(),
})

const Tag = z.object({
  id: z.number(),
  slug: z.string().nullish(),
  name: z.string(),
  color: z.string().nullish(),
  document_count: z.number().nullish(),
})

const Correspondent = z.object({
  id: z.number(),
  slug: z.string().nullish(),
  name: z.string(),
  document_count: z.number().nullish(),
})

const Profile = z.object({
  username: z.string(),
})

function paginated<T extends z.ZodType>(item: T) {
  return z.object({ count: z.number().optional(), next: z.string().nullish(), results: z.array(item) })
}

function docUrl(baseUrl: string, id: number): string {
  return `${baseUrl}/documents/${id}/details`
}

function noteAuthor(user: z.infer<typeof Note>['user']): string {
  if (user == null) return ''
  return typeof user === 'number' ? String(user) : user.username
}

function baseDocumentFields(doc: z.infer<typeof Document>) {
  return {
    id: doc.id,
    title: doc.title,
    correspondent: doc.correspondent ?? null,
    documentType: doc.document_type ?? null,
    tags: [...doc.tags],
    created: doc.created ?? doc.created_date ?? '',
    added: doc.added ?? '',
    modified: doc.modified ?? '',
  }
}

function documentRow(baseUrl: string, doc: z.infer<typeof Document>) {
  return {
    ...baseDocumentFields(doc),
    originalFileName: doc.original_file_name ?? '',
    snippet: clip(doc.content, 300),
    url: docUrl(baseUrl, doc.id),
  }
}

const DocumentId = z.number().int().positive().describe('Numeric Paperless-ngx document ID')

const UpdateDocumentInput = z.strictObject({
  id: DocumentId,
  title: z.string().min(1).max(255).optional().describe('New document title'),
  correspondent: z.number().int().positive().nullable().optional().describe('Correspondent ID, or null to clear'),
  documentType: z.number().int().positive().nullable().optional().describe('Document type ID, or null to clear'),
  tags: z.array(z.number().int().positive()).optional().describe('Replacement array of tag IDs'),
  created: z.string().min(1).optional().describe('ISO date or timestamp when the document was created'),
  archiveSerialNumber: z.number().int().nonnegative().nullable().optional().describe('Archive serial number, or null to clear'),
})

function formatUpdatePreview(input: z.infer<typeof UpdateDocumentInput>): string {
  const lines = [`Update document #${input.id}`]
  if (input.title !== undefined) lines.push(`Title: ${input.title}`)
  if (input.correspondent !== undefined) lines.push(`Correspondent: ${input.correspondent === null ? '(none)' : String(input.correspondent)}`)
  if (input.documentType !== undefined) lines.push(`Document type: ${input.documentType === null ? '(none)' : String(input.documentType)}`)
  if (input.tags !== undefined) lines.push(`Tags: ${input.tags.join(', ')}`)
  if (input.created !== undefined) lines.push(`Created: ${input.created}`)
  if (input.archiveSerialNumber !== undefined) {
    lines.push(`Archive serial number: ${input.archiveSerialNumber === null ? '(none)' : String(input.archiveSerialNumber)}`)
  }
  return lines.join('\n')
}

const ADDED_FIELDS = {
  id: { en: 'Document ID', zh: '文档编号' },
  title: { en: 'Title', zh: '标题' },
  correspondent: { en: 'Correspondent ID', zh: '往来方编号' },
  created: { en: 'Created date', zh: '创建日期' },
  added: { en: 'Added time', zh: '入库时间' },
  originalFileName: { en: 'Original file name', zh: '原始文件名' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

async function checkPaperless({ http }: AppContext): Promise<CheckResult> {
  const profile = await http.json(Profile, { path: 'api/profile/' })
  const countRes = await http.send({ path: 'api/documents/', query: { page_size: 1 } })
  let count = 0
  try {
    const parsed = z.object({ count: z.number() }).safeParse(JSON.parse(countRes.text()))
    if (parsed.success) count = parsed.data.count
  } catch (error: unknown) {
    // Profile already confirmed sign-in; fall back to 0 when the optional count response is non-JSON.
    void error
  }
  const version = countRes.headers['x-version']
  return {
    account: profile.username,
    ...version === undefined ? {} : { version },
    detail: { en: `${count} documents`, zh: `${count} 份文档` },
  }
}

/** The Paperless-ngx app. */
export const paperless = defineApp({
  id: 'paperless',
  name: 'Paperless-ngx',
  summary: { en: 'Scanned documents, OCR text, tags, and correspondents on your own server', zh: '自有服务器上的扫描文档、OCR 文本、标签与往来方' },
  family: 'office',
  cost: 'free',
  mark: 'paperlessngx',
  server: { kind: 'self-hosted', placeholder: 'https://docs.example.com' },
  auth: [tokenAuth({
    prefix: 'Token ',
    helpPath: 'profile',
    help: {
      en: 'Open My Profile on your Paperless-ngx server, generate an API token, and paste it here.',
      zh: '在 Paperless-ngx 服务器上打开「我的资料」，生成 API 令牌并粘贴到这里。',
    },
  })],
  operations: [
    operation({
      id: 'documents.search',
      title: { en: 'Search documents', zh: '搜索文档' },
      description: 'Search or list documents by full OCR text, title, tag IDs, or correspondent ID. Returns compact document summaries with snippets.',
      effect: 'read',
      input: z.strictObject({
        query: z.string().optional().describe('Text to search across title and extracted OCR content'),
        title: z.string().optional().describe('Substring to match in document titles only'),
        tags: z.array(z.number().int().positive()).optional().describe('Filter to documents carrying any of these tag IDs'),
        correspondent: z.number().int().positive().optional().describe('Filter by correspondent ID'),
        ordering: z.enum(['-added', 'added', '-created', 'created', 'title', '-title']).default('-added').describe('Sort order'),
      }),
      async run({ http, connection, maxItems }, input) {
        const Page = paginated(Document)
        const { items, more } = await http.list(
          body => Page.parse(body).results,
          {
            path: 'api/documents/',
            query: {
              page_size: 50,
              ordering: input.ordering,
              text: input.query,
              title_search: input.title,
              tags__id__in: input.tags === undefined || input.tags.length === 0 ? undefined : input.tags.join(','),
              correspondent: input.correspondent,
            },
          },
          PAGES,
          maxItems,
        )
        return { more, data: items.map(doc => documentRow(connection.baseUrl, doc)) }
      },
    }),
    operation({
      id: 'documents.read',
      title: { en: 'Read a document', zh: '阅读文档' },
      description: 'Read one document with its metadata, extracted OCR text content, and user notes.',
      effect: 'read',
      input: z.strictObject({ id: DocumentId }),
      async run({ http, connection }, { id }) {
        const doc = await http.json(Document, { path: 'api/documents/{id}/', params: { id } })
        const url = docUrl(connection.baseUrl, doc.id)
        return {
          url,
          data: {
            ...baseDocumentFields(doc),
            archiveSerialNumber: doc.archive_serial_number ?? null,
            originalFileName: doc.original_file_name ?? '',
            content: clip(doc.content, 20_000),
            notes: (doc.notes ?? []).map(note => ({
              id: note.id,
              note: clip(note.note, 2_000),
              created: note.created ?? '',
              author: noteAuthor(note.user),
            })),
            url,
          },
        }
      },
    }),
    operation({
      id: 'documents.update',
      title: { en: 'Update a document', zh: '修改文档元数据' },
      description: 'Update metadata of an existing document such as title, correspondent, document type, tags, created date, or archive serial number.',
      effect: 'write',
      input: UpdateDocumentInput,
      preview: formatUpdatePreview,
      async run({ http, connection }, input) {
        const payload: Record<string, JsonValue> = {}
        if (input.title !== undefined) payload['title'] = input.title
        if (input.correspondent !== undefined) payload['correspondent'] = input.correspondent
        if (input.documentType !== undefined) payload['document_type'] = input.documentType
        if (input.tags !== undefined) payload['tags'] = [...input.tags]
        if (input.created !== undefined) payload['created'] = input.created
        if (input.archiveSerialNumber !== undefined) payload['archive_serial_number'] = input.archiveSerialNumber
        const updated = await http.json(Document, {
          method: 'PATCH',
          path: 'api/documents/{id}/',
          params: { id: input.id },
          json: payload,
        })
        const url = docUrl(connection.baseUrl, updated.id)
        return {
          url,
          data: {
            id: updated.id,
            title: updated.title,
            correspondent: updated.correspondent ?? null,
            documentType: updated.document_type ?? null,
            tags: [...updated.tags],
            url,
          },
        }
      },
    }),
    operation({
      id: 'documents.note',
      title: { en: 'Add a note', zh: '添加备注' },
      description: 'Append a text note to a document. Returns the document ID and updated note count.',
      effect: 'write',
      input: z.strictObject({
        id: DocumentId,
        note: z.string().min(1).max(4_000).describe('Note text to attach to the document'),
      }),
      preview: input => `Add note to document #${input.id}\n\n${input.note}`,
      async run({ http, connection }, input) {
        const notes = await http.json(z.array(Note), {
          method: 'POST',
          path: 'api/documents/{id}/notes/',
          params: { id: input.id },
          json: { note: input.note },
        })
        const url = docUrl(connection.baseUrl, input.id)
        const latest = notes.at(-1)
        return {
          url,
          data: {
            documentId: input.id,
            notesCount: notes.length,
            ...latest === undefined ? {} : { noteId: latest.id },
            url,
          },
        }
      },
    }),
    operation({
      id: 'documents.delete',
      title: { en: 'Delete a document', zh: '删除文档' },
      description: 'Delete a document from Paperless-ngx by ID.',
      effect: 'delete',
      input: z.strictObject({ id: DocumentId }),
      preview: input => `Delete document #${input.id}`,
      async run({ http }, { id }) {
        await http.send({ method: 'DELETE', path: 'api/documents/{id}/', params: { id } })
        return { data: { id, deleted: true } }
      },
    }),
    operation({
      id: 'tags.list',
      title: { en: 'List tags', zh: '列出标签' },
      description: 'List tags configured in Paperless-ngx with their IDs, names, colors, and document counts.',
      effect: 'read',
      input: z.strictObject({}),
      async run({ http, maxItems }) {
        const Page = paginated(Tag)
        const { items, more } = await http.list(
          body => Page.parse(body).results,
          { path: 'api/tags/', query: { page_size: 50 } },
          PAGES,
          maxItems,
        )
        return {
          more,
          data: items.map(tag => ({
            id: tag.id,
            name: tag.name,
            slug: tag.slug ?? '',
            color: tag.color ?? '',
            documentCount: tag.document_count ?? 0,
          })),
        }
      },
    }),
    operation({
      id: 'tags.create',
      title: { en: 'Create a tag', zh: '新建标签' },
      description: 'Create a new tag in Paperless-ngx. Returns the tag ID and name.',
      effect: 'write',
      input: z.strictObject({
        name: z.string().min(1).max(128).describe('Tag name'),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/u, 'Hex color such as #2a7ae2').optional().describe('Optional hex color'),
      }),
      preview: input => input.color === undefined ? `Create tag "${input.name}"` : `Create tag "${input.name}"\nColor: ${input.color}`,
      async run({ http }, input) {
        const created = await http.json(Tag, {
          method: 'POST',
          path: 'api/tags/',
          json: { name: input.name, ...input.color === undefined ? {} : { color: input.color } },
        })
        return { data: { id: created.id, name: created.name, slug: created.slug ?? '' } }
      },
    }),
    operation({
      id: 'correspondents.list',
      title: { en: 'List correspondents', zh: '列出往来方' },
      description: 'List correspondents in Paperless-ngx with their IDs, names, and document counts.',
      effect: 'read',
      input: z.strictObject({}),
      async run({ http, maxItems }) {
        const Page = paginated(Correspondent)
        const { items, more } = await http.list(
          body => Page.parse(body).results,
          { path: 'api/correspondents/', query: { page_size: 50 } },
          PAGES,
          maxItems,
        )
        return {
          more,
          data: items.map(item => ({
            id: item.id,
            name: item.name,
            slug: item.slug ?? '',
            documentCount: item.document_count ?? 0,
          })),
        }
      },
    }),
  ],
  events: {
    triggers: [{
      id: 'document.added',
      title: { en: 'A document is added', zh: '有新文档入库' },
      fields: ADDED_FIELDS,
    }],
    async poll({ http, connection }, cursor) {
      const Page = paginated(Document)
      if (cursor === undefined) {
        const latest = await http.json(Page, { path: 'api/documents/', query: { ordering: '-added', page_size: 1 } })
        const newestAdded = latest.results[0]?.added
        return { events: [], cursor: newestAdded != null && newestAdded !== '' ? newestAdded : new Date().toISOString() }
      }
      const { items } = await http.list(
        body => Page.parse(body).results,
        { path: 'api/documents/', query: { ordering: 'added', added__gt: cursor, page_size: 50 } },
        PAGES,
        500,
      )
      const cursorMs = Date.parse(cursor)
      const fresh = items
        .filter(doc => doc.added != null && doc.added !== '' && Date.parse(doc.added) > cursorMs)
        .sort((left, right) => Date.parse(left.added ?? '') - Date.parse(right.added ?? ''))
      const events: AppEvent[] = fresh.map((doc) => {
        const url = docUrl(connection.baseUrl, doc.id)
        const added = doc.added ?? ''
        return {
          id: `document.added/${doc.id}`,
          trigger: 'document.added',
          title: doc.title,
          subject: `#${doc.id}`,
          url,
          at: Date.parse(added),
          data: {
            id: doc.id,
            title: doc.title,
            correspondent: doc.correspondent ?? null,
            created: doc.created ?? doc.created_date ?? '',
            added,
            originalFileName: doc.original_file_name ?? '',
            url,
          },
        }
      })
      const nextCursor = fresh.at(-1)?.added ?? cursor
      return { events, cursor: nextCursor }
    },
  },
  presentation: {
    accent: '#17541f',
    views: [
      {
        id: 'recent',
        title: { en: 'Recent documents', zh: '最近文档' },
        operation: 'documents.search',
        input: { ordering: '-added' },
        empty: { en: 'No documents in archive', zh: '归档库中暂无文档' },
      },
      {
        id: 'correspondents',
        title: { en: 'Correspondents', zh: '往来方' },
        operation: 'correspondents.list',
        input: {},
        empty: { en: 'No correspondents', zh: '暂无往来方' },
      },
      {
        id: 'tags',
        title: { en: 'Tags', zh: '标签' },
        operation: 'tags.list',
        input: {},
        empty: { en: 'No tags', zh: '暂无标签' },
      },
    ],
    results: {
      'documents.search': { kind: 'items', title: 'title', details: ['originalFileName', 'snippet'], at: 'added', tags: 'tags', url: 'url' },
      'documents.read': { kind: 'document', title: 'title', text: 'content', format: 'plain', url: 'url' },
      'tags.list': { kind: 'items', title: 'name', details: ['documentCount'] },
      'correspondents.list': { kind: 'items', title: 'name', details: ['documentCount'] },
    },
    drafts: {
      'documents.note': { kind: 'entry', title: 'id', text: 'note' },
      'tags.create': { kind: 'entry', title: 'name', details: ['color'] },
    },
  } satisfies AppPresentation,
  examples: [
    { en: 'Find all utility invoices from this year and total them', zh: '查找今年所有的水电账单并汇总金额' },
    { en: 'Tag document 42 as tax-2026 and attach a payment note', zh: '给 42 号文档打上税务标签并附上付款备注' },
    { en: 'Watch Paperless-ngx for newly scanned receipts', zh: '关注 Paperless-ngx 中新扫描入库的收据' },
  ],
  tested: 'Paperless-ngx REST API (documentation of December 2026)',
  check: checkPaperless,
})
