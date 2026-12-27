import { afterEach, describe, expect, it } from 'vitest'
import type {} from '../src/controller.ts'
import { boot, signal, TOKEN, type World } from './harness.ts'

let world: World
afterEach(async () => { await world.dispose() })

const input = { app: 'demo' as never, method: 'token', baseUrl: 'https://git.example', values: { token: TOKEN }, access: 'member' as const }

describe('integrations namespace', () => {
  it('answers only a verified member and carries no secret', async () => {
    world = await boot()
    const controller = world.ctx.integrationsController
    await expect(controller.directory(signal())).rejects.toMatchObject({ code: 'integrations/unauthenticated' })
    world.setInvocation('ada')
    const connection = await controller.connect(input, signal())
    const directory = await controller.directory(signal())
    expect(directory.apps.map(app => [app.id, app.server.kind, app.presentation?.accent])).toEqual([['demo', 'typed', '#336699']])
    expect(directory.apps[0]?.operations[0]?.input).toMatchObject({ type: 'object' })
    expect(directory.catalogue.length).toBeGreaterThan(0)
    expect(directory.connections.map(row => row.id)).toEqual([connection.id])
    expect(directory.settings).toEqual({ freeOnly: true, pollSeconds: 300, receiptDays: 90 })
    expect(JSON.stringify(directory)).not.toContain(TOKEN)
  })

  it('reads, prepares, runs, and chooses for the caller', async () => {
    world = await boot()
    const controller = world.ctx.integrationsController
    world.setInvocation('ada')
    const { id } = await controller.connect(input, signal())
    expect((await controller.read({ id, operation: 'issue.list', input: {} }, signal())).data).toHaveLength(2)
    const change = { id, operation: 'issue.create', input: { repository: 'ada/one', title: 'T' } }
    const prepared = await controller.prepare(change, signal())
    await controller.run({ ...change, digest: prepared.digest }, signal())
    expect(await controller.receipts({ limit: 5 }, signal())).toHaveLength(1)
    const target = { kind: 'session' as const, id: 'window' }
    expect(await controller.selection(target, signal())).toBeNull()
    await controller.select({ target, connections: [id] }, signal())
    expect(await controller.selection(target, signal())).toEqual([id])
    world.setInvocation('bob')
    await expect(controller.read({ id, operation: 'issue.list', input: {} }, signal()))
      .rejects.toMatchObject({ code: 'integrations/unknown' })
    await expect(controller.select({ target, connections: null }, signal())).rejects.toMatchObject({ code: 'integrations/not-allowed' })
    await expect(controller.settings({ freeOnly: false }, signal())).rejects.toMatchObject({ code: 'integrations/not-allowed' })
    world.setInvocation('ada')
    expect(await controller.settings({ pollSeconds: 60 }, signal())).toMatchObject({ pollSeconds: 60 })
    await expect(controller.settings({ receiptDays: 0 }, signal())).rejects.toMatchObject({ code: 'integrations/invalid-input' })
  })

  it('streams a new directory revision after each change, to a verified member only', async () => {
    world = await boot()
    const controller = world.ctx.integrationsController
    const lifetime = new AbortController()
    await expect(controller.changes(lifetime.signal)[Symbol.asyncIterator]().next())
      .rejects.toMatchObject({ code: 'integrations/unauthenticated' })
    world.setInvocation('ada')
    const stream = controller.changes(lifetime.signal)[Symbol.asyncIterator]()
    const first = (await stream.next()).value as number
    const later = stream.next()
    await controller.connect(input, signal())
    expect((await later).value).toBeGreaterThan(first)
    const afterConnect = stream.next()
    await controller.settings({ pollSeconds: 60 }, signal())
    await afterConnect
    const ended = stream.next()
    lifetime.abort()
    // A change that arrived while the caller was busy is still delivered before the stream ends.
    if (!(await ended).done) expect((await stream.next()).done).toBe(true)
  })
})
