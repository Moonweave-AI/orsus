/** The API key reaches nothing but the request header: not errors, events, tool output, approval prompts, or URLs. */

import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { afterEach, describe, expect, it } from 'vitest'
import { SECRET, bootZotero, call, rejectedWith, replay, reply, scripted, textOf, type ZoteroWorld } from './support/zotero-harness.ts'

let world: ZoteroWorld | undefined

afterEach(async () => {
  await world?.dispose()
  world = undefined
})

const ROTATED = 'zk_test_rotated-value-9876543210'

describe('credential handling', () => {
  it('fails with the reference name, never a value, when the credential is missing', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport, secrets: {} })

    const error = await rejectedWith(world.zotero.collections(), 'ZOTERO_CREDENTIAL_MISSING')

    expect(error.message).toBe('credential ZOTERO_API_KEY has no value for this caller')
    expect(script.seen).toHaveLength(0)
    const result = await call(world, 'zotero_read', { action: 'collections' })
    expect(textOf(result)).toContain('ZOTERO_CREDENTIAL_MISSING')
  })

  it('resolves the key on every request so a rotated key applies to the next one', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    await world.zotero.collections()
    await world.credentials.set(credentialRef('ZOTERO_API_KEY'), ROTATED)
    await world.zotero.collections({ parent: undefined, limit: 2 })

    expect(script.seen.map(entry => entry.request.headers['zotero-api-key'])).toEqual([SECRET, SECRET, ROTATED])
  })

  it('treats a caller refused by an access grant as having no credential', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })
    world.credentials.registerAccessGrant({ allows: () => false })
    await rejectedWith(world.zotero.collections(), 'ZOTERO_CREDENTIAL_MISSING')
    expect(script.seen).toHaveLength(0)
  })

  it('never writes the key into a URL, an error, a tool result, an approval prompt, or a tool definition', async () => {
    const script = scripted((_request, url) => {
      if (url.pathname.endsWith('/collections')) return reply(403, `forbidden for ${SECRET}`)
      if (url.pathname.endsWith('/items/top')) return reply(500, `echo ${SECRET}`)
      return reply(200, { successful: { 0: { key: 'NEWW2222', version: 43 } }, failed: {} })
    })
    world = await bootZotero({ transport: script.transport, approval: 'allowed-once' })
    const observed: string[] = []

    for (const run of [() => world!.zotero.collections(), () => world!.zotero.items()]) {
      const error = await run().then(() => undefined, (caught: unknown) => caught)
      observed.push(String(error), JSON.stringify(error), (error as Error).stack ?? '')
    }
    for (const [name, args] of [
      ['zotero_read', { action: 'collections' }],
      ['zotero_read', { action: 'items' }],
      ['zotero_write', { action: 'add_note', parentItem: 'PAPR2222', note: 'a note' }],
    ] as const) {
      const result = await call(world, name, args)
      observed.push(textOf(result), JSON.stringify(result))
    }
    observed.push(...world.prompts, ...script.seen.map(entry => entry.url.href))
    observed.push(...['zotero_read', 'zotero_write'].map(name => JSON.stringify(world!.ctx.tools.get(name))))

    expect(observed.length).toBeGreaterThan(10)
    for (const text of observed) expect(text).not.toContain(SECRET)
    expect(script.seen.every(entry => entry.request.headers['zotero-api-key'] === SECRET)).toBe(true)
  })
})
