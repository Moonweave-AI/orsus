/** A resident without an open account is refused at thread, Session, duty, step, and model-request admission. */
import { describe, expect, it, vi } from 'vitest'
import { agentEvents } from '@moonweaveai/cantilune-agent'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import { SessionId } from '@moonweaveai/cantilune-session'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import type { GenerateOptions } from '@moonweaveai/cantilune-llm'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, type Disk } from '../../resident/tests/threads-fixtures.ts'
import { BudgetAccountId, Config, createBudgetPlugin, type ConfigInput } from '../src/index.ts'

const request = (sessionId?: SessionId): GenerateOptions =>
  ({ provider: 'mock', model: 'mock', messages: [], ...(sessionId === undefined ? {} : { sessionId }) })

async function boot(disk?: Disk) {
  const host = await bootHost(disk ?? await makeDisk())
  if (host.ctx.get('sessionProjections') === undefined) await host.ctx.plugin(SessionProjectionRegistry)
  if (host.ctx.get('tokenMeter') === undefined) await host.ctx.plugin(TokenMeter)
  return host
}

async function mount(host: Awaited<ReturnType<typeof boot>>, config: ConfigInput = {}) {
  return await host.ctx.plugin(createBudgetPlugin({ clock: systemClock }), Config(config))
}

const account = (residentId: ResidentId) => ({
  id: BudgetAccountId(`manual-${residentId}`), owner: { kind: 'resident' as const, ref: residentId },
  daily: 100, monthly: 1000, breakerRate: 50,
})

