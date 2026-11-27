import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import { scopeOf } from '@moonweaveai/dsh-scope'
import { SessionId } from '@moonweaveai/dsh-session'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident'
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

describe('resident charter read tool', () => {
  it('reads through the authenticated Session and removes the tool at disposal', async () => {
    const { ctx } = await bootHost(await makeDisk())
    const handle = await ctx.plugin(plugin)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work'))
    const scope = scopeOf(agent.ctx)
    const registry = ctx.tools
    const read = registry.get('resident_charter_read', scope)
    expect(registry.get('resident_charter_apply', scope)).toBeUndefined()
    expect(read?.output.schema).toMatchObject({
      type: 'object', additionalProperties: false,
      required: expect.arrayContaining(['residentId', 'revision', 'autonomy', 'duties', 'personaPage']) as object,
    })
    expect(read?.presentCall?.({})).toMatchObject({ title: 'Read charter' })
    const active = await call(ctx, 'resident_charter_read', {}, agent)
    expect(active.isError, resultText(active)).toBe(false)
    expect(resultText(active)).toBe(JSON.stringify(resident.charter))
    expect(read?.presentResult?.({}, active)).toMatchObject({ title: 'Read charter' })

    await ctx.residents.archive(resident.id, approval)
    const archived = await call(ctx, 'resident_charter_read', {}, agent)
    expect(resultText(archived)).toContain('admissions are frozen')
    expect(read?.presentResult?.({}, archived)).toBeUndefined()
    await handle.dispose()
    expect(registry.get('resident_charter_read', scope)).toBeUndefined()
  })

  it('refuses a call without an Agent, an unbound Agent, and a cancelled call', async () => {
    const { ctx } = await bootHost(await makeDisk())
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
    expect(resultText(await call(ctx, 'resident_charter_read', {}, unbound))).toContain('does not belong')
    const cancelled = await call(ctx, 'resident_charter_read', {}, agent, AbortSignal.abort())
    expect(cancelled.isError).toBe(true)
  })
})
