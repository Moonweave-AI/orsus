/** An approved charter daily cost limit is the limit the resident account enforces, without erasing recorded spend. */
import { describe, expect, it, vi } from 'vitest'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { TopicKey, type BudgetPolicy, type ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, type Disk } from '../../resident/tests/threads-fixtures.ts'
import { BudgetAccountId, Config, budgetAccountDomainSpec, createBudgetPlugin, type ConfigInput } from '../src/index.ts'
import { appendUsageTurn, openLedger } from './harness.ts'

const terms: ConfigInput = { residentBackfill: { dailyCostLimitUsd: 5 } }
const accountId = (residentId: ResidentId) => BudgetAccountId(`budget-${residentId}`)
const limits = (usd: number, days = 30, fraction = 0.5) =>
  ({ daily: usd * 1_000_000, monthly: usd * 1_000_000 * days, breakerRate: usd * 1_000_000 * fraction })

async function boot(disk?: Disk) {
  const host = await bootHost(disk ?? await makeDisk())
  if (host.ctx.get('sessionProjections') === undefined) await host.ctx.plugin(SessionProjectionRegistry)
  if (host.ctx.get('tokenMeter') === undefined) await host.ctx.plugin(TokenMeter)
  return host
}
type Host = Awaited<ReturnType<typeof boot>>
const mount = async (host: Host, config: ConfigInput = terms) =>
  await host.ctx.plugin(createBudgetPlugin({ clock: systemClock }), Config(config))

async function hired(budget: BudgetPolicy, config: ConfigInput = terms) {
  const disk = await makeDisk()
  const host = await boot(disk)
  const resident = await host.ctx.residents.provision(
    provisionRequest('Ada', { charter: charterDraft({ budget }) }), approval)
  const fiber = await mount(host, config)
  await vi.waitFor(() => { expect(host.ctx.budget.getAccount(accountId(resident.id))).toBeDefined() })
  return { disk, host, ctx: host.ctx, fiber, resident, id: accountId(resident.id) }
}
type Hired = Awaited<ReturnType<typeof hired>>

async function spend(h: Hired, costUsd: number): Promise<Agent> {
  const agent = await h.ctx.residents.openThread(h.resident.id, TopicKey('main'))
  appendUsageTurn(agent.session, { inputTokens: 10, outputTokens: 5, costUsd })
  await h.ctx.budget.drain()
  await vi.waitFor(() => { expect(h.ctx.budget.entries(h.id)).toHaveLength(1) })
  return agent
}

const setLimit = (h: Hired, resident: ResidentView, dailyCostLimitUsd: number | undefined) =>
  h.ctx.residents.amendCharter(resident.id,
    { budget: dailyCostLimitUsd === undefined ? {} : { dailyCostLimitUsd } }, resident.charterRevision, approval)

const openAccounts = (host: Host) => host.ctx.storageDomain.open(budgetAccountDomainSpec)

/** The account row as stored, read after the ledger and its Host stop. */
async function storedAccount(h: Hired) {
  await h.fiber.dispose()
  const domain = await h.ctx.storageDomain.open(budgetAccountDomainSpec)
  const row = domain.table('accounts').get(h.id)
  await domain.close()
  return row
}

