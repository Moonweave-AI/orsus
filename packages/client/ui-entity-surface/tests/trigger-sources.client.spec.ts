// @vitest-environment jsdom
/** Unit tests for the `[[` and `@` trigger sources over the entity registry. */
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type { ClientSessionContext, InputTriggerSource } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as entitySurface from '../src/client/index.ts'

const session: ClientSessionContext = { sessionId: 'open' as SessionId }

async function mountSources(): Promise<{
  ctx: Context
  sources: readonly InputTriggerSource[]
  candidates: (trigger: string) => Promise<readonly { name: string }[]>
}> {
  const sources: InputTriggerSource[] = []
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('inputTriggers', {
    registerSource: (source: InputTriggerSource) => {
      sources.push(source)
      return () => { sources.splice(sources.indexOf(source), 1) }
    },
  } as never)
  await ctx.plugin(SlotRegistry).await()
  await ctx.plugin(entitySurface).await()
  return {
    ctx,
    sources,
    candidates: async (trigger) => {
      const source = sources.find(entry => entry.trigger === trigger)
      if (source === undefined) throw new Error(`no source for ${trigger}`)
      return source.candidates(session, {
        query: '', quoted: false, position: 'inline', drilled: false, signal: new AbortController().signal,
      })
    },
  }
}

describe('entity trigger sources', () => {
  it('names rows by title and leaves conversations under @ to the reference source', async () => {
    const { ctx, candidates } = await mountSources()
    ctx.entityRegistry.register({ kind: 'task', search: () => [{ kind: 'task', id: 'CAN-9', title: 'Build surface' }] })
    ctx.entityRegistry.register({ kind: 'session', search: () => [{ kind: 'session', id: 's-1', title: 'Weekly review' }] })

    expect((await candidates('[[')).map(row => row.name)).toEqual(['Build surface', 'Weekly review'])
    expect((await candidates('@')).map(row => row.name)).toEqual(['Build surface'])
  })

  it('leaves the draft alone for a row that names no entity', async () => {
    const { sources } = await mountSources()
    const pick = (candidate: { name: string; value?: string }) => sources[0]!.onPick({
      candidate, session, position: 'inline', via: 'menu', action: 'pick', span: { start: 0, end: 2, draftRev: 1 },
    })
    expect(pick({ name: 'Heading' })).toBeUndefined()
    expect(pick({ name: 'Elsewhere', value: 'https://example.com' })).toBeUndefined()
    expect(pick({ name: 'Build surface', value: 'orsus://task/CAN-9' })).toEqual({ text: '[Build surface](orsus://task/CAN-9) ' })
  })

  it('names its actions in the language of the page', async () => {
    const { ctx } = await mountSources()
    ctx.slots.register({
      name: 'root',
      children: { 'entity.chip': { kind: 'single', scope: 'root' }, 'entity.embed': { kind: 'single', scope: 'root' } },
    } as never, () => null)
    for (const name of ['entity.chip', 'entity.embed'] as const) {
      const inject: unknown = ctx.slots.entries(name)[0]!.inject
      const injected = (inject as () => { labels: Record<string, string> })()
      expect(injected.labels['open']).toBe('Open')
      expect(injected.labels['clickToPeek']).toContain('Ctrl')
    }
  })
})
