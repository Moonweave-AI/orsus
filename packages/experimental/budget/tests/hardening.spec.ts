/** Unusable input never removes the resident gate; recorded spend, including descendants', is enforced. */
import { describe, expect, it, vi } from 'vitest'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import type { GenerateOptions } from '@moonweaveai/cantilune-llm'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, type Disk, type HostOptions } from '../../resident/tests/threads-fixtures.ts'
import { BudgetAccountId, Config, createBudgetPlugin, type ConfigInput } from '../src/index.ts'
import { appendUsageTurn, openLedger } from './harness.ts'

const terms = { residentBackfill: { dailyCostLimitUsd: 5 } }
const request = (sessionId: SessionId): GenerateOptions => ({ provider: 'mock', model: 'mock', messages: [], sessionId })
const drain = async (stream: AsyncIterable<unknown>) => { for await (const _chunk of stream) break }

async function boot(disk?: Disk, options: HostOptions = {}) {
  const host = await bootHost(disk ?? await makeDisk(), options)
  if (host.ctx.get('sessionProjections') === undefined) await host.ctx.plugin(SessionProjectionRegistry)
  if (host.ctx.get('tokenMeter') === undefined) await host.ctx.plugin(TokenMeter)
  return host
}
type Host = Awaited<ReturnType<typeof boot>>
const mount = async (host: Host, config: ConfigInput = {}) =>
  await host.ctx.plugin(createBudgetPlugin({ clock: systemClock }), Config(config))
const account = (residentId: ResidentId, limits: { daily?: number; monthly?: number; breakerRate?: number } = {}) => ({
  id: BudgetAccountId(`budget-${residentId}`), owner: { kind: 'resident' as const, ref: residentId },
  daily: 1_000_000, monthly: 10_000_000, breakerRate: 1_000_000, ...limits,
})

describe('unusable input keeps the gate', () => {
  it('refuses only the resident whose charter limit cannot become an account', async () => {
    const host = await boot()
    const { ctx } = host
    const huge = await ctx.residents.provision(
      provisionRequest('Huge', { charter: charterDraft({ budget: { dailyCostLimitUsd: 1e12 } }) }), approval)
    const fine = await ctx.residents.provision(provisionRequest('Fine'), approval)
    const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    await mount(host, terms)
    await expect(ctx.residents.openThread(fine.id, TopicKey('main'))).resolves.toBeDefined()
    await expect(ctx.residents.openThread(huge.id, TopicKey('main'))).rejects.toMatchObject({ code: 'admission-denied' })
    await vi.waitFor(() => { expect(errors.mock.calls.flat().join('\n')).toContain(huge.id) })
    errors.mockRestore()
  })

  it.each([
    [{ residentBackfill: null }, 'residentBackfill` is empty'],
    [{ residentBackfill: { dailyCostLimitUsd: 5, monthlyDay: 1 } }, 'residentBackfill.monthlyDay'],
    [{ residentBackfil: { dailyCostLimitUsd: 5 } }, '"residentBackfil"'],
  ])('rejects %j at load', async (raw, message) => {
    const host = await boot()
    await expect(mount(host, raw as ConfigInput).then(() => 'loaded')).rejects.toThrow(message)
  })

  it('stores one account per owner when calls overlap', async () => {
    const h = await openLedger()
    const owner = ResidentId('resident')
    const results = await Promise.allSettled([
      h.service.createAccount(account(owner)),
      h.service.createAccount({ ...account(owner), id: BudgetAccountId('second') }),
    ])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect([...h.accounts.table('accounts').entries()]).toHaveLength(1)
    await h.ctx.fiber.dispose()
  })

  it('returns the one backfilled account to overlapping callers, and reports a taken id', async () => {
    const host = await boot()
    await mount(host, terms)
    const resident = { id: ResidentId('resident'), charter: { ...charterDraft(), residentId: ResidentId('resident'), revision: 1 } }
    const [first, second] = await Promise.all([
      host.ctx.budget.ensureResidentAccount(resident), host.ctx.budget.ensureResidentAccount(resident),
    ])
    expect(first).toEqual(second)
    await host.ctx.budget.createAccount({
      ...account(ResidentId('other')), owner: { kind: 'global', ref: 'squatter' },
    })
    await expect(host.ctx.budget.ensureResidentAccount({ ...resident, id: ResidentId('other') }))
      .rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_EXISTS' })
  })
})

