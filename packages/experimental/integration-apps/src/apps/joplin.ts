/**
 * Joplin desktop Data API app definition: local notes, notebooks, tags, search, and change events.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, AppHttp, AuthMethod, EventSource, LocalText, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { localizedAppError } from '../locales.ts'

const PAGES: PageStyle = { kind: 'page', page: 'page', size: 'limit', perPage: 100 }
const NOTE_LIST_FIELDS = 'id,parent_id,title,is_todo,todo_completed,updated_time'
const NOTE_READ_FIELDS = 'id,parent_id,title,body,is_todo,todo_completed,created_time,updated_time,source_url'
const FOLDER_FIELDS = 'id,title,parent_id,updated_time'
const TAG_FIELDS = 'id,title,updated_time'

const Folder = z.object({
  id: z.string(),
  title: z.string(),
  parent_id: z.string().nullish(),
  updated_time: z.number().nullish(),
})

const NoteSummary = z.object({
  id: z.string(),
  parent_id: z.string().nullish(),
  title: z.string(),
  is_todo: z.number().nullish(),
  todo_completed: z.number().nullish(),
  updated_time: z.number().nullish(),
})

const NoteDetail = NoteSummary.extend({
  body: z.string().nullish(),
  created_time: z.number().nullish(),
  source_url: z.string().nullish(),
})

const Tag = z.object({
  id: z.string(),
  title: z.string(),
  updated_time: z.number().nullish(),
})

const EventItem = z.object({
  id: z.number().int(),
  item_type: z.number().int(),
  item_id: z.string(),
  type: z.number().int(),
  created_time: z.number(),
})

const EventsPage = z.object({
  items: z.array(EventItem),
  has_more: z.boolean().default(false),
  cursor: z.union([z.string(), z.number()]).nullish(),
})

function msToIso(ms: number | null | undefined): string | undefined {
  return ms == null || ms <= 0 ? undefined : new Date(ms).toISOString()
}

function folderRow(folder: z.infer<typeof Folder>): Record<string, string> {
  const updated = msToIso(folder.updated_time)
  return {
    id: folder.id,
    title: folder.title,
    ...folder.parent_id == null || folder.parent_id === '' ? {} : { parentId: folder.parent_id },
    ...updated === undefined ? {} : { updated },
  }
}

function noteRow(note: z.infer<typeof NoteSummary>): Record<string, string | boolean> {
  const updated = msToIso(note.updated_time)
  const completed = msToIso(note.todo_completed)
  return {
    id: note.id,
    title: note.title,
    ...note.parent_id == null || note.parent_id === '' ? {} : { folderId: note.parent_id },
    isTodo: note.is_todo === 1,
    ...completed === undefined ? {} : { todoCompleted: completed },
    ...updated === undefined ? {} : { updated },
  }
}

const joplinId = z.string().regex(/^[a-fA-F0-9]{1,64}$/u).describe('Joplin item id')

function needsQueryToken(url: URL): boolean {
  const path = url.pathname.replace(/\/+$/u, '')
  return path !== '/ping' && !path.endsWith('/ping')
}

function stripAddressQuery(text: string, token: string | undefined): string {
  let cleaned = text.replace(/\bhttps?:\/\/[^\s'"<>()]+/giu, (raw) => {
    if (!URL.canParse(raw)) {
      const cut = raw.indexOf('?')
      return cut === -1 ? raw : raw.slice(0, cut)
    }
    const parsed = new URL(raw)
    return `${parsed.origin}${parsed.pathname}`
  })
  cleaned = cleaned.replace(/([?&]token=)[^&\s'"<>)]*/giu, '$1[redacted]')
  if (token !== undefined && token !== '') {
    cleaned = cleaned.split(token).join('[secret]')
    const encoded = encodeURIComponent(token)
    if (encoded !== token) cleaned = cleaned.split(encoded).join('[secret]')
  }
  return cleaned
}

