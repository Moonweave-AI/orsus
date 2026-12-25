/** Silent actions write no activity row and run for a viewer; effects are published but never checked by undo. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EntityId } from '../src/index.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

describe('silent actions and effects', () => {
  it('applies a silent action for a viewer without an activity row or undo, and publishes its patches', async () => {
    const host = await setup()
    hosts.push(host)
    const { domain, guest, human, changes } = host
    domain.registerKind('view', { list: () => ({ items: [], nextCursor: null }), get: id => ({ id, rev: 1 }) })
    domain.registerAction('view.open', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'view', id: EntityId('v') }, text: { key: 'view.opened' }, silent: true,
        apply: () => Promise.resolve({ value: null, patches: [{ kind: 'view', id: EntityId('v'), rev: 1, op: 'put' as const }] }),
        inverse: () => ({ action: 'view.open', input: {} }),
      }),
    })
    const result = await domain.act('view.open', {}, human(guest))
    expect(result).toMatchObject({ ok: true, id: '' })
    expect(result.ok && result.undo).toBeFalsy()
    expect(changes.at(-1)).toMatchObject({ patches: [{ kind: 'view', id: 'v' }] })
    expect(domain.activity({}, human(guest)).items).toEqual([])
  })

  it('keeps no copy of what a read answered, so a repeated request reads again', async () => {
    const host = await setup()
    hosts.push(host)
    const { domain, owner, human } = host
    const calls = { read: 0, change: 0 }
    for (const name of ['read', 'change'] as const) {
      domain.registerAction(`file.${name}`, {
        authority: 'routine', input: z.object({}),
        plan: () => ({
          target: { kind: 'file', id: EntityId('f') }, text: { key: `file.${name}` }, silent: true, reads: name === 'read',
          apply: () => Promise.resolve({ value: calls[name] += 1, patches: [] }),
        }),
      })
    }
    const act = (action: string) => domain.act(action, {}, human(owner), { requestId: action })
    expect([await act('file.read'), await act('file.read')]).toMatchObject([{ value: 1 }, { value: 2 }])
    expect([await act('file.change'), await act('file.change')]).toMatchObject([{ value: 1 }, { value: 1 }])
  })

  it('publishes effects with the patches and leaves them out of the undo check', async () => {
    const host = await setup()
    hosts.push(host)
    const { domain, owner, human, changes } = host
    let side = 1
    domain.registerKind('main', { list: () => ({ items: [], nextCursor: null }), get: id => ({ id, rev: 1 }) })
    domain.registerKind('side', { list: () => ({ items: [], nextCursor: null }), get: id => ({ id, rev: side }) })
    domain.registerAction('main.touch', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'main', id: EntityId('m') }, text: { key: 'main.touched' },
        apply: () => Promise.resolve({
          value: null,
          patches: [{ kind: 'main', id: EntityId('m'), rev: 1, op: 'put' as const }],
          effects: [{ kind: 'side', id: EntityId('s'), rev: 1, op: 'put' as const }],
        }),
        inverse: () => ({ action: 'main.noop', input: {} }),
      }),
    })
    domain.registerAction('main.noop', {
      authority: 'routine', input: z.object({}),
      plan: () => ({ target: { kind: 'main', id: EntityId('m') }, text: { key: 'main.noop' }, apply: () => Promise.resolve({ value: null, patches: [] }) }),
    })
    const result = await domain.act('main.touch', {}, human(owner))
    expect(result).toMatchObject({ ok: true, patches: [{ kind: 'main' }, { kind: 'side' }] })
    expect(changes.at(-1)?.patches.map(patch => patch.kind)).toEqual(['main', 'side'])
    side = 5
    expect(await domain.undo(result.ok ? result.id : '', human(owner))).toMatchObject({ ok: true })
  })
})
