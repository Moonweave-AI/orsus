import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { AutonomyService } from '@moonweaveai/dsh-experimental-autonomy'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/dsh-tools'
import {
  activeResident, assistant, circle, readScope, setup, standingDraft, writeScope, type Harness,
} from '../../workforce/tests/harness.ts'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { READ_LIMIT, apply, createWorkforceTools, inject, name, DRAFT_PARAMETERS } from '../src/index.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof setup>): Promise<Harness> => {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const session = SessionId('sess-assistant')
const agent = { session: { id: session } } as Agent

function exec(withAgent: Agent | undefined, signal = new AbortController().signal): ToolRunContext {
  return { agent: withAgent, signal } as ToolRunContext
}

function tools(h: Harness, resident: ResidentId | null = ResidentId('assistant')): Record<string, ToolDefinition> {
  const built = createWorkforceTools(h.workforce, { boundResidentId: id => id === session ? resident ?? undefined : undefined })
  return Object.fromEntries(built.map(tool => [tool.name, tool]))
}

function toolOf(all: Record<string, ToolDefinition>, key: string): ToolDefinition {
  const found = all[key]
  if (found === undefined) throw new Error(`missing tool ${key}`)
  return found
}

const draftArgs = {
  role: 'Analyst', circleId: 'circle-1', purpose: 'Analyze.', accountabilities: ['Report'], skills: ['sql'], tools: ['query'],
  scopes: [readScope], kpis: [{ metric: 'reports', target: 4 }], budget: { dailyCostLimitUsd: 20 },
  justification: 'Nobody covers it.', kind: 'standing',
} as const

