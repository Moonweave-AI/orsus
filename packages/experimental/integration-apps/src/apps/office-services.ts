/** Delegated Google Workspace and Microsoft Graph operations on fixed service origins. */
import { defineApp, oauth2, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppDefinition, AppRequest, LocalText, OperationDefinition, OperationResult } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const text = (en: string, zh: string): LocalText => ({ en, zh })
const id = z.string().min(1).max(512).regex(/^[^/?#\\]+$/u)
const title = z.string().trim().min(1).max(255)
const body = z.string().min(1).max(32000)
const empty = z.strictObject({})
const graph = 'https://graph.microsoft.com/v1.0'
const login = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const address = z.strictObject({ to: z.email(), subject: title.regex(/^[^\r\n]+$/u), text: body })

function office(
  key: string, name: string, accent: string, url: string, scopes: string[], summary: LocalText,
  first: OperationDefinition, others: OperationDefinition[], file = false,
): AppDefinition {
  const google = url !== graph
  const auth = oauth2(google ? {
    clientSecret: true,
    help: text('Use your Google OAuth client and register the Orsus redirect URL.', '使用 Google OAuth 客户端，并登记 Orsus 回调网址。'),
    scopes: scopes.map(scope => 'https://www.googleapis.com/auth/' + scope),
    endpoints: {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent',
      token: 'https://oauth2.googleapis.com/token',
    },
  } : {
    help: text('Use a Microsoft public client registered for the Orsus redirect URL.', '使用已登记 Orsus 回调网址的 Microsoft 公共客户端。'),
    scopes: ['offline_access', ...scopes],
    endpoints: { authorize: login + '/authorize', token: login + '/token' },
  })
  const operations = [first, ...others]
  return defineApp({
    id: key, name, family: 'office', cost: 'own-account', summary,
    server: { kind: 'fixed', url },
    auth: [file ? { ...auth, fields: [...auth.fields, {
      key: 'fileId', kind: 'text', label: text('File ID from the Google file URL', 'Google 文件网址中的文件 ID'),
    }] } : auth],
    operations,
    presentation: {
      accent,
      views: [{ id: 'overview', title: first.title, operation: first.id, input: {}, empty: text('No items', '暂无内容') }],
      results: Object.fromEntries(operations.filter(op => op.effect === 'read').map(op => [op.id, { kind: 'table' as const }])),
      drafts: operations.some(op => op.effect === 'send') ? { 'messages.send': { kind: 'mail', to: 'to', subject: 'subject', text: 'text' } } : {},
    },
    examples: operations.slice(0, 2).map(op => text(name + ' · ' + op.title.en, name + ' · ' + op.title.zh)),
    tested: google ? 'Google Workspace REST (HTTP fixtures)' : 'Microsoft Graph v1.0 (HTTP fixtures)',
    async check(ctx) {
      if (key === 'gmail') {
        const profile = await ctx.http.json(z.object({ emailAddress: z.email() }), { path: 'gmail/v1/users/me/profile' })
        return { account: profile.emailAddress }
      }
      await first.run({ ...ctx, maxItems: 1 }, first.input.parse({}))
      return { renewal: 'separate', account: file ? name + ' · ' + fileId(ctx) : name }
    },
  })
}

function fileId(ctx: AppContext): string {
  return z.string().regex(/^[\w-]+$/u).parse(ctx.secret('fileId'))
}

function read(key: string, label: LocalText, description: string, run: (ctx: AppContext) => Promise<OperationResult>) {
  return operation({ id: key, title: label, description, effect: 'read', input: empty, run })
}

function change<I>(
  key: string, label: LocalText, description: string, schema: z.ZodType<I>,
  request: (ctx: AppContext, input: I) => AppRequest,
) {
  return operation({
    id: key, title: label, description, effect: 'write', input: schema,
    preview: input => label.en + '\n' + JSON.stringify(input, null, 2),
    async run(ctx, input) {
      const result = await ctx.http.json(z.object({
        id: z.string().optional(), webUrl: z.string().optional(), updatedCells: z.number().optional(),
        documentId: z.string().optional(), presentationId: z.string().optional(),
      }), request(ctx, input))
      const fields = Object.entries(result).filter((entry): entry is [string, string | number] => entry[1] !== undefined)
      return { data: Object.fromEntries(fields) }
    },
  })
}

const mailbox = 'gmail/v1/users/me/'
function send(google: boolean) {
  return operation({
    id: 'messages.send', title: text('Send email', '发送邮件'), description: 'Send a plain-text email to one address.',
    effect: 'send', input: address,
    preview: input => [input.to, input.subject, '', input.text].join('\n'),
    async run(ctx, input) {
      if (google) {
        const { createTransport } = await import('nodemailer')
        const mime = await createTransport({ streamTransport: true, buffer: true, newline: 'windows' })
          .sendMail({ from: ctx.connection.account, ...input })
        if (!Buffer.isBuffer(mime.message)) throw new TypeError('Expected a buffered MIME message')
        const sent = await ctx.http.json(z.object({ id: z.string() }), {
          method: 'POST', path: mailbox + 'messages/send', json: { raw: mime.message.toString('base64url') },
        })
        return { data: sent }
      }
      await ctx.http.send({ method: 'POST', path: 'me/sendMail', json: { message: {
        subject: input.subject, body: { contentType: 'Text', content: input.text },
        toRecipients: [{ emailAddress: { address: input.to } }],
      } } })
      return { data: { accepted: true } }
    },
  })
}

const gmail = office('gmail', 'Gmail', '#ea4335', 'https://gmail.googleapis.com', ['gmail.readonly', 'gmail.send'],
  text('Find, preview and send mail', '查找、预览和发送邮件'),
  read('messages.list', text('List inbox messages', '列出收件箱邮件'), 'List inbox message IDs for messages.read.', async (ctx) => {
    const messages = z.array(z.object({ id: z.string() })).default([])
    const list = await ctx.http.json(z.object({ messages, nextPageToken: z.string().optional() }),
      { path: mailbox + 'messages', query: { labelIds: 'INBOX', maxResults: Math.min(ctx.maxItems, 500) } })
    return { data: list.messages.slice(0, ctx.maxItems), more: Boolean(list.nextPageToken) }
  }), [operation({
    id: 'messages.read', title: text('Preview a message', '预览邮件'), description: 'Get the sender, subject, date and snippet of a Gmail message.',
    input: z.strictObject({ id }), effect: 'read',
    async run(ctx, input) {
      const result = await ctx.http.json(z.object({ snippet: z.string().default(''), payload: z.object({
        headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
      }) }), { path: mailbox + 'messages/{id}', params: input, query: { format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] } })
      return { data: { snippet: result.snippet, headers: result.payload.headers } }
    },
  }), send(true)])

const events = 'calendar/v3/calendars/primary/events'
const instant = z.iso.datetime({ offset: true })
const calendar = office('google-calendar', 'Google Calendar', '#4285f4', 'https://www.googleapis.com', ['calendar.events'],
  text('See your schedule and add events', '查看日程和添加活动'),
  read('events.list', text('Show upcoming events', '查看即将开始的活动'), 'List upcoming events on the primary calendar.', async (ctx) => {
    const row = z.object({ id: z.string(), summary: z.string().default(''), start: z.object({ date: z.string().optional(), dateTime: z.string().optional() }) })
    const list = await ctx.http.json(z.object({ items: z.array(row).default([]), nextPageToken: z.string().optional() }),
      { path: events, query: { singleEvents: true, orderBy: 'startTime', timeMin: new Date().toISOString(), maxResults: Math.min(2500, ctx.maxItems) } })
    return { data: list.items.slice(0, ctx.maxItems).map(item => ({ id: item.id, title: item.summary, start: item.start.dateTime ?? item.start.date ?? '' })), more: Boolean(list.nextPageToken) }
  }), [change('events.create', text('Add an event', '添加活动'), 'Create an event without inviting attendees on the primary calendar.',
    z.strictObject({ title, start: instant, end: instant }).refine(input => Date.parse(input.end) > Date.parse(input.start)),
    (_, input) => ({ path: events, method: 'POST', json: { summary: input.title, start: { dateTime: input.start }, end: { dateTime: input.end } } }))])

const tasks = office('google-tasks', 'Google Tasks', '#4285f4', 'https://tasks.googleapis.com', ['tasks'],
  text('Find lists and add tasks', '查找清单和添加任务'),
  read('lists.list', text('Show task lists', '查看任务清单'), 'List task lists with their identifiers and titles.', async (ctx) => {
    const items = z.array(z.object({ id: z.string(), title: z.string() })).default([])
    const list = await ctx.http.json(z.object({ items, nextPageToken: z.string().optional() }),
      { path: 'tasks/v1/users/@me/lists', query: { maxResults: Math.min(100, ctx.maxItems) } })
    return { data: list.items.slice(0, ctx.maxItems), more: Boolean(list.nextPageToken) }
  }), [change('tasks.create', text('Create a task', '创建任务'), 'Create a task in a named Google Tasks list.', z.strictObject({ list: id, title }),
    (_, input) => ({ path: 'tasks/v1/lists/{list}/tasks', params: { list: input.list }, method: 'POST', json: { title: input.title } }))])

const docs = office('google-docs', 'Google Docs', '#4285f4', 'https://docs.googleapis.com', ['documents'],
  text('Read and append text to a document', '查看文档和追加正文'),
  read('documents.read', text('Read document paragraphs', '读取文档段落'), 'Read paragraphs from the linked document’s first tab.', async (ctx) => {
    const paragraph = z.object({ elements: z.array(z.object({ textRun: z.object({ content: z.string() }).optional() })) })
    const content = z.array(z.object({ paragraph: paragraph.optional() }))
    const doc = await ctx.http.json(z.object({ title: z.string(), body: z.object({ content }) }),
      { path: 'v1/documents/{id}', params: { id: fileId(ctx) } })
    const rows = doc.body.content.flatMap(item => item.paragraph === undefined ? [] : [{ title: doc.title, text: item.paragraph.elements.map(e => e.textRun?.content ?? '').join('') }])
    return { data: rows.slice(0, ctx.maxItems), more: rows.length > ctx.maxItems }
  }), [change('documents.append', text('Append text', '追加正文'), 'Append text to the linked document’s first tab.', z.strictObject({ text: body }),
    (ctx, input) => ({ path: 'v1/documents/{id}:batchUpdate', params: { id: fileId(ctx) }, method: 'POST',
      json: { requests: [{ insertText: { endOfSegmentLocation: {}, text: input.text } }] } }))], true)

const range = z.string().trim().min(1).max(255)
const values = z.array(z.array(z.union([z.string(), z.boolean(), z.number()])).min(1).max(100)).min(1).max(100)
const sheets = office('google-sheets', 'Google Sheets', '#0f9d58', 'https://sheets.googleapis.com', ['spreadsheets'],
  text('Read cells and write literal values', '读取单元格并写入原始值'),
  operation({
    id: 'values.read', title: text('Read cells', '读取单元格'), description: 'Read cells from the connected spreadsheet in A1 notation.',
    input: z.strictObject({ range: range.default('A1:Z50') }), effect: 'read',
    async run(ctx, input) {
      const result = await ctx.http.json(z.object({ values: z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))).default([]) }),
        { path: 'v4/spreadsheets/{id}/values/{range}', params: { id: fileId(ctx), range: input.range } })
      const rows = result.values.slice(0, ctx.maxItems)
      const data = rows.map(row => Object.fromEntries(row.map((value, index) => [String(index + 1), value])))
      return { data, more: result.values.length > ctx.maxItems }
    },
  }), [change('values.update', text('Update cells', '更新单元格'), 'Write rows to an A1 range as literal values. Formula evaluation is disabled.',
    z.strictObject({ range, values }), (ctx, input) => ({ path: 'v4/spreadsheets/{id}/values/{range}', params: { id: fileId(ctx), range: input.range },
      method: 'PUT', query: { valueInputOption: 'RAW' }, json: { values: input.values } }))], true)