describe('recorded spend', () => {
  async function spending(limits: Parameters<typeof account>[1]) {
    const host = await boot()
    const { ctx } = host
    await mount(host)
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.budget.createAccount(account(id, limits))
    const agent = await ctx.residents.openThread(id, TopicKey('main'))
    const child = (await ctx.agents.create({
      sessionId: SessionId('child'), meta: { parentSession: agent.id }, agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    return { ctx, id, agent, child }
  }

  it('charges a subagent turn to the resident account under the subagent Session', async () => {
    const h = await spending({})
    appendUsageTurn(h.child.session, { inputTokens: 10, outputTokens: 5, costUsd: 0.25 })
    await h.ctx.budget.drain()
    await vi.waitFor(() => {
      expect(h.ctx.budget.entries(account(h.id).id)).toMatchObject([{ sessionId: h.child.id, costMicros: 250_000 }])
    })
  })

  it.each([
    ['daily limit', { daily: 100_000 }],
    ['monthly limit', { monthly: 100_000 }],
    ['breaker', { breakerRate: 100_000 }],
  ])('refuses new spending past the %s', async (label, limits) => {
    const h = await spending(limits)
    appendUsageTurn(h.agent.session, { inputTokens: 10, outputTokens: 5, costUsd: 0.25 })
    await h.ctx.budget.drain()
    const reason = label === 'breaker' ? 'tripped spending-rate breaker' : label
    await vi.waitFor(() => { expect(h.ctx.budget.admissionRefusal(h.id)).toContain(reason) })
    const exceeded = expect.objectContaining({ code: 'BUDGET_LIMIT_EXCEEDED' }) as Error
    expect(() => { h.ctx.budget.assertAdmissible(account(h.id).id) }).toThrow(exceeded)
    expect(() => h.ctx.llm.stream(request(h.child.id))).toThrow(exceeded)
    await expect(h.ctx.residents.openThread(h.id, TopicKey('feature/a'))).rejects.toMatchObject({ code: 'admission-denied' })
    if (label === 'breaker') {
      await h.ctx.budget.reset(account(h.id).id, 'owner', h.agent.id)
      expect(h.ctx.budget.admissionRefusal(h.id)).toBeUndefined()
    }
  })

  it('admits spend that equals a limit', async () => {
    const h = await spending({ daily: 250_000, monthly: 250_000, breakerRate: 250_000 })
    appendUsageTurn(h.agent.session, { inputTokens: 10, outputTokens: 5, costUsd: 0.25 })
    await h.ctx.budget.drain()
    await vi.waitFor(() => { expect(h.ctx.budget.entries(account(h.id).id)).toHaveLength(1) })
    expect(h.ctx.budget.admissionRefusal(h.id)).toBeUndefined()
  })

  it('reports a turn whose parent chain cannot be read', async () => {
    const h = await openLedger()
    const header = { ...Session.create(SessionId('orphan')).header, parentSession: SessionId('gone') }
    const orphan = Session.create(header.id, undefined, header)
    await h.service.observe(orphan, orphan.append('turn/start', { turn: 1 }))
    expect(h.errors).toEqual([expect.stringContaining('cannot be attributed')])
    await h.ctx.fiber.dispose()
  })
})

describe('gates around the budget entry', () => {
  it('refuses a stored unbound child Session that is not live and has no initiator', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const { id } = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const parent = await first.ctx.residents.openThread(id, TopicKey('main'))
    const child = (await first.ctx.agents.create({
      sessionId: SessionId('stored-child'), meta: { parentSession: parent.id },
      agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    child.session.append('turn/start', { turn: 1 })
    await first.ctx.sessionPersistence.flush()
    await first.ctx.fiber.dispose()
    const second = await boot(disk)
    vi.spyOn(second.ctx.logger, 'error').mockImplementation(() => {})
    await mount(second)
    await expect(drain(second.ctx.llm.stream(request(SessionId('stored-child')))))
      .rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_REQUIRED' })
  })

  it('keeps residents refused before the budget plugin loads and after it unloads', async () => {
    const host = await boot(undefined, { config: { requireBudgetAdmission: true } })
    const { ctx } = host
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const open = () => ctx.residents.openThread(id, TopicKey('main'))
    await expect(open()).rejects.toMatchObject({ reason: 'Required budget admission is not available.' })
    const fiber = await mount(host, terms)
    const agent = await open()
    await fiber.dispose()
    await expect(open()).rejects.toMatchObject({ reason: 'Required budget admission is not available.' })
    expect(() => ctx.llm.stream(request(agent.id))).toThrow(/Required budget admission/)
  })
})
