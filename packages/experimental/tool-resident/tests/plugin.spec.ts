import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import { scopeOf } from '@moonweaveai/dsh-scope'
import { SessionId } from '@moonweaveai/dsh-session'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident'
import { acceptAllResolver } from '../../resident/tests/charter-fixtures.ts'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as plugin from '../src/index.ts'

function call(ctx: Context, name: string, args: unknown, agent?: Agent, signal = new AbortController().signal) {
  return ctx.tools.execute({
    name, arguments: args, callId: ToolCallId('charter-call'), signal,
    ...agent === undefined ? {} : { agent },
  })
}

function resultText(result: Awaited<ReturnType<typeof call>>): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

describe('resident charter tools', () => {
  it('reads and proposes through the authenticated Session, and removes tools at disposal', async () => {
    const { ctx, disk } = await bootHost(await makeDisk())
    const handle = await ctx.plugin(plugin)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const scope = scopeOf(agent.ctx)
    const registry = ctx.tools
    const read = registry.get('resident_charter_read', scope)
    const propose = registry.get('resident_charter_propose', scope)
    expect(registry.get('resident_charter_apply', scope)).toBeUndefined()
    expect(read?.output.schema).toMatchObject({
      type: 'object', additionalProperties: false,
      required: expect.arrayContaining(['residentId', 'revision', 'autonomy', 'duties', 'personaPage']),
    })
    expect(read?.presentCall?.({})).toMatchObject({ title: 'Read charter' })
    const active = await call(ctx, 'resident_charter_read', {}, agent)
    expect(active.isError, resultText(active)).toBe(false)
    expect(resultText(active)).toBe(JSON.stringify(resident.charter))
    expect(read?.presentResult?.({}, active)).toMatchObject({ title: 'Read charter' })

    const args = { patch: { budget: { dailyTokenLimit: 42 } }, reason: 'Lower the daily budget' }
    expect(propose?.presentCall?.(args)).toMatchObject({ title: 'Propose charter change' })
    const draft = await call(ctx, 'resident_charter_propose', args, agent)
    expect(draft.isError, resultText(draft)).toBe(false)
    expect(resultText(draft)).toMatch(/^\{"proposalId":"[\da-f-]+","baseRevision":1,"state":"draft"\}$/u)
    expect(propose?.presentResult?.(args, draft)).toMatchObject({ title: 'Stored charter draft' })
    expect(ctx.residents.get(resident.id)).toEqual(resident)
    expect(Object.values(disk.media.records('resident', 'charter_revisions'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: 'draft', charter: expect.objectContaining({ budget: { dailyTokenLimit: 42 } }) }),
    ]))

    const invalid = await call(ctx, 'resident_charter_propose', { patch: { residentId: 'someone-else' }, reason: 'spoof' }, agent)
    expect(invalid.isError).toBe(true)
    expect(propose?.presentResult?.(args, invalid)).toBeUndefined()
    await ctx.residents.archive(resident.id, approval)
    const archived = await call(ctx, 'resident_charter_read', {}, agent)
    expect(resultText(archived)).toContain('does not belong')
    expect(read?.presentResult?.({}, archived)).toBeUndefined()
    await handle.dispose()
    expect(registry.get('resident_charter_read', scope)).toBeUndefined()
    expect(registry.get('resident_charter_propose', scope)).toBeUndefined()
  })

  it('refuses no Agent, an ordinary Agent, and cancellation without creating a draft', async () => {
    const { ctx, disk } = await bootHost(await makeDisk())
    await ctx.plugin(plugin)
    const noAgent = await call(ctx, 'resident_charter_read', {})
    expect(resultText(noAgent)).toContain('require a calling Agent')
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const child = ctx.sessions.fork(agent.session, undefined, SessionId('charter-fork-seed'))
    const { agent: unbound } = await ctx.agents.create({
      sessionId: SessionId('charter-fork'),
      seed: child.snapshotEvents(),
      inheritedEventCount: child.inheritedEventCount,
      meta: { isSeeded: true },
    })
    const args = { patch: { purpose: 'Unapproved change' }, reason: 'Test rejection' }
    const rejected = await call(ctx, 'resident_charter_propose', args, unbound)
    expect(resultText(rejected)).toContain('does not belong')

    const cancelled = await call(ctx, 'resident_charter_propose', args, agent, AbortSignal.abort())
    expect(cancelled.isError).toBe(true)
    expect(Object.keys(disk.media.records('resident', 'charter_revisions'))).toHaveLength(1)
  })

  it('cancels a proposal while its charter reference is being checked', async () => {
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const host = await bootHost(await makeDisk(), {
      charterResolver: {
        ...acceptAllResolver,
        async hasPreset(id) {
          if (id === 'held-preset') {
            entered.resolve(undefined)
            await release.promise
          }
          return true
        },
      },
    })
    const { ctx, disk } = host
    await ctx.plugin(plugin)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const cancel = new AbortController()
    const result = call(ctx, 'resident_charter_propose', {
      patch: { presetId: 'held-preset' }, reason: 'Change the preset',
    }, agent, cancel.signal)
    await entered.promise
    cancel.abort()
    release.resolve(undefined)

    expect((await result).isError).toBe(true)
    await host.unloadResident()
    expect(Object.keys(disk.media.records('resident', 'charter_revisions'))).toHaveLength(1)
  })

})