const slides = office('google-slides', 'Google Slides', '#fbbc04', 'https://slides.googleapis.com', ['presentations'],
  text('Read slides and replace text', '阅读幻灯片和替换文字'),
  read('slides.list', text('Show slide text', '查看幻灯片文字'), 'List slide identifiers and the contents of text shapes.', async (ctx) => {
    const element = z.object({ textRun: z.object({ content: z.string() }).optional() })
    const shape = z.object({ text: z.object({ textElements: z.array(element) }).optional() })
    const slide = z.object({ objectId: z.string(), pageElements: z.array(z.object({ shape: shape.optional() })).default([]) })
    const result = await ctx.http.json(z.object({ slides: z.array(slide).default([]) }), { path: 'v1/presentations/{id}', params: { id: fileId(ctx) } })
    return { data: result.slides.slice(0, ctx.maxItems).map(page => ({
      id: page.objectId, text: page.pageElements.flatMap(e => e.shape?.text?.textElements.map(t => t.textRun?.content ?? '') ?? []).join(''),
    })), more: result.slides.length > ctx.maxItems }
  }), [change('slides.replace', text('Replace all matching text', '替换所有匹配文字'), 'Replace every case-sensitive text match throughout the linked deck.',
    z.strictObject({ find: body, replacement: z.string().max(32000) }), (ctx, input) => ({
      path: 'v1/presentations/{id}:batchUpdate', params: { id: fileId(ctx) }, method: 'POST',
      json: { requests: [{ replaceAllText: { containsText: { text: input.find, matchCase: true }, replaceText: input.replacement } }] },
    }))], true)