function sanitizeJoplinError(error: unknown, token: string | undefined, signal: AbortSignal): IntegrationError {
  if (error instanceof IntegrationError) {
    const local = error.local === undefined
      ? undefined
      : { en: stripAddressQuery(error.local.en, token), zh: stripAddressQuery(error.local.zh, token) }
    return new IntegrationError(stripAddressQuery(error.message, token), error.code, {
      ...error.problem === undefined ? {} : { problem: error.problem },
      ...error.status === undefined ? {} : { status: error.status },
      ...error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs },
      ...error.uncertain ? { uncertain: true } : {},
      ...local === undefined ? {} : { local },
    })
  }
  if (signal.aborted) {
    return localizedAppError('error.cancelled', 'INTEGRATION_CANCELLED')
  }
  return localizedAppError('error.unreachable', 'INTEGRATION_FAILED', { problem: 'unreachable' })
}

async function runJoplin<T>(context: AppContext, work: (http: AppHttp) => Promise<T>): Promise<T> {
  try {
    return await work(context.http)
  } catch (error: unknown) {
    throw sanitizeJoplinError(error, context.secret('token'), context.signal)
  }
}

const joplinAuth: AuthMethod = {
  id: 'token',
  label: { en: 'Authorization token', zh: '授权令牌' },
  kind: 'fields',
  fields: [{ key: 'token', label: { en: 'Authorization token', zh: '授权令牌' }, kind: 'secret' }],
  help: {
    en: 'In the Joplin desktop app open Tools › Options › Web Clipper, enable the Web Clipper service, and copy the authorization token.',
    zh: '在 Joplin 桌面应用中打开「工具 › 选项 › 网页剪藏」，启用网页剪藏服务并复制授权令牌。',
  },
  authorize(request, values) {
    const url = new URL(request.url)
    const token = values['token'] ?? ''
    if (!needsQueryToken(url) || token === '') {
      url.searchParams.delete('token')
      return { ...request, url: url.toString() }
    }
    url.searchParams.set('token', token)
    return { ...request, url: url.toString() }
  },
}

