/** Knowledge APIs through the same request signer and decoders as connected accounts. */
import { describe, expect, it } from 'vitest'
import { knowledgeApps } from '../src/apps/knowledge-services.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

const notionId = 'f1013955-b446-4d3b-b9b4-c22f40611e21'
const syId = '20210808180303-6yi0dv5'
const values = { token: 'sample-token' }

function find(id: string) {
  const app = knowledgeApps.find(item => item.id === id)
  if (!app) throw new Error(id)
  return app
}

describe('knowledge connections', () => {
  it('reads Notion page titles regardless of the name of the title property and signals incomplete Markdown', async () => {
    const app = find('notion')
    const server = await appServer(({ path }) => {
      if (path === '/v1/users/me') return { json: { id: notionId, name: 'Bot' } }
      if (path === '/v1/search') return { json: {
        results: [{ id: notionId, properties: { 计划: { title: [{ plain_text: 'Plan' }, { plain_text: ' A' }] } } }],
        has_more: true, next_cursor: 'next',
      } }
      if (path === `/v1/pages/${notionId}/markdown`) return { json: { markdown: '## Plan', truncated: true } }
      return undefined
    })
    const context = appContext(app, { baseUrl: server.url, values })
    expect(await app.check(context)).toEqual({ account: 'Bot' })
    expect(await run(app, 'pages.list', { query: 'Plan', cursor: 'before' }, context)).toEqual({
      data: [{ title: 'Plan A', id: notionId, nextCursor: 'next' }], more: true,
    })
    expect(JSON.parse(server.received[1]!.body.toString())).toMatchObject({ query: 'Plan', start_cursor: 'before' })
    expect(await run(app, 'pages.read', { id: notionId }, context)).toMatchObject({ data: { text: '## Plan' }, more: true })
    for (const { headers } of server.received) {
      expect(headers['notion-version']).toBe('2026-12-01')
      expect(headers['authorization']).toBe('Bearer sample-token')
    }
    await expect(run(app, 'pages.read', { id: 'bad' }, context)).rejects.toThrow()
  })

  it('looks up Logseq pages and retains child blocks in outline order', async () => {
    const app = find('logseq')
    const server = await appServer(({ body }) => {
      if (body.includes('logseq.App.getCurrentGraph')) return { json: { name: 'Work' } }
      if (body.includes('logseq.Editor.getAllPages')) return { json: [{ name: 'skip' }, { name: 'notes', originalName: 'Notes' }] }
      if (body.includes('logseq.Editor.getPageBlocksTree')) {
        return { json: [{ content: 'A', children: [{ content: 'B' }] }, { content: 'C' }] }
      }
      return undefined
    })
    const base = appContext(app, { baseUrl: server.url, values })
    const checked = await app.check(base)
    expect(checked).toEqual({ account: 'Work' })
    const context = { ...base, connection: { ...base.connection, ...checked } }
    expect((await run(app, 'pages.list', { query: 'No' }, context)).data).toEqual([{ id: 'notes', title: 'Notes' }])
    expect((await run(app, 'pages.read', { id: 'notes' }, context)).data).toEqual({ title: 'notes', text: '- A\n  - B\n- C' })
    expect(server.received.every(r => r.method === 'POST' && r.path === '/api'
      && r.headers['authorization'] === 'Bearer sample-token')).toBe(true)
    expect(JSON.parse(server.received.at(-1)!.body.toString())).toMatchObject({ args: ['notes'] })
  })

  it('uses the SiYuan token and bounded read-only query, rejects API errors even on HTTP success', async () => {
    const app = find('siyuan')
    const server = await appServer(({ path }) => {
      if (path === '/api/notebook/lsNotebooks') return { json: { code: 0, data: { notebooks: [{ id: syId }] } } }
      if (path === '/api/query/sql') return { json: { code: 0, data: [{ id: syId, hpath: '/A' }, { id: syId, hpath: '/B' }] } }
      if (path === '/api/export/exportMdContent') return { json: { code: 0, data: { hPath: '/A', content: 'Test' } } }
      return undefined
    })
    const context = appContext(app, { baseUrl: server.url, values, maxItems: 1 })
    expect((await app.check(context)).account).toBe(new URL(server.url).host)
    expect(await run(app, 'pages.list', {}, context)).toEqual({ data: [{ id: syId, title: '/A' }], more: true })
    expect(JSON.parse(server.received[1]!.body.toString())).toMatchObject({ mode: 'readonly' })
    expect(server.received[1]!.body.toString()).toContain('LIMIT 2 OFFSET 0')
    expect((await run(app, 'pages.read', { id: syId }, context)).data).toEqual({ title: '/A', text: 'Test' })
    expect(server.received.every(r => r.headers['authorization'] === 'Token sample-token')).toBe(true)
    const denied = await appServer(() => ({ json: { code: -1, data: null } }))
    await expect(app.check(appContext(app, { baseUrl: denied.url, values }))).rejects.toThrow()
  })
})

describe('appending a knowledge block', () => {
  const text = '  Line one\nLine two  '
  it.each(['notion', 'logseq', 'siyuan'])('previews and sends the same text and destination for %s', async (name) => {
    const app = find(name)
    const id = name === 'notion' ? notionId : name === 'siyuan' ? syId : 'Roadmap'
    const server = await appServer(({ path, body }) => {
      if (path === `/v1/blocks/${id}/children`) return { json: { results: [{ id }] } }
      if (body.includes('logseq.App.getCurrentGraph')) return { json: { name: 'Work' } }
      if (body.includes('logseq.Editor.appendBlockInPage')) return { json: { uuid: 'block' } }
      if (path === '/api/block/appendBlock') return { json: { code: 0, data: [{ doOperations: [{ action: 'insert', id }] }] } }
      return undefined
    })
    const base = appContext(app, { baseUrl: server.url, values })
    const context = { ...base, connection: { ...base.connection, account: 'Work' } }
    await expect(runLimited(app, 'pages.append', { id, text }, context, ['other'])).rejects.toThrow()
    expect(server.received).toHaveLength(0)
    const result = await run(app, 'pages.append', { id, text }, context)
    expect(result.preview).toContain(id)
    expect(result.preview?.endsWith(text)).toBe(true)
    expect(result.data).toEqual({ id, block: name === 'logseq' ? 'block' : id })
    const sent = server.received.at(-1)!
    expect(sent.method).toBe(name === 'notion' ? 'PATCH' : 'POST')
    expect(sent.body.toString()).toContain(JSON.stringify(text))
    if (name !== 'notion') expect(sent.body.toString()).toContain(id)
    await expect(run(app, 'pages.append', { id, text: ' ' }, context)).rejects.toThrow()
    if (name === 'logseq') {
      await expect(run(app, 'pages.append', { id, text }, base)).rejects.toThrow()
      expect(server.received.filter(r => r.body.includes('appendBlockInPage'))).toHaveLength(1)
    }
  })
})
