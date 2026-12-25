import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { penpot } from '../src/apps/penpot.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'penpot-test-token'
const TEAM_ID = '11111111-1111-4111-8111-111111111111'
const PROJECT_ID = '22222222-2222-4222-8222-222222222222'
const FILE_ID = '33333333-3333-4333-8333-333333333333'
const PAGE_ID = '44444444-4444-4444-8444-444444444444'
const THREAD_ID = '55555555-5555-4555-8555-555555555555'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Token ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { type: 'authentication', code: 'unauthorized' } }
}

describe('Penpot', () => {
  it('passes definition metadata and JSON Schema checks', () => {
    expect(penpot.id).toBe('penpot')
    expect(penpot.examples.length).toBeGreaterThanOrEqual(2)
    for (const op of penpot.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks Token sign-in via get-profile and rejects 401', async () => {
    const server = await appServer(product(({ method, path }) => method === 'POST' && path === '/api/rpc/command/get-profile'
      ? { json: { id: 'user-1', fullname: 'Maya Lin', email: 'maya@example.com' } }
      : undefined))
    await expect(penpot.check(appContext(penpot, { baseUrl: server.url, values: { token: TOKEN } })))
      .resolves.toEqual({ account: 'Maya Lin' })
    await expect(penpot.check(appContext(penpot, { baseUrl: server.url, values: { token: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('runs every read operation, clips lists with more, and reports 404', async () => {
    const server = await appServer(product(({ method, path, body }) => {
      if (method !== 'POST') return undefined
      const payload = JSON.parse(body.toString() || '{}') as Record<string, unknown>
      if (path === '/api/rpc/command/get-teams') {
        return {
          json: [
            { id: TEAM_ID, name: 'Product Design', isDefault: true, modifiedAt: '2026-12-24T09:00:00Z' },
            { id: '66666666-6666-4666-8666-666666666666', name: 'Brand', isDefault: false },
            { id: '77777777-7777-4777-8777-777777777777', name: 'Research', isDefault: false },
          ],
        }
      }
      if (path === '/api/rpc/command/get-projects' && payload['teamId'] === TEAM_ID) {
        return { json: [{ id: PROJECT_ID, teamId: TEAM_ID, name: 'Web App', count: 4 }] }
      }
      if (path === '/api/rpc/command/get-project-files' && payload['projectId'] === PROJECT_ID) {
        return { json: [{ id: FILE_ID, projectId: PROJECT_ID, name: 'Checkout', revn: 12, isShared: true }] }
      }
      if (path === '/api/rpc/command/search-files' && payload['teamId'] === TEAM_ID) {
        return { json: [{ id: FILE_ID, projectId: PROJECT_ID, projectName: 'Web App', name: 'Checkout' }] }
      }
      if (path === '/api/rpc/command/get-file' && payload['id'] === FILE_ID) {
        return {
          json: {
            id: FILE_ID,
            projectId: PROJECT_ID,
            name: 'Checkout',
            revn: 12,
            data: {
              pages: [PAGE_ID],
              pagesIndex: {
                [PAGE_ID]: { id: PAGE_ID, name: 'Desktop', objects: { a: {}, b: {} } },
              },
            },
          },
        }
      }
      if (path === '/api/rpc/command/get-comment-threads' && payload['fileId'] === FILE_ID) {
        return {
          json: [{
            id: THREAD_ID,
            fileId: FILE_ID,
            pageId: PAGE_ID,
            pageName: 'Desktop',
            seqn: 3,
            content: 'Tighten spacing here',
            isResolved: false,
            countComments: 2,
          }],
        }
      }
      return undefined
    }))
    const context = appContext(penpot, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 2 })

    await expect(run(penpot, 'teams.list', {}, context)).resolves.toMatchObject({
      more: true,
      data: [{ id: TEAM_ID, name: 'Product Design', isDefault: true }, { name: 'Brand' }],
    })
    await expect(run(penpot, 'projects.list', { teamId: TEAM_ID }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: PROJECT_ID, name: 'Web App', files: 4 }],
    })
    await expect(run(penpot, 'files.list', { projectId: PROJECT_ID }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: FILE_ID, name: 'Checkout', revision: 12, shared: true }],
    })
    await expect(run(penpot, 'files.search', { teamId: TEAM_ID, searchTerm: 'Check' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: FILE_ID, name: 'Checkout', projectName: 'Web App' }],
    })
    await expect(run(penpot, 'files.read', { fileId: FILE_ID }, context)).resolves.toMatchObject({
      data: { id: FILE_ID, name: 'Checkout', pages: [{ id: PAGE_ID, name: 'Desktop', objects: 2 }] },
    })
    await expect(run(penpot, 'comments.list', { fileId: FILE_ID }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: THREAD_ID, number: 3, content: 'Tighten spacing here', resolved: false, replies: 2 }],
    })
    await expect(run(penpot, 'files.read', { fileId: '99999999-9999-4999-8999-999999999999' }, context))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('runs every write and send operation with exact preview and exact server request', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method !== 'POST') return undefined
      if (path === '/api/rpc/command/create-file') {
        return { json: { id: FILE_ID, projectId: PROJECT_ID, name: 'Onboarding', revn: 0 } }
      }
      if (path === '/api/rpc/command/rename-file') return { status: 204 }
      if (path === '/api/rpc/command/delete-file') return { status: 204 }
      if (path === '/api/rpc/command/create-comment') {
        return { json: { id: 'comment-9', threadId: THREAD_ID, content: 'Updated spacing', createdAt: '2026-12-24T12:00:00Z' } }
      }
      return undefined
    }))
    const context = appContext(penpot, { baseUrl: server.url, values: { token: TOKEN } })

    const created = await run(penpot, 'files.create', { projectId: PROJECT_ID, name: 'Onboarding' }, context)
    expect(created.preview).toBe(`Create Penpot file "Onboarding" in project ${PROJECT_ID}`)

    const renamed = await run(penpot, 'files.rename', { fileId: FILE_ID, name: 'Onboarding v2' }, context)
    expect(renamed.preview).toBe(`Rename Penpot file ${FILE_ID} to "Onboarding v2"`)

    const deleted = await run(penpot, 'files.delete', { fileId: FILE_ID }, context)
    expect(deleted.preview).toBe(`Delete Penpot file ${FILE_ID}`)

    const replied = await run(penpot, 'comments.reply', { threadId: THREAD_ID, content: 'Updated spacing' }, context)
    expect(replied.preview).toBe(`Reply to Penpot comment thread ${THREAD_ID}\n\nUpdated spacing`)
    expect(replied.data).toMatchObject({ id: 'comment-9', threadId: THREAD_ID, content: 'Updated spacing' })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['POST', '/api/rpc/command/create-file', JSON.stringify({ projectId: PROJECT_ID, name: 'Onboarding' })],
      ['POST', '/api/rpc/command/rename-file', JSON.stringify({ id: FILE_ID, name: 'Onboarding v2' })],
      ['POST', '/api/rpc/command/delete-file', JSON.stringify({ id: FILE_ID })],
      ['POST', '/api/rpc/command/create-comment', JSON.stringify({ threadId: THREAD_ID, content: 'Updated spacing' })],
    ])
  })

  it('reports INTEGRATION_BAD_ANSWER on an unknown response format', async () => {
    const server = await appServer(product(() => ({ json: { unexpected: 'shape' } })))
    const context = appContext(penpot, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(penpot, 'teams.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, result fields, drafts, and project scope against real Penpot RPC answers', async () => {
    const server = await appServer(product(({ method, path, body }) => {
      if (method !== 'POST') return undefined
      const payload = JSON.parse(body.toString() || '{}') as Record<string, unknown>
      if (path === '/api/rpc/command/get-teams') return { json: [{ id: TEAM_ID, name: 'Product Design', isDefault: true }] }
      if (path === '/api/rpc/command/get-projects') return { json: [{ id: PROJECT_ID, teamId: TEAM_ID, name: 'Web App', count: 4 }] }
      if (path === '/api/rpc/command/get-project-files' && payload['projectId'] === PROJECT_ID) {
        return { json: [{ id: FILE_ID, projectId: PROJECT_ID, name: 'Checkout', revn: 12, isShared: true }] }
      }
      if (path === '/api/rpc/command/search-files' && payload['teamId'] === TEAM_ID) {
        return { json: [{ id: FILE_ID, projectId: PROJECT_ID, projectName: 'Web App', name: 'Checkout' }] }
      }
      if (path === '/api/rpc/command/get-file' && payload['id'] === FILE_ID) {
        return {
          json: {
            id: FILE_ID,
            projectId: PROJECT_ID,
            name: 'Checkout',
            data: { pages: [PAGE_ID], pagesIndex: { [PAGE_ID]: { id: PAGE_ID, name: 'Desktop', objects: { a: {} } } } },
          },
        }
      }
      if (path === '/api/rpc/command/get-comment-threads' && payload['fileId'] === FILE_ID) {
        return { json: [{ id: THREAD_ID, fileId: FILE_ID, content: 'Tighten spacing here', isResolved: false, countComments: 2 }] }
      }
      return undefined
    }))
    const context = appContext(penpot, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = penpot.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#000000')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? []), ...(view.state === undefined ? [] : [view.state.field])]
        case 'files': return [view.name, ...(view.folder === undefined ? [] : [view.folder])]
        default: return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title, ...(draft.place === undefined ? [] : [draft.place])]
        case 'message': return [...draft.to, draft.text]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(penpot, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'teams.list': {},
      'projects.list': {},
      'files.list': { projectId: PROJECT_ID },
      'files.search': { teamId: TEAM_ID, searchTerm: 'Check' },
      'files.read': { fileId: FILE_ID },
      'comments.list': { fileId: FILE_ID },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(penpot, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['comments.reply', 'files.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = penpot.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'projects.list', value: 'id', label: 'name', parameter: 'projectId' })
  })
})