const joplinOperations: readonly OperationDefinition[] = [
  operation({
    id: 'folders.list',
    title: { en: 'List notebooks', zh: '列出笔记本' },
    description: 'List notebooks (folders) in Joplin. Returns id, title, parent notebook id, and update time.',
    effect: 'read',
    input: z.strictObject({}),
    run(context) {
      return runJoplin(context, async (http) => {
        const read = (body: unknown) => z.object({ items: z.array(Folder) }).parse(body).items
        const { items, more } = await http.list(read, { path: 'folders', query: { fields: FOLDER_FIELDS } }, PAGES, context.maxItems)
        return { more, data: items.map(folderRow) }
      })
    },
  }),
  operation({
    id: 'notes.list',
    title: { en: 'List notes', zh: '列出笔记' },
    description: 'List notes in Joplin, optionally inside one notebook, newest change first. Returns id, title, notebook id, todo status, and update time.',
    effect: 'read',
    input: z.strictObject({
      folderId: joplinId.optional().describe('Notebook id to list notes from; lists all notes when omitted'),
    }),
    run(context, input) {
      return runJoplin(context, async (http) => {
        const read = (body: unknown) => z.object({ items: z.array(NoteSummary) }).parse(body).items
        const query = { fields: NOTE_LIST_FIELDS, order_by: 'updated_time', order_dir: 'DESC' }
        const request = input.folderId === undefined
          ? { path: 'notes', query }
          : { path: 'folders/{folderId}/notes', params: { folderId: input.folderId }, query }
        const { items, more } = await http.list(read, request, PAGES, context.maxItems)
        return { more, data: items.map(noteRow) }
      })
    },
  }),
  operation({
    id: 'notes.search',
    title: { en: 'Search notes', zh: '搜索笔记' },
    description: 'Search notes using Joplin search syntax (keywords, notebook:, tag:, iscompleted:). Returns matching note summaries.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('Joplin search query'),
    }),
    run(context, { query }) {
      return runJoplin(context, async (http) => {
        const read = (body: unknown) => z.object({ items: z.array(NoteSummary) }).parse(body).items
        const { items, more } = await http.list(read, {
          path: 'search',
          query: { query, type: 'note', fields: NOTE_LIST_FIELDS },
        }, PAGES, context.maxItems)
        return { more, data: items.map(noteRow) }
      })
    },
  }),
  operation({
    id: 'notes.read',
    title: { en: 'Read a note', zh: '阅读笔记' },
    description: 'Read one Joplin note by id with its Markdown body, timestamps, and metadata.',
    effect: 'read',
    input: z.strictObject({ id: joplinId }),
    run(context, { id }) {
      return runJoplin(context, async (http) => {
        const note = await http.json(NoteDetail, { path: 'notes/{id}', params: { id }, query: { fields: NOTE_READ_FIELDS } })
        const created = msToIso(note.created_time)
        return {
          ...note.source_url == null || note.source_url === '' ? {} : { url: note.source_url },
          data: {
            ...noteRow(note),
            ...created === undefined ? {} : { created },
            body: clip(note.body, 40_000),
          },
        }
      })
    },
  }),
  operation({
    id: 'tags.list',
    title: { en: 'List tags', zh: '列出标签' },
    description: 'List tags in Joplin. Returns id, title, and update time.',
    effect: 'read',
    input: z.strictObject({}),
    run(context) {
      return runJoplin(context, async (http) => {
        const read = (body: unknown) => z.object({ items: z.array(Tag) }).parse(body).items
        const { items, more } = await http.list(read, { path: 'tags', query: { fields: TAG_FIELDS } }, PAGES, context.maxItems)
        return {
          more,
          data: items.map((tag) => {
            const updated = msToIso(tag.updated_time)
            return { id: tag.id, title: tag.title, ...updated === undefined ? {} : { updated } }
          }),
        }
      })
    },
  }),
  operation({
    id: 'notes.create',
    title: { en: 'Create a note', zh: '新建笔记' },
    description: 'Create a new Markdown note or to-do in Joplin. Returns the created note metadata.',
    effect: 'write',
    input: z.strictObject({
      title: z.string().min(1).describe('Note title'),
      body: z.string().default('').describe('Note content in Markdown'),
      folderId: joplinId.optional().describe('Notebook id to place the note in'),
      isTodo: z.boolean().default(false).describe('Create as a to-do item when true'),
    }),
    preview(input) {
      const header = `Create ${input.isTodo ? 'to-do' : 'note'} "${input.title}"${input.folderId === undefined ? '' : ` in notebook ${input.folderId}`}`
      return input.body === '' ? header : `${header}\n\n${input.body}`
    },
    run(context, input) {
      return runJoplin(context, async (http) => {
        const note = await http.json(NoteDetail, {
          method: 'POST',
          path: 'notes',
          json: {
            title: input.title,
            body: input.body,
            ...input.folderId === undefined ? {} : { parent_id: input.folderId },
            ...input.isTodo ? { is_todo: 1 } : {},
          },
        })
        return { data: noteRow(note) }
      })
    },
  }),
  operation({
    id: 'notes.update',
    title: { en: 'Update a note', zh: '更新笔记' },
    description: 'Update the title, Markdown body, notebook, or completion state of an existing Joplin note.',
    effect: 'write',
    input: z.strictObject({
      id: joplinId,
      title: z.string().min(1).optional().describe('New note title'),
      body: z.string().optional().describe('Replacement Markdown content'),
      folderId: joplinId.optional().describe('Move note to this notebook id'),
      todoCompleted: z.boolean().optional().describe('Mark a to-do completed (true) or open (false)'),
    }).refine(
      value => value.title !== undefined || value.body !== undefined || value.folderId !== undefined || value.todoCompleted !== undefined,
      { message: 'Provide at least one field to update' },
    ),
    preview(input) {
      const lines = [`Update note ${input.id}`]
      if (input.title !== undefined) lines.push(`Title: ${input.title}`)
      if (input.folderId !== undefined) lines.push(`Notebook: ${input.folderId}`)
      if (input.todoCompleted !== undefined) lines.push(`Completed: ${input.todoCompleted ? 'yes' : 'no'}`)
      if (input.body !== undefined) lines.push('', input.body)
      return lines.join('\n')
    },
    // `folderId` is where the note moves to; the notebook it is in now must be chosen as well.
    locate(context, input) {
      return runJoplin(context, async (http) => {
        const note = await http.json(NoteSummary.pick({ parent_id: true }), {
          path: 'notes/{id}', params: { id: input.id }, query: { fields: 'parent_id' },
        })
        return [note.parent_id ?? '', ...input.folderId === undefined ? [] : [input.folderId]]
      })
    },
    run(context, input) {
      return runJoplin(context, async (http) => {
        const note = await http.json(NoteDetail, {
          method: 'PUT',
          path: 'notes/{id}',
          params: { id: input.id },
          json: {
            ...input.title === undefined ? {} : { title: input.title },
            ...input.body === undefined ? {} : { body: input.body },
            ...input.folderId === undefined ? {} : { parent_id: input.folderId },
            ...input.todoCompleted === undefined ? {} : { todo_completed: input.todoCompleted ? Date.now() : 0 },
          },
        })
        return { data: noteRow(note) }
      })
    },
  }),
  operation({
    id: 'folders.create',
    title: { en: 'Create a notebook', zh: '新建笔记本' },
    description: 'Create a new notebook (folder) in Joplin, optionally nested inside a parent notebook.',
    effect: 'write',
    input: z.strictObject({
      title: z.string().min(1).describe('Notebook title'),
      parentId: joplinId.optional().describe('Parent notebook id when nesting'),
    }),
    preview: input => `Create notebook "${input.title}"${input.parentId === undefined ? '' : ` under ${input.parentId}`}`,
    run(context, input) {
      return runJoplin(context, async (http) => {
        const folder = await http.json(Folder, {
          method: 'POST',
          path: 'folders',
          json: {
            title: input.title,
            ...input.parentId === undefined ? {} : { parent_id: input.parentId },
          },
        })
        return { data: folderRow(folder) }
      })
    },
  }),
  operation({
    id: 'notes.delete',
    title: { en: 'Delete a note', zh: '删除笔记' },
    description: 'Delete a note in Joplin, moving it to trash by default or removing it permanently.',
    effect: 'delete',
    input: z.strictObject({
      id: joplinId,
      permanent: z.boolean().default(false).describe('Delete permanently instead of moving to trash'),
    }),
    preview: input => `${input.permanent ? 'Permanently delete' : 'Delete'} note ${input.id}`,
    run(context, input) {
      return runJoplin(context, async (http) => {
        await http.send({
          method: 'DELETE',
          path: 'notes/{id}',
          params: { id: input.id },
          ...input.permanent ? { query: { permanent: 1 } } : {},
        })
        return { data: { id: input.id, deleted: true, permanent: input.permanent } }
      })
    },
  }),
]