function graphRows(ctx: AppContext, path: string, columns: string[], params: Record<string, string> = {}, search?: string) {
  const entries = columns.map(column => [column, z.string().nullish()] as const)
  const fields: Record<string, z.ZodType<string | null | undefined>> = Object.fromEntries(entries)
  fields['id'] = z.string()
  const row = z.object(fields)
  return ctx.http.json(z.object({ value: z.array(row), '@odata.nextLink': z.string().optional() }), {
    path, params, query: { $select: columns.join(','), $top: Math.min(ctx.maxItems, 100), search },
  }).then(result => ({
    data: result.value.slice(0, ctx.maxItems).map(item => Object.fromEntries(columns.map(column => [column, item[column] ?? '']))),
    more: Boolean(result['@odata.nextLink']) || result.value.length > ctx.maxItems,
  }))
}

const outlook = office('outlook', 'Outlook', '#0078d4', graph, ['Mail.Read', 'Mail.Send'],
  text('Preview your inbox and send email', '预览收件箱和发送邮件'),
  read('messages.list', text('Preview inbox messages', '预览收件箱邮件'), 'List Outlook inbox messages with a body preview.',
    ctx => graphRows(ctx, 'me/mailFolders/inbox/messages', ['id', 'subject', 'bodyPreview', 'receivedDateTime'])), [send(false)])

