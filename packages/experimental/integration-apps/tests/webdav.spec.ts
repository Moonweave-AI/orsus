import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { webdav } from '../src/apps/webdav.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const AUTH_VALUES = { user: 'alice', password: 'app-password' }
const BASIC_HEADER = `Basic ${Buffer.from('alice:app-password').toString('base64')}`

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === BASIC_HEADER
    ? routes(request)
    : { status: 401, body: 'Unauthorized' }
}

function multistatus(entries: readonly string[]): string {
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`
}

function folderEntry(href: string): string {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:getlastmodified>Thu, 24 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

function fileEntry(href: string, size: number, type = 'text/markdown'): string {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength><d:getcontenttype>${type}</d:getcontenttype><d:getlastmodified>Thu, 24 Dec 2026 11:00:00 GMT</d:getlastmodified><d:getetag>"e-${size}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

describe('WebDAV', () => {
  it('exposes valid JSON schemas for every operation', () => {
    for (const op of webdav.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks sign-in with PROPFIND Depth 0 and refuses invalid credentials with 401', async () => {
    const server = await appServer(product(({ method, path, headers }) => (
      method === 'PROPFIND' && path === '/' && headers['depth'] === '0'
        ? { status: 207, headers: { server: 'Dufs/0.43', 'content-type': 'application/xml' }, body: multistatus([folderEntry('/')]) }
        : undefined
    )))
    await expect(webdav.check(appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({ account: 'Dufs/0.43' })
    await expect(webdav.check(appContext(webdav, { baseUrl: server.url, values: { user: 'alice', password: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('lists folder entries, trims to maxItems with more, and inspects and reads files', async () => {
    const server = await appServer(product(({ method, path, headers }) => {
      if (method === 'PROPFIND' && path === '/team' && headers['depth'] === '1') {
        return {
          status: 207,
          body: multistatus([
            folderEntry('/team/'),
            folderEntry('/team/sub/'),
            fileEntry('/team/a.md', 10),
            fileEntry('/team/b.md', 20),
          ]),
        }
      }
      if (method === 'PROPFIND' && path === '/team/a.md' && headers['depth'] === '0') {
        return { status: 207, body: multistatus([fileEntry('/team/a.md', 10)]) }
      }
      if (method === 'GET' && path === '/team/a.md') {
        return {
          status: 200,
          headers: { 'content-type': 'text/markdown', 'last-modified': 'Thu, 24 Dec 2026 11:00:00 GMT', etag: '"e-10"' },
          body: '# Notes\nHi',
        }
      }
      return undefined
    }))
    const context = appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 2 })
    const listed = await run(webdav, 'files.list', { path: 'team' }, context)
    expect(listed.more).toBe(true)
    expect(listed.data).toEqual([
      { path: 'team/sub', name: 'sub', kind: 'folder', modified: '2026-12-24T10:00:00.000Z' },
      { path: 'team/a.md', name: 'a.md', kind: 'file', size: 10, contentType: 'text/markdown', modified: '2026-12-24T11:00:00.000Z', etag: '"e-10"' },
    ])
    await expect(run(webdav, 'files.info', { path: 'team/a.md' }, context)).resolves.toMatchObject({
      data: { path: 'team/a.md', name: 'a.md', kind: 'file', size: 10 },
    })
    await expect(run(webdav, 'files.read', { path: 'team/a.md' }, context)).resolves.toMatchObject({
      data: { path: 'team/a.md', size: 10, contentType: 'text/markdown', text: '# Notes\nHi' },
    })
    await expect(run(webdav, 'files.read', { path: 'team/missing.md' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('writes files, creates folders, moves, and deletes with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'PUT' && path === '/notes/day.md') return { status: 201, headers: { etag: '"w-1"' } }
      if (method === 'MKCOL' && path === '/archive') return { status: 201 }
      if (method === 'MOVE' && path === '/notes/day.md') return { status: 201 }
      if (method === 'DELETE' && path === '/archive/day.md') return { status: 204 }
      return undefined
    }))
    const context = appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES })

    const written = await run(webdav, 'files.write', { path: 'notes/day.md', content: 'Hello DAV', contentType: 'text/markdown' }, context)
    expect(written.preview).toBe('Write file notes/day.md (text/markdown)\n\nHello DAV')
    expect(written.data).toEqual({ path: 'notes/day.md', size: 9, etag: '"w-1"' })

    const created = await run(webdav, 'folders.create', { path: 'archive' }, context)
    expect(created.preview).toBe('Create folder archive')

    const moved = await run(webdav, 'files.move', { from: 'notes/day.md', to: 'archive/day.md', overwrite: true }, context)
    expect(moved.preview).toBe('Move notes/day.md to archive/day.md (overwrite existing)')

    const deleted = await run(webdav, 'files.delete', { path: 'archive/day.md' }, context)
    expect(deleted.preview).toBe('Delete archive/day.md')

    expect(server.received.map(req => [req.method, req.path, req.headers['destination'] ?? null, req.headers['overwrite'] ?? null, req.body.toString()])).toEqual([
      ['PUT', '/notes/day.md', null, null, 'Hello DAV'],
      ['MKCOL', '/archive', null, null, ''],
      ['MOVE', '/notes/day.md', `${server.url}/archive/day.md`, 'T', ''],
      ['DELETE', '/archive/day.md', null, null, ''],
    ])
  })

  it('rejects non-multistatus answers with INTEGRATION_BAD_ANSWER and blocks path traversal', async () => {
    const server = await appServer(product(() => ({ status: 200, body: '<html>Not WebDAV</html>' })))
    const context = appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(webdav, 'files.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(webdav, 'files.read', { path: '../etc/passwd' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })

  it('matches presentation views, result fields, drafts, and folder scope against WebDAV answers', async () => {
    const server = await appServer(product(({ method, path, headers }) => {
      if (method === 'PROPFIND' && path === '/' && headers['depth'] === '1') {
        return {
          status: 207,
          body: multistatus([
            folderEntry('/'),
            fileEntry('/readme.md', 14),
            folderEntry('/team/'),
          ]),
        }
      }
      if (method === 'PROPFIND' && path === '/team/a.md' && headers['depth'] === '0') {
        return { status: 207, body: multistatus([fileEntry('/team/a.md', 10)]) }
      }
      if (method === 'GET' && path === '/team/a.md') {
        return {
          status: 200,
          headers: { 'content-type': 'text/markdown', 'last-modified': 'Thu, 24 Dec 2026 11:00:00 GMT' },
          body: '# Scoped note',
        }
      }
      return undefined
    }))
    const context = appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES })
    const presentation = webdav.presentation
    expect(presentation?.accent).toBe('#005a9c')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(webdav, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const fieldsOf = (view: ResultView): readonly string[] => {
      if (view.kind === 'files') {
        return [
          view.name,
          ...(view.folder === undefined ? [] : [view.folder]),
          ...(view.size === undefined ? [] : [view.size]),
          ...(view.at === undefined ? [] : [view.at]),
        ]
      }
      if (view.kind === 'table') return (view.columns ?? []).map(col => col.field)
      if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
      return []
    }
    const sampleInputs: Readonly<Record<string, unknown>> = {
      'folders.list': {},
      'files.list': {},
      'files.info': { folder: 'team', path: 'a.md' },
      'files.read': { folder: 'team', path: 'a.md' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(webdav, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of fieldsOf(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    const draftOf = (draft: DraftView): readonly string[] => (
      draft.kind === 'entry'
        ? [draft.title, draft.place, draft.text, ...(draft.details ?? [])].filter(field => field !== undefined)
        : []
    )
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['files.write', 'folders.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = webdav.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftOf(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'folders.list', value: 'path', label: 'name', parameter: 'folder' })
    if (presentation.scope !== undefined) {
      const choices = await run(webdav, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ path: 'team', name: 'team', kind: 'folder' }])
    }
  })
})

describe('WebDAV limited to chosen folders', () => {
  const serve = () => appServer(product(({ method, path }) => {
    if (method === 'PROPFIND') {
      return { status: 207, body: multistatus([folderEntry('/Projects/'), folderEntry('/Projects/sub/'), fileEntry('/Projects/a.txt', 3)]) }
    }
    return method === 'GET' && path.startsWith('/Projects/') ? { body: 'abc' } : undefined
  }))
  const limited = async () => {
    const server = await serve()
    const context = appContext(webdav, { baseUrl: server.url, values: AUTH_VALUES })
    return { server, call: (id: string, input: object) => runLimited(webdav, id, input, context, ['Projects']) }
  }

  it('answers with what lies inside a named chosen folder', async () => {
    const { call } = await limited()
    await expect(call('files.list', { folder: 'Projects' })).resolves.toMatchObject({ data: [{ path: 'Projects/sub' }, { path: 'Projects/a.txt' }] })
    await expect(call('files.read', { folder: 'Projects', path: 'a.txt' })).resolves.toMatchObject({ data: { path: 'Projects/a.txt', text: 'abc' } })
    await expect(call('files.read', { folder: 'Projects', path: 'sub/b.txt' })).resolves.toMatchObject({ data: { path: 'Projects/sub/b.txt' } })
  })

  it('refuses every way of naming something else, without asking the server', async () => {
    const { server, call } = await limited()
    for (const folder of ['Projects/../Secret', 'Projects/', 'projects', 'Projects/sub', 'Secret']) {
      await expect(call('files.list', { folder })).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    }
    await expect(call('files.read', { folder: 'Projects', path: '../Secret/x' })).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(server.received).toEqual([])
    // Naming no folder, the answer's path is not a chosen part.
    await expect(call('files.read', { path: 'Projects/a.txt' })).rejects.toThrow('cannot be limited')
    // A path is always joined below the named folder.
    await expect(call('files.read', { folder: 'Projects', path: '/Secret/x' })).resolves.toMatchObject({ data: { path: 'Projects/Secret/x' } })
  })
})