describe('approved charter limit changes', () => {
  it('admits a refused resident after the limit is raised, keeping recorded spend and adding no reset', async () => {
    const h = await hired({ dailyCostLimitUsd: 5 })
    await spend(h, 6)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toContain('daily limit')
    await setLimit(h, h.resident, 20)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toBeUndefined()
    expect(h.ctx.budget.getAccount(h.id)).toMatchObject(limits(20))
    expect(h.ctx.budget.entries(h.id)).toMatchObject([{ reason: 'model-usage', costMicros: 6_000_000 }])
    expect(await storedAccount(h)).toMatchObject(limits(20))
  })

  it('enforces a lowered limit as soon as the change resolves, and stores it', async () => {
    const h = await hired({ dailyCostLimitUsd: 5 })
    const agent = await spend(h, 2)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toBeUndefined()
    await setLimit(h, h.resident, 1)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toContain('daily limit')
    expect(() => h.ctx.llm.stream({ provider: 'mock', model: 'mock', messages: [], sessionId: agent.id }))
      .toThrow(expect.objectContaining({ code: 'BUDGET_LIMIT_EXCEEDED' }) as Error)
    expect(await storedAccount(h)).toMatchObject(limits(1))
  })

  it('derives monthly and breaker limits from the configured backfill terms', async () => {
    const config: ConfigInput = { residentBackfill: { dailyCostLimitUsd: 5, monthlyDays: 10, breakerDailyFraction: 0.25 } }
    const h = await hired({ dailyCostLimitUsd: 5 }, config)
    await setLimit(h, h.resident, 8)
    expect(h.ctx.budget.accountFor({ kind: 'resident', ref: h.resident.id })).toMatchObject(limits(8, 10, 0.25))
  })

  it('uses 30 days and 0.5 without backfill terms, for an account created by hand', async () => {
    const disk = await makeDisk()
    const host = await boot(disk)
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 3 } }) }), approval)
    vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => {})
    await mount(host, {})
    await host.ctx.budget.createAccount(
      { id: accountId(resident.id), owner: { kind: 'resident', ref: resident.id }, ...limits(99) })
    expect(host.ctx.budget.getAccount(accountId(resident.id))).toMatchObject(limits(3))
  })

  it('applies at load a change made while the ledger was not running', async () => {
    const h = await hired({ dailyCostLimitUsd: 5 })
    await spend(h, 6)
    await h.fiber.dispose()
    await setLimit(h, h.resident, 20)
    await h.ctx.fiber.dispose()
    const second = await boot(h.disk)
    const fiber = await mount(second)
    await vi.waitFor(() => { expect(second.ctx.budget.admissionRefusal(h.resident.id)).toBeUndefined() })
    expect(second.ctx.budget.entries(h.id)).toHaveLength(1)
    expect(await storedAccount({ ...h, ctx: second.ctx, fiber })).toMatchObject(limits(20))
  })

  it('keeps hand-set monthly and breaker limits while the daily limit matches, and all limits once the charter names none', async () => {
    const disk = await makeDisk()
    const host = await boot(disk)
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 5 } }) }), approval)
    vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => {})
    await mount(host, {})
    const own = { daily: 5_000_000, monthly: 7_000_000, breakerRate: 1_000_000 }
    await host.ctx.budget.createAccount({ id: accountId(resident.id), owner: { kind: 'resident', ref: resident.id }, ...own })
    expect(host.ctx.budget.getAccount(accountId(resident.id))).toMatchObject(own)
    await host.ctx.residents.amendCharter(resident.id, { budget: {} }, 1, approval)
    expect(host.ctx.budget.getAccount(accountId(resident.id))).toMatchObject(own)
  })

  it('never raises a stricter monthly limit or breaker rate when the daily limit changes', async () => {
    const disk = await makeDisk()
    const host = await boot(disk)
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 5 } }) }), approval)
    vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => {})
    const fiber = await mount(host, {})
    const id = accountId(resident.id)
    const own = { daily: 5_000_000, monthly: 7_000_000, breakerRate: 1_000_000 }
    await host.ctx.budget.createAccount({ id, owner: { kind: 'resident', ref: resident.id }, ...own })
    const raised = await host.ctx.residents.amendCharter(resident.id, { budget: { dailyCostLimitUsd: 20 } }, 1, approval)
    expect(host.ctx.budget.getAccount(id)).toMatchObject({ daily: 20_000_000, monthly: 7_000_000, breakerRate: 1_000_000 })
    const lowered = await setLimit({ ctx: host.ctx } as Hired, raised, 0.1)
    expect(host.ctx.budget.getAccount(id)).toMatchObject(limits(0.1))
    await setLimit({ ctx: host.ctx } as Hired, lowered, 40)
    await host.ctx.budget.drain()
    const expected = { daily: 40_000_000, monthly: 7_000_000, breakerRate: 1_000_000 }
    expect(host.ctx.budget.getAccount(id)).toMatchObject(expected)
    expect(await storedAccount({ ctx: host.ctx, fiber, id } as Hired)).toMatchObject(expected)
  })

  it('keeps an approved lower limit after its write fails and a later change removes it, across a restart', async () => {
    const disk = await makeDisk()
    const host = await boot(disk)
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 5 } }) }), approval)
    const opened = vi.spyOn(host.ctx.storageDomain, 'open')
    const fiber = await mount(host)
    const accounts = await opened.mock.results[0]?.value as Awaited<ReturnType<typeof openAccounts>>
    const h: Hired = { disk, host, ctx: host.ctx, fiber, resident, id: accountId(resident.id) }
    await vi.waitFor(() => { expect(h.ctx.budget.getAccount(h.id)).toBeDefined() })
    await h.ctx.budget.drain()
    vi.spyOn(h.ctx.logger, 'error').mockImplementation(() => {})
    const write = vi.spyOn(accounts, 'transaction').mockRejectedValue(new Error('disk full'))
    const lowered = await setLimit(h, h.resident, 1)
    await setLimit(h, lowered, undefined)
    await h.ctx.budget.drain()
    expect(h.ctx.budget.getAccount(h.id)).toMatchObject(limits(1))
    write.mockRestore()
    await h.fiber.dispose()
    await h.ctx.fiber.dispose()
    const second = await boot(disk)
    const again = await mount(second)
    await vi.waitFor(() => { expect(second.ctx.budget.getAccount(h.id)).toMatchObject(limits(1)) })
    await second.ctx.budget.drain()
    expect(await storedAccount({ ...h, ctx: second.ctx, fiber: again })).toMatchObject(limits(1))
  })

  it('refuses a resident whose new limit cannot be enforced, and admits again after a usable one', async () => {
    const h = await hired({ dailyCostLimitUsd: 5 })
    const huge = await setLimit(h, h.resident, 1e12)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toContain('charter daily cost limit cannot be enforced')
    expect(() => { h.ctx.budget.assertAdmissible(h.id) })
      .toThrow(expect.objectContaining({ code: 'BUDGET_INPUT_INVALID' }) as Error)
    await setLimit(h, huge, 6)
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toBeUndefined()
  })

  it('writes nothing once the ledger has stopped', async () => {
    const h = await openLedger()
    const write = vi.spyOn(h.accounts, 'transaction')
    h.service.close()
    await h.service.storeCharterLimits(ResidentId('resident'))
    expect(write).not.toHaveBeenCalled()
    await h.ctx.fiber.dispose()
  })

  it('still enforces and reports a change that cannot be stored', async () => {
    const disk = await makeDisk()
    const host = await boot(disk)
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ budget: { dailyCostLimitUsd: 5 } }) }), approval)
    const opened = vi.spyOn(host.ctx.storageDomain, 'open')
    const fiber = await mount(host)
    const accounts = await opened.mock.results[0]?.value as Awaited<ReturnType<typeof openAccounts>>
    const h: Hired = { disk, host, ctx: host.ctx, fiber, resident, id: accountId(resident.id) }
    await vi.waitFor(() => { expect(h.ctx.budget.getAccount(h.id)).toBeDefined() })
    await spend(h, 2)
    const errors = vi.spyOn(h.ctx.logger, 'error').mockImplementation(() => {})
    const write = vi.spyOn(accounts, 'transaction').mockRejectedValueOnce(new Error('disk full'))
    await setLimit(h, h.resident, 1)
    await h.ctx.budget.drain()
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toContain('daily limit')
    await vi.waitFor(() => { expect(errors.mock.calls.flat().join('\n')).toContain('could not be stored') })
    write.mockRestore()
  })

  it('changes nothing for an unapproved change or an unapplied proposal by the resident', async () => {
    const h = await hired({ dailyCostLimitUsd: 5 })
    const agent = await spend(h, 6)
    await expect(h.ctx.residents.amendCharter(h.resident.id, { budget: { dailyCostLimitUsd: 20 } }, 1))
      .rejects.toMatchObject({ code: 'approval-required' })
    await h.ctx.residentCharters.proposeCharter(
      agent.id, { baseRevision: 1, patch: { budget: { dailyCostLimitUsd: 20 } }, reason: 'more budget' })
    expect(h.ctx.budget.getAccount(h.id)).toMatchObject(limits(5))
    expect(h.ctx.budget.admissionRefusal(h.resident.id)).toContain('daily limit')
  })
})
