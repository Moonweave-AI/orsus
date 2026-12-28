/** Borrowing a model with image input for screen work. */

import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { describe, expect, it, vi } from 'vitest'
import { screenModelFor } from '../src/screen-model.ts'

function setup(
  models: Readonly<Record<string, readonly ('text' | 'image')[]>>,
  /** Providers beside `p`, each with one model that reads pictures, and the credential its profile names. */
  others: Readonly<Record<string, { readonly stored: boolean }>> = {},
) {
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const agentCtx = {
    on: vi.fn((name: string, listener: (...args: never[]) => unknown) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    }),
  }
  const agent = {
    id: 'job', ctx: agentCtx, options: { provider: 'p', model: 'text-only' }, session: { requestHeader: () => undefined },
  } as never as Agent
  const ctx = new Context()
  ctx.provide('llm' as never, {
    listProviders: () => [{ id: 'p' }, ...Object.keys(others).map(id => ({ id }))],
    listConfigurableProviders: () => Object.keys(others).map(id => ({ provider: id, credentialRefs: [id] })),
    listModels: async (provider: string) => provider === 'p'
      ? Object.entries(models).map(([id, inputModalities]) => ({ id, inputModalities }))
      : [{ id: `${provider}-eyes`, inputModalities: ['image'] }],
    resolveModelInfo: async (_provider: string, model: string) => ({ inputModalities: models[model] }),
  } as never)
  ctx.provide('credentials' as never, { describe: async (ref: string) => ({ configured: others[ref]?.stored === true }) } as never)
  const fail = async (provider: string, code: string): Promise<unknown> => {
    const listener = listeners.get('agent/request-error') as ((payload: object, next: () => Promise<undefined>) => unknown)
    return await listener({ provider, failure: { code, message: code }, signal }, async () => undefined)
  }
  const request = async (config: object): Promise<unknown> => {
    const listener = listeners.get('agent/request') as ((payload: object, next: () => Promise<object>) => unknown) | undefined
    return listener === undefined ? config : await listener({}, async () => config)
  }
  const endTurn = () => {
    const listener = listeners.get('session/event') as ((session: object, event: object) => void) | undefined
    listener?.({ id: 'job' }, { type: 'turn/end' })
  }
  return { ctx, agent, request, fail, endTurn, listeners }
}

const signal = new AbortController().signal

describe('screenModelFor', () => {
  it('lends the job a model that reads pictures until its turn ends, then gives its own back', async () => {
    const h = setup({ 'text-only': ['text'], seeing: ['text', 'image'] })
    const first = await screenModelFor(h.ctx, h.agent, signal)
    expect(first).toMatchObject({ provider: 'p', model: 'seeing', seesImages: true })
    expect(first.note).toContain('text-only cannot see pictures')
    expect((await screenModelFor(h.ctx, h.agent, signal)).note).toBeUndefined()
    const seed = { provider: 'p', model: 'text-only', reasoningEffort: 'high' }
    expect(await h.request(seed)).toEqual({ provider: 'p', model: 'seeing' })
    h.endTurn()
    // The loop proposes the last logged route, which is the borrowed one.
    expect(await h.request({ provider: 'p', model: 'seeing' })).toEqual({ provider: 'p', model: 'text-only', reasoningEffort: 'high' })
    expect(h.listeners.size).toBe(0)
  })

  it('reports that nothing can read pictures and borrows nothing', async () => {
    const h = setup({ 'text-only': ['text'] })
    expect(await screenModelFor(h.ctx, h.agent, signal)).toEqual({ provider: 'p', model: 'text-only', seesImages: false })
    expect(h.listeners.size).toBe(0)
  })

  it('borrows only from a provider whose credential is stored', async () => {
    const h = setup({ 'text-only': ['text'] }, { keyless: { stored: false }, keyed: { stored: true } })
    expect(await screenModelFor(h.ctx, h.agent, signal)).toMatchObject({ provider: 'keyed', seesImages: true })
  })

  it('tries one other provider when the borrowed one refuses, then works from window text', async () => {
    const h = setup({ 'text-only': ['text'] }, { first: { stored: true }, second: { stored: true } })
    await screenModelFor(h.ctx, h.agent, signal)
    expect(await h.fail('first', 'RATE_LIMIT')).toBeUndefined()
    expect(await h.fail('first', 'QUOTA')).toEqual({ kind: 'retry' })
    expect(await h.request({ provider: 'p', model: 'text-only' })).toEqual({ provider: 'second', model: 'second-eyes' })
    expect(await h.fail('second', 'HTTP_404')).toEqual({ kind: 'retry' })
    expect(await h.request({ provider: 'second', model: 'second-eyes' })).toEqual({ provider: 'p', model: 'text-only' })
    expect(await screenModelFor(h.ctx, h.agent, signal)).toEqual({ provider: 'p', model: 'text-only', seesImages: false })
  })
})