const drive = office('onedrive', 'OneDrive', '#0078d4', graph, ['Files.ReadWrite'],
  text('Browse files and create folders', '浏览文件和创建文件夹'),
  operation({
    id: 'files.list', title: text('Browse files', '浏览文件'), description: 'List the root of OneDrive or the contents of a folder by ID.',
    effect: 'read', input: z.strictObject({ folder: id.optional() }),
    run: (ctx, input) => graphRows(ctx, input.folder === undefined ? 'me/drive/root/children' : 'me/drive/items/{folder}/children', ['id', 'name', 'webUrl'], input.folder === undefined ? {} : { folder: input.folder }),
  }), [change('folders.create', text('Create a root folder', '在根目录创建文件夹'), 'Create a new OneDrive folder at the root without replacing existing files.',
    z.strictObject({ name: title }), (_, input) => ({ method: 'POST', path: 'me/drive/root/children', json: { name: input.name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }))])

function html(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const notes = office('onenote', 'OneNote', '#7719aa', graph, ['Notes.ReadWrite'],
  text('Find notes and create pages', '查找笔记和创建页面'),
  read('pages.list', text('List pages', '列出页面'), 'Read OneNote page titles and modification dates.',
    ctx => graphRows(ctx, 'me/onenote/pages', ['id', 'title', 'lastModifiedDateTime'])),
  [change('pages.create', text('Create a note', '创建笔记'), 'Create a text page in the default OneNote section.', z.strictObject({ title, text: body }),
    (_, input) => ({ method: 'POST', path: 'me/onenote/pages', body: { type: 'text/html; charset=utf-8',
      data: '<html><head><title>' + html(input.title) + '</title></head><body><p>' + html(input.text).replaceAll('\n', '<br/>') + '</p></body></html>' } }))])

const todo = office('microsoft-todo', 'Microsoft To Do', '#2564cf', graph, ['Tasks.ReadWrite'],
  text('Find task lists and add tasks', '查看清单和添加待办事项'),
  read('lists.list', text('Show task lists', '查看任务清单'), 'List Microsoft To Do lists and identifiers.',
    ctx => graphRows(ctx, 'me/todo/lists', ['id', 'displayName'])),
  [change('tasks.create', text('Create a task', '创建待办事项'), 'Create a new Microsoft To Do task in a selected list.',
    z.strictObject({ list: id, title }), (_, input) => ({ method: 'POST', path: 'me/todo/lists/{list}/tasks', params: { list: input.list }, json: { title: input.title } }))])

const sharepoint = office('sharepoint', 'SharePoint', '#007c83', graph, ['Sites.Read.All'],
  text('Find sites and browse lists', '查找站点和浏览列表'),
  operation({
    id: 'sites.search', title: text('Search sites', '搜索站点'), description: 'Find accessible SharePoint sites by keyword.',
    effect: 'read', input: z.strictObject({ search: title.default('*') }),
    run: (ctx, input) => graphRows(ctx, 'sites', ['id', 'displayName', 'webUrl'], {}, input.search),
  }), [operation({
    id: 'lists.list', title: text('Show site lists', '查看站点列表'), description: 'List SharePoint lists belonging to one site.',
    effect: 'read', input: z.strictObject({ site: id }),
    run: (ctx, input) => graphRows(ctx, 'sites/{site}/lists', ['id', 'displayName', 'webUrl'], input),
  })])

/** Separate connections keep office consent, access rules and approval previews app-specific. */
export const officeApps: readonly AppDefinition[] = [gmail, calendar, docs, sheets, slides, tasks, outlook, drive, notes, todo, sharepoint]
