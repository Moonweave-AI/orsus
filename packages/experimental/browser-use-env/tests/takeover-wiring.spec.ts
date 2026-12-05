/** The runtime registers its takeover recorder with the takeover service of the environment view and fails loudly on an unusable one. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createBrowserEnvironmentPlugin, Config, type TakeoverFacts } from '../src/index.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

async function mount(ctx: Context): Promise<void> {
  ctx.provide('agents', fakeOf<Context['agents']>({ get: () => undefined }))
  ctx.provide('environments', fakeOf<Context['environments']>({}))
  ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
  ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({ current: () => undefined }))
  await ctx.plugin(createBrowserEnvironmentPlugin(), Config({}))
}

describe('takeover summary registration', () => {
  let ctx: Context | undefined
  afterEach(async () => {
    await ctx?.fiber.dispose()
    ctx = undefined
  })

  it('registers a summarizer and a start listener while the takeover service is mounted, and removes them with it', async () => {
    ctx = new Context()
    await mount(ctx)
    type Summarizer = (takeover: TakeoverFacts, signal: AbortSignal) => string | undefined | Promise<string | undefined>
    const summarizers = new Set<Summarizer>()
    const starts = new Set<(takeover: TakeoverFacts) => void>()
    ctx.provide('environmentTakeover', fakeOf<Context['environmentTakeover']>({
      registerSummarizer: (summarizer: Summarizer) => { summarizers.add(summarizer); return () => { summarizers.delete(summarizer) } },
      onStart: (listener: (takeover: TakeoverFacts) => void) => { starts.add(listener); return () => { starts.delete(listener) } },
    }))
    await vi.waitFor(() => { expect(summarizers.size).toBe(1) })
    expect(starts.size).toBe(1)
    const facts = fakeOf<TakeoverFacts>({ id: 't', surface: 'desktop' })
    for (const listener of starts) listener(facts)
    for (const summarizer of summarizers) expect(await summarizer(facts, new AbortController().signal)).toBeUndefined()
    await ctx.fiber.dispose()
    expect(summarizers.size).toBe(0)
    expect(starts.size).toBe(0)
  })

  it('reports a takeover service that lacks the seam instead of skipping the summary', async () => {
    ctx = new Context()
    const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    await mount(ctx)
    ctx.provide('environmentTakeover', fakeOf<Context['environmentTakeover']>({}))
    await vi.waitFor(() => { expect(error).toHaveBeenCalled() })
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'BROWSER_ENV_UNSUPPORTED' }))
  })
})