describe('resident budget admission', () => {
  it('refuses thread opens and live Session use until the resident has an open account', async () => {
    const host = await boot()
    const { ctx } = host
    const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    await mount(host)
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await expect(ctx.residents.openThread(id, TopicKey('main')))
      .rejects.toMatchObject({ code: 'admission-denied', reason: expect.stringContaining('no budget account') as string })
    await ctx.budget.createAccount(account(id))
    const agent = await ctx.residents.openThread(id, TopicKey('main'))
    await ctx.budget.closeAccount(account(id).id)
    expect(() => { ctx.sessions.assertUse(agent.id, 'fork') }).toThrow(/is closed/)
    await expect(ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toMatchObject({ code: 'admission-denied' })
    await ctx.budget.reopenAccount(account(id).id)
    expect(() => { ctx.sessions.assertUse(agent.id, 'fork') }).not.toThrow()
    errors.mockRestore()
  })

  it('also requires the accounts a resident turn is attributed to, where they exist', async () => {
    const host = await boot()
    const { ctx } = host
    await mount(host)
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.budget.createAccount(account(id))
    const agent = await ctx.residents.openThread(id, TopicKey('main'))
    const circle = { kind: 'circle' as const, ref: 'circle' }
    const unregister = ctx.budget.registerAttribution({ circleOf: () => circle.ref, projectOf: () => 'unfunded' })
    const step = () => agentEvents(ctx, agent).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: new AbortController().signal,
    }, async () => ({ kind: 'enter' as const, messages: [] }))
    await expect(step()).resolves.toMatchObject({ kind: 'enter' })
    await ctx.budget.createAccount({ ...account(id), id: BudgetAccountId('circle-account'), owner: circle })
    await ctx.budget.closeAccount(BudgetAccountId('circle-account'))
    await expect(step()).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_CLOSED' })
    unregister()
  })

  it('refuses model requests and steps of a resident thread and of its descendants', async () => {
    const host = await boot()
    const { ctx } = host
    await mount(host)
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.budget.createAccount(account(id))
    const agent = await ctx.residents.openThread(id, TopicKey('main'))
    const child = (await ctx.agents.create({
      sessionId: SessionId('child'), meta: { parentSession: agent.id }, agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const ordinary = (await ctx.agents.create({
      sessionId: SessionId('ordinary'), agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const step = (subject: typeof agent) => agentEvents(ctx, subject).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: new AbortController().signal,
    }, async () => ({ kind: 'enter' as const, messages: [] }))
    // Remove the account by closing it; a Session already running must not spend.
    await ctx.budget.closeAccount(account(id).id)
    const closed = expect.objectContaining({ code: 'BUDGET_ACCOUNT_CLOSED' }) as Error
    expect(() => ctx.llm.stream(request(agent.id))).toThrow(closed)
    expect(() => ctx.llm.stream(request(child.id))).toThrow(closed)
    expect(() => ctx.agents.withInitiator(child, () => ctx.llm.stream(request()))).toThrow(closed)
    expect(() => ctx.agents.withInitiator(agent, () => ctx.llm.stream(request(ordinary.id)))).toThrow(closed)
    await expect(step(child)).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_CLOSED' })
    expect(() => ctx.llm.stream(request(ordinary.id))).not.toThrow()
    expect(() => ctx.llm.stream(request())).not.toThrow()
    await expect(step(ordinary)).resolves.toEqual({ kind: 'enter', messages: [] })
  })

  it('refuses a model request stamped with a stored resident Session that is not live', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const { id } = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const { id: sessionId } = await first.ctx.residents.openThread(id, TopicKey('main'))
    await first.ctx.fiber.dispose()
    const second = await boot(disk)
    vi.spyOn(second.ctx.logger, 'error').mockImplementation(() => {})
    await mount(second)
    expect(() => second.ctx.llm.stream(request(sessionId)))
      .toThrow(expect.objectContaining({ code: 'BUDGET_ACCOUNT_REQUIRED' }))
  })

  it('drops duty delivery for a resident without an account', async () => {
    const host = await boot()
    const { ctx } = host
    const checks: { deny(residentId: ResidentId): string | undefined }[] = []
    const removed = vi.fn()
    ctx.provide('duties', { registerLifecycleAdmission: (check: (typeof checks)[number]) => {
      checks.push(check)
      return removed
    } } as never)
    const fiber = await mount(host)
    expect(checks[0]?.deny(ResidentId('nobody'))).toContain('no budget account')
    await ctx.budget.createAccount(account(ResidentId('nobody')))
    expect(checks[0]?.deny(ResidentId('nobody'))).toBeUndefined()
    await fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
    expect(checks[0]?.deny(ResidentId('nobody'))).toBe('Budget service is closed.')
  })
})

describe('resident account backfill', () => {
  const terms = { residentBackfill: { dailyCostLimitUsd: 4 } }

  it('creates missing accounts once, preferring the charter daily limit and keeping stored accounts', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const capped = (await first.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 2 } }) }), approval)).id
    const uncapped = (await first.ctx.residents.provision(
      provisionRequest('Bob', { charter: charterDraft({ budget: {} }) }), approval)).id
    const existing = (await first.ctx.residents.provision(provisionRequest('Cy'), approval)).id
    const retired = (await first.ctx.residents.provision(provisionRequest('Dee'), approval)).id
    await first.ctx.residents.archive(retired, { ...approval, requestId: 'retire' })
    const before = await mount(first)
    await first.ctx.budget.createAccount(account(existing))
    await before.dispose()
    await mount(first, terms)
    const owned = (residentId: ResidentId) => first.ctx.budget.accountFor({ kind: 'resident', ref: residentId })
    expect(owned(capped)).toEqual({ id: `budget-${capped}`, owner: { kind: 'resident', ref: capped },
      daily: 2_000_000, monthly: 60_000_000, breakerRate: 1_000_000 })
    expect(owned(uncapped)).toMatchObject({ daily: 4_000_000 })
    expect(owned(existing)).toMatchObject({ id: `manual-${existing}`, daily: 100 })
    expect(owned(retired)).toBeUndefined()
    await first.ctx.budget.closeAccount(owned(capped)!.id)
    await first.ctx.fiber.dispose()
    const second = await boot(disk)
    await mount(second, terms)
    expect(second.ctx.budget.accountFor({ kind: 'resident', ref: capped })).toMatchObject({ closed: true })
    await expect(second.ctx.residents.openThread(uncapped, TopicKey('main'))).resolves.toBeDefined()
  })

  it('creates nothing without terms and reports every refused resident', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    const { id } = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const errors = vi.spyOn(first.ctx.logger, 'error').mockImplementation(() => {})
    const fiber = await mount(first)
    await expect(first.ctx.budget.ensureResidentAccount({ id, charter: first.ctx.residents.get(id)!.charter }))
      .resolves.toBeUndefined()
    expect(first.ctx.budget.accountFor({ kind: 'resident', ref: id })).toBeUndefined()
    expect(first.ctx.budget.admissionRefusal(id)).toContain('residentBackfill')
    await vi.waitFor(() => { expect(errors).toHaveBeenCalledWith(expect.stringContaining(id) as string) })
    await fiber.dispose()
    errors.mockRestore()
  })

  it('rejects incomplete or unusable terms', () => {
    expect(Config(terms).residentBackfill).toEqual({ dailyCostLimitUsd: 4, monthlyDays: 30, breakerDailyFraction: 0.5 })
    expect(() => Config({ residentBackfill: {} as never })).toThrow()
    expect(() => Config({ residentBackfill: { dailyCostLimitUsd: 0 } })).toThrow()
    expect(() => Config({ residentBackfill: { dailyCostLimitUsd: 1, monthlyDays: 1.5 } })).toThrow()
    expect(() => Config({ residentBackfill: { dailyCostLimitUsd: 1, breakerDailyFraction: 2 } })).toThrow()
  })
})