const EVENT_ACTIONS: Readonly<Record<number, string>> = { 1: 'created', 2: 'updated', 3: 'deleted' }

const EVENT_FIELDS = {
  itemId: { en: 'Note ID', zh: '笔记 ID' },
  action: { en: 'Change', zh: '变更' },
} as const satisfies Record<string, LocalText>

function toNoteEvent(item: z.infer<typeof EventItem>): AppEvent {
  const action = EVENT_ACTIONS[item.type] ?? 'changed'
  return {
    id: `event/${item.id}`,
    trigger: 'note.changed',
    title: `Note ${action}: ${item.item_id}`,
    subject: item.item_id,
    at: item.created_time,
    data: { itemId: item.item_id, action },
  }
}

const joplinEvents: EventSource = {
  triggers: [
    { id: 'note.changed', title: { en: 'A note is created, updated, or deleted', zh: '笔记被创建、更新或删除' }, fields: EVENT_FIELDS },
  ],
  poll(context, cursor) {
    return runJoplin(context, async (http) => {
      if (cursor === undefined) {
        const page = await http.json(EventsPage, { path: 'events' })
        return { events: [], cursor: page.cursor == null ? '0' : String(page.cursor) }
      }
      const page = await http.json(EventsPage, { path: 'events', query: { cursor } })
      // item_type 1 is Note in Joplin's model types.
      const events = page.items.filter(item => item.item_type === 1).map(toNoteEvent)
      return {
        events,
        cursor: page.cursor == null ? cursor : String(page.cursor),
      }
    })
  },
}

