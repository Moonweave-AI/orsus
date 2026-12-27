/** Pinterest v5 wire tests use a synthetic account and never contact Pinterest. */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { pinterest } from '../src/apps/pinterest.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const board = { id: '984391284120321011', name: 'Fog', privacy: 'PUBLIC', pin_count: 2 }
const pin = { id: '964723508919437082', board_id: board.id, title: 'Mist', description: 'Morning light' }
const save = { boardId: board.id, boardName: board.name, pinId: pin.id, privacy: board.privacy }
const create = { name: board.name, privacy: board.privacy }
const context = (baseUrl: string, method = 'token') =>
  appContext(pinterest, { baseUrl, method, maxItems: 1, values: { token: 'synthetic' } })

describe('Pinterest moodboards', () => {
  it('checks only board access and limits returned rows to the configured budget', async () => {
    const server = await appServer(() => ({ json: { items: [board, board], bookmark: 'next' } }))
    const ctx = context(server.url)
    expect(await pinterest.check(ctx)).toMatchObject({ renewal: 'separate' })
    expect(server.received).toHaveLength(1)
    const check = server.received[0]
    expect(check).toMatchObject({ method: 'GET', path: '/boards', headers: { authorization: 'Bearer synthetic' } })
    expect(check?.query.get('page_size')).toBe('1')
    const result = await run(pinterest, 'boards.list', { bookmark: 'prev' }, ctx)
    expect(result).toMatchObject({ data: { items: [{ id: board.id }], bookmark: 'next', truncated: true }, more: true })
    expect(server.received.at(-1)?.query.get('bookmark')).toBe('prev')
    expect(JSON.stringify(result)).not.toContain('synthetic')
  })

  it('searches the authorized account by text and returns Pin links without following upstream media', async () => {
    const server = await appServer(() => ({ json: { items: [{ ...pin, media: { url: 'https://other.invalid' } }] } }))
    const ctx = context(server.url)
    const result = await run(pinterest, 'pins.search', { query: 'fog & mist' }, ctx)
    expect(result.data).toMatchObject({ items: [{ id: pin.id, url: `https://www.pinterest.com/pin/${pin.id}/` }] })
    expect(server.received[0]?.query.get('query')).toBe('fog & mist')
    expect(server.received[0]?.path).toBe('/search/pins')
    expect(JSON.stringify(result)).not.toContain('other.invalid')
    await expect(run(pinterest, 'pins.search', { image: 'example' }, ctx)).rejects.toThrow()
    await expect(run(pinterest, 'pins.save', { ...save, boardId: '../other' }, ctx)).rejects.toThrow()
    expect(server.received).toHaveLength(1)
  })

  it('denies writes on read-only connections and requires explicit visibility and approval on curation connections', async () => {
    const server = await appServer(() => ({ json: board }))
    const ctx = context(server.url)
    await expect(run(pinterest, 'boards.create', create, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await expect(run(pinterest, 'pins.save', save, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await expect(run(pinterest, 'boards.create', { name: 'Fog' }, context(server.url, 'curate'))).rejects.toThrow()
    expect(server.received.every(row => row.method === 'GET')).toBe(true)
    for (const op of pinterest.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' }).type).toBe('object')
      if (op.effect === 'read') continue
      expect(op.requireApproval).toBe(true)
      expect(pinterest.presentation?.drafts?.[op.id]).toBeDefined()
    }
  })

  it('creates a board, saves a Pin and reads the destination back through independent operations', async () => {
    const server = await appServer(({ path, method }) => {
      if (path === '/boards' && method === 'POST') return { status: 201, json: board }
      if (path === '/boards/' + board.id) return { json: board }
      if (path === '/pins/' + pin.id + '/save' && method === 'POST') return { status: 201, json: pin }
      if (path === '/boards/' + board.id + '/pins') return { json: { items: [pin] } }
      return undefined
    })
    const ctx = context(server.url, 'curate')
    const created = await run(pinterest, 'boards.create', create, ctx)
    expect(created.preview).toContain('PUBLIC')
    expect(created.data).toMatchObject({ id: board.id })
    const saved = await run(pinterest, 'pins.save', save, ctx)
    for (const value of Object.values(save)) expect(saved.preview).toContain(value)
    expect(saved.data).toMatchObject({ boardId: board.id, id: pin.id })
    const body = server.received.filter(row => row.method === 'POST').map(row => JSON.parse(row.body.toString()) as object)
    expect(body).toEqual([create, { board_id: board.id }])
    const input = { boardId: board.id }
    expect((await run(pinterest, 'boards.get', input, ctx)).data).toMatchObject({ name: 'Fog', pinCount: 2 })
    expect((await run(pinterest, 'boards.pins', input, ctx)).data).toMatchObject({ items: [{ id: pin.id }] })
  })

  it('stops on an unexpected board or privacy change and never retries an unconfirmed save', async () => {
    const server = await appServer(({ method }) => ({ json: method === 'GET' ? board : { ...pin, board_id: '111' } }))
    const ctx = context(server.url, 'curate')
    for (const patch of [{ boardName: 'Other' }, { privacy: 'SECRET' }]) {
      await expect(run(pinterest, 'pins.save', { ...save, ...patch }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    }
    await expect(run(pinterest, 'pins.save', save, ctx)).rejects.toMatchObject({ uncertain: true })
    expect(server.received.filter(row => row.method === 'POST')).toHaveLength(1)
  })
})