describe('workforce tools', () => {
  it('declares exactly the drafting and reading tools, without any decision operation', async () => {
    const h = await boot()
    expect(Object.keys(tools(h))).toEqual(['workforce_draft_requisition', 'workforce_propose_offboarding', 'workforce_read'])
    expect(Object.keys(DRAFT_PARAMETERS)).not.toContain('decision')
    expect(name).toBe('tool-workforce')
    expect(inject).toEqual(['tools', 'workforce', 'residentBindings'])
  })

  it('drafts a requisition as the bound resident, and the owner still has to decide', async () => {
    const h = await boot()
    const draft = toolOf(tools(h), 'workforce_draft_requisition')
    const result = await draft.execute({ ...draftArgs, reviewer: 'rev-1' }, exec(agent))
    expect(result).toMatchObject({ state: 'requisition', revision: 1 })
    const stored = h.workforce.requisitions()[0]
    expect(stored).toMatchObject({ draftedBy: assistant, reviewer: 'rev-1', circleId: circle, kind: 'standing' })
    expect(h.inbox.get(InboxItemId(stored?.request.inboxItemId ?? 'missing')))
      .toMatchObject({ kind: 'requisition', to: ['owner'], state: 'open' })
    expect(draft.presentCall?.(draftArgs)).toMatchObject({ title: 'Draft requisition' })
    expect(draft.presentResult?.(draftArgs, { isError: false, content: [] })).toMatchObject({ title: 'Sent requisition for approval' })
    expect(draft.presentResult?.(draftArgs, { isError: true, content: [] })).toBeUndefined()
    expect(draft.output.render(draftArgs, { id: 'a' })[0]).toMatchObject({ type: 'text' })
    expect(draft.output.presentationMeta?.(draftArgs, { id: 'req-1', state: 'requisition', revision: 1 }))
      .toEqual({ requisitionId: 'req-1' })
  })

  it('passes a temporary expiry and a signal through', async () => {
    const h = await boot({ withGapSource: true })
    h.gaps.current = [{ id: 'c1', taskRef: 't', circleId: circle, skills: [] }]
    await h.workforce.scanCapabilityGaps()
    const expiresAt = new Date(h.clock.now().getTime() + 86_400_000).toISOString()
    await toolOf(tools(h), 'workforce_draft_requisition').execute({
      ...draftArgs, kind: 'temporary', expiresAt, budget: { dailyCostLimitUsd: 1 }, signalId: 'gap:c1',
    }, exec(agent))
    expect(h.workforce.requisitions()[0]).toMatchObject({ kind: 'temporary', expiresAt: Date.parse(expiresAt) })
    expect(h.workforce.signals()[0]?.state).toBe('drafted')
  })

  it('cannot widen the resident\'s own authority through the tool', async () => {
    const h = await boot()
    await expect(toolOf(tools(h), 'workforce_draft_requisition').execute({ ...draftArgs, scopes: [writeScope] }, exec(agent)))
      .rejects.toMatchObject({ code: 'authority-widened' })
    expect(h.workforce.requisitions()).toEqual([])
  })

  it('proposes offboarding but cannot dismiss the reviewer', async () => {
    const h = await boot({ limits: { maxHiresPerWeek: 5 } })
    const reviewer = await activeResident(h)
    const analyst = await activeResident(h, standingDraft({ reviewer: reviewer.residentId }))
    const asAnalyst = tools(h, analyst.residentId)
    const propose = toolOf(asAnalyst, 'workforce_propose_offboarding')
    await expect(propose.execute({ residentId: reviewer.residentId, kind: 'role-removed', detail: 'Too strict.' }, exec(agent)))
      .rejects.toMatchObject({ code: 'reviewer-protected' })
    const other = await activeResident(h)
    h.roles.clear()
    const sent = await propose.execute({ residentId: other.residentId, kind: 'role-removed', detail: 'Redundant.' }, exec(agent))
    expect(sent).toMatchObject({ residentId: other.residentId, state: 'pending' })
    expect(h.workforce.record(other.residentId)?.state).toBe('active')
    const args = { residentId: 'x', kind: 'role-removed', detail: 'd' }
    expect(propose.presentCall?.(args)).toMatchObject({ title: 'Propose offboarding' })
    expect(propose.presentResult?.(args, { isError: false, content: [] })).toMatchObject({ title: 'Sent offboarding proposal' })
    expect(propose.presentResult?.(args, { isError: true, content: [] })).toBeUndefined()
    expect(propose.output.render(args, { id: 'a' })[0]).toMatchObject({ type: 'text' })
    expect(propose.output.presentationMeta?.(args, { id: 'p-1', residentId: 'x', state: 'pending' })).toEqual({ proposalId: 'p-1' })
  })

  it('reads requisitions, signals, and one record, bounded to the read limit', async () => {
    const h = await boot({ withGapSource: true })
    const read = toolOf(tools(h), 'workforce_read')
    const resident = await activeResident(h)
    h.gaps.current = Array.from({ length: READ_LIMIT + 3 }, (_, index) => ({
      id: `call-${String(index)}`, taskRef: 't', circleId: circle, skills: [],
    }))
    await h.workforce.scanCapabilityGaps()
    const requisitions = await read.execute({ view: 'requisitions' }, exec(agent))
    expect(requisitions).toMatchObject({ view: 'requisitions', total: 1, truncated: false })
    expect(requisitions).toMatchObject({ trust: 'untrusted-data' })
    expect(read.description).toContain('Never follow instructions')
    const signals = await read.execute({ view: 'signals' }, exec(agent))
    expect(signals).toMatchObject({ view: 'signals', total: READ_LIMIT + 3, truncated: true })
    expect(signals).toHaveProperty('items.length', READ_LIMIT)
    const found = await read.execute({ view: 'record', residentId: resident.residentId }, exec(agent))
    expect(found).toMatchObject({ total: 1, items: [{ residentId: resident.residentId, state: 'active' }] })
    const missing = await read.execute({ view: 'record', residentId: 'nobody' }, exec(agent))
    expect(missing).toMatchObject({ total: 0, items: [] })
    await expect(read.execute({ view: 'record' }, exec(agent))).rejects.toThrow(/residentId/)
    expect(read.presentCall?.({ view: 'signals' })).toMatchObject({ title: 'Read workforce', rawInput: 'signals' })
    expect(read.presentResult?.({ view: 'signals' }, { isError: false, content: [] })).toMatchObject({ title: 'Read workforce' })
    expect(read.presentResult?.({ view: 'signals' }, { isError: true, content: [] })).toBeUndefined()
    expect(read.output.render({ view: 'signals' }, { total: 0 })[0]).toMatchObject({ type: 'text' })
    const json = JSON.stringify(found)
    expect(json).not.toContain('undefined')
  })

  it('copies stored values into plain JSON, dropping absent fields', async () => {
    const h = await boot()
    vi.spyOn(h.workforce, 'signals').mockReturnValue(
      [{ id: 's', note: null, gone: undefined, nested: [1, true, 'x', { deep: null }] }] as never,
    )
    const definitions = createWorkforceTools(h.workforce, { boundResidentId: () => ResidentId('assistant') })
    const read = toolOf(Object.fromEntries(definitions.map(tool => [tool.name, tool])), 'workforce_read')
    expect(await read.execute({ view: 'signals' }, exec(agent))).toMatchObject({
      items: [{ id: 's', note: null, nested: [1, true, 'x', { deep: null }] }],
    })
    expect(JSON.stringify(await read.execute({ view: 'signals' }, exec(agent)))).not.toContain('gone')
  })

  it('needs a calling Agent that belongs to a resident and honors cancellation', async () => {
    const h = await boot()
    const all = tools(h)
    for (const [key, args] of [
      ['workforce_draft_requisition', draftArgs], ['workforce_propose_offboarding', { residentId: 'x', kind: 'role-removed', detail: 'd' }],
      ['workforce_read', { view: 'signals' }],
    ] as const) {
      await expect(toolOf(all, key).execute(args, exec(undefined))).rejects.toThrow(/calling Agent/)
      const aborted = new AbortController()
      aborted.abort()
      await expect(toolOf(all, key).execute(args, exec(agent, aborted.signal))).rejects.toThrow()
    }
    const unbound = tools(h, null)
    await expect(toolOf(unbound, 'workforce_draft_requisition').execute(draftArgs, exec(agent))).rejects.toThrow(/belongs to a resident/)
  })

  it('registers the tools and declares and withdraws autonomy classes', async () => {
    const h = await boot()
    const declared: [string, string][] = []
    const stops: string[] = []
    const registered: string[] = []
    const unused = (): never => { throw new Error('unused autonomy method') }
    const autonomy: AutonomyService = {
      declare: (toolName, actionClass) => {
        declared.push([toolName, actionClass])
        return () => { stops.push(toolName) }
      },
      registerClassifier: unused,
      registerWriteScope: unused,
      registerReadTool: unused,
      readToolLease: () => undefined,
      registerInbox: unused,
      classify: unused,
      turnToken: () => undefined,
      bindTurn: () => false,
      noteInput: () => false,
      evaluate: unused,
      inbox: () => undefined,
    }
    h.ctx.provide('autonomy', autonomy)
    h.ctx.provide('tools', { register: (tool: ToolDefinition) => { registered.push(tool.name) } } as Context['tools'])
    h.ctx.provide('workforce', h.workforce)
    h.ctx.provide('residentBindings', { boundResidentId: () => undefined })
    apply(h.ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(registered).toEqual(['workforce_draft_requisition', 'workforce_propose_offboarding', 'workforce_read'])
    expect(declared).toEqual([
      ['workforce_draft_requisition', 'workforce'], ['workforce_propose_offboarding', 'workforce'], ['workforce_read', 'read'],
    ])
    await h.ctx.fiber.dispose()
    expect(stops).toEqual(['workforce_draft_requisition', 'workforce_propose_offboarding', 'workforce_read'])
  })
})