const joplinPresentation: AppPresentation = {
  accent: '#1071d3',
  views: [
    {
      id: 'notes',
      title: { en: 'Notes', zh: '笔记' },
      operation: 'notes.list',
      input: {},
      empty: { en: 'No notes yet', zh: '暂无笔记' },
    },
    {
      id: 'todos',
      title: { en: 'To-dos', zh: '待办' },
      operation: 'notes.search',
      input: { query: 'iscompleted:0' },
      empty: { en: 'No open to-dos', zh: '没有未完成的待办' },
      action: {
        operation: 'notes.update',
        label: { en: 'Complete', zh: '完成' },
        input: { id: '{{id}}', todoCompleted: true },
      },
    },
    {
      id: 'notebooks',
      title: { en: 'Notebooks', zh: '笔记本' },
      operation: 'folders.list',
      input: {},
      empty: { en: 'No notebooks yet', zh: '暂无笔记本' },
    },
  ],
  results: {
    'folders.list': { kind: 'items', title: 'title', at: 'updated' },
    'notes.list': { kind: 'items', title: 'title', at: 'updated' },
    'notes.search': { kind: 'items', title: 'title', at: 'updated' },
    'notes.read': { kind: 'document', title: 'title', text: 'body', format: 'markdown' },
    'tags.list': { kind: 'items', title: 'title', at: 'updated' },
  },
  drafts: {
    'notes.create': { kind: 'entry', place: 'folderId', title: 'title', text: 'body' },
    'folders.create': { kind: 'entry', place: 'parentId', title: 'title' },
  },
  scope: {
    title: { en: 'Notebooks', zh: '笔记本' },
    operation: 'folders.list',
    input: {},
    value: 'id',
    label: 'title',
    parameter: 'folderId',
  },
}

/** The Joplin desktop Data API app. */
export const joplin = defineApp({
  id: 'joplin',
  name: 'Joplin',
  summary: { en: 'Notes, notebooks, and tags in the local Joplin desktop app', zh: '本地 Joplin 桌面应用中的笔记、笔记本与标签' },
  family: 'pages',
  cost: 'free',
  mark: 'joplin',
  server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:41184', defaultUrl: 'http://127.0.0.1:41184' },
  auth: [joplinAuth],
  operations: joplinOperations,
  events: joplinEvents,
  presentation: joplinPresentation,
  examples: [
    { en: 'Find my notes about the Q1 roadmap and pull out open action items', zh: '查找关于一季度路线图的笔记，提取未完成的待办事项' },
    { en: 'Summarize the three newest notes in my Research notebook', zh: '总结「Research」笔记本中最新的三篇笔记' },
    { en: 'Save a clean meeting summary with to-dos into my Work notebook', zh: '将整理好的会议纪要和待办保存到「Work」笔记本' },
  ],
  tested: 'Joplin Data API (documentation of December 2026)',
  check(context) {
    return runJoplin(context, async (http) => {
      const ping = await http.send({ path: 'ping', headers: { accept: 'text/plain' } })
      if (ping.text().trim() !== 'JoplinClipperServer') {
        throw localizedAppError('error.badAnswer', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: ping.status })
      }
      await http.json(z.object({ items: z.array(z.unknown()) }), { path: 'folders', query: { limit: 1 } })
      return { account: 'Joplin' }
    })
  },
})
