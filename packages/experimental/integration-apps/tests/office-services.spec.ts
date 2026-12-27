/** Office requests through the connection HTTP implementation, with local provider fixtures. */
import { describe, expect, it } from 'vitest'
import { officeApps } from '../src/apps/office-services.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const fileId = 'project_12'
const mail = { to: 'me@example.org', subject: 'Meeting', text: 'Hello' }
const fixtures: Record<string, { get: string; result: object; action: string; input: object; path: string }> = {
  gmail: { get: '/gmail/v1/users/me/messages', result: { messages: [{ id: 'm1' }] }, action: 'messages.send', input: mail, path: '/gmail/v1/users/me/messages/send' },
  'google-calendar': { get: '/calendar/v3/calendars/primary/events', result: { items: [{ id: 'e', start: { date: '2026-12-01' } }] },
    action: 'events.create', input: { title: 'Plan', start: '2026-12-01T10:00:00Z', end: '2026-12-01T11:00:00Z' }, path: '/calendar/v3/calendars/primary/events' },
  'google-docs': { get: '/v1/documents/project_12', result: { title: 'Draft', body: { content: [{ paragraph: { elements: [{ textRun: { content: 'A' } }] } }] } },
    action: 'documents.append', input: { text: 'Hello' }, path: '/v1/documents/project_12:batchUpdate' },
  'google-sheets': { get: '/v4/spreadsheets/project_12/values/A1:Z50', result: { values: [['test', 1]] },
    action: 'values.update', input: { range: 'B1', values: [['=1+2']] }, path: '/v4/spreadsheets/project_12/values/B1' },
  'google-slides': { get: '/v1/presentations/project_12', result: { slides: [{ objectId: 'p1' }] },
    action: 'slides.replace', input: { find: 'A', replacement: 'B' }, path: '/v1/presentations/project_12:batchUpdate' },
  'google-tasks': { get: '/tasks/v1/users/@me/lists', result: { items: [{ id: 'l', title: 'Work' }] },
    action: 'tasks.create', input: { list: 'l', title: 'Read' }, path: '/tasks/v1/lists/l/tasks' },
  outlook: { get: '/me/mailFolders/inbox/messages', result: { value: [{ id: 'm' }] }, action: 'messages.send', input: mail, path: '/me/sendMail' },
  onedrive: { get: '/me/drive/root/children', result: { value: [{ id: 'folder' }] }, action: 'folders.create', input: { name: 'Work' }, path: '/me/drive/root/children' },
  onenote: { get: '/me/onenote/pages', result: { value: [{ id: 'page' }] }, action: 'pages.create', input: { title: 'Plan', text: '<note>' }, path: '/me/onenote/pages' },
  'microsoft-todo': { get: '/me/todo/lists', result: { value: [{ id: 'l' }] }, action: 'tasks.create', input: { list: 'l', title: 'Task' }, path: '/me/todo/lists/l/tasks' },
  sharepoint: { get: '/sites', result: { value: [{ id: 'project' }] }, action: 'lists.list', input: { site: 'project' }, path: '/sites/project/lists' },
}

describe.each(officeApps)('$name', (app) => {
  it('checks a connection, renders its home view and submits only the previewed operation', async () => {
    const fixture = fixtures[app.id]!
    const server = await appServer((request) => {
      if (request.headers['authorization'] !== 'Bearer fixture') return { status: 401 }
      if (request.path.endsWith('/profile')) return { json: { emailAddress: 'sender@example.org' } }
      if (request.method === 'GET' && request.path === fixture.get) return { json: fixture.result }
      if (request.path === '/me/sendMail') return { status: 202 }
      return { json: { id: 'ok', value: [] } }
    })
    const ctx = appContext(app, { baseUrl: server.url, values: { accessToken: 'fixture', fileId } })
    const { account } = await app.check(ctx)
    expect(server.received.every(request => request.method === 'GET')).toBe(true)
    const view = app.presentation!.views[0]!
    expect((await run(app, view.operation, view.input, ctx)).data).toHaveLength(1)
    expect(server.received.at(-1)?.path).toBe(fixture.get)
    const result = await run(app, fixture.action, fixture.input, { ...ctx, connection: { ...ctx.connection, account } })
    const sent = server.received.at(-1)!
    expect(sent.path).toBe(fixture.path)
    expect(sent.method).toBe(app.id === 'google-sheets' ? 'PUT' : app.id === 'sharepoint' ? 'GET' : 'POST')
    if (app.id !== 'sharepoint') expect(result.preview).toBeTruthy()
    if (app.id === 'google-sheets') expect(sent.query.get('valueInputOption')).toBe('RAW')
    if (app.id === 'onenote') expect(sent.body.toString()).toContain('&lt;note&gt;')
    if (app.id === 'gmail') {
      const message = Buffer.from((JSON.parse(sent.body.toString()) as { raw: string }).raw, 'base64url').toString()
      expect(message).toContain('From: sender@example.org')
      expect(message).toContain('To: me@example.org')
    }
    if (fixture.action === 'messages.send') await expect(run(app, fixture.action, { ...mail, subject: 'hello\r\nBcc: other' }, ctx)).rejects.toThrow()
    expect(server.received).toHaveLength(3)
  })
})
