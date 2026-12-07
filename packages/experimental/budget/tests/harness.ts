/**
 * Shared ledger setup for budget tests.
 * @module
 */

import { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { createMessage, type TokenUsage } from '@moonweaveai/cantilune-llm'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import SessionStore, { type Session, type SessionId } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import {
  Config, createBudgetPlugin, BudgetServiceImpl, budgetAccountDomainSpec, budgetEntryDomainSpec,
} from '../src/index.ts'
import type { UsageTotals } from '../src/usage.ts'

/** Mutable clock and log for a directly constructed ledger. */
export interface OpenLedger {
  readonly ctx: Context
  readonly accounts: Domain<typeof budgetAccountDomainSpec>
  readonly entries: Domain<typeof budgetEntryDomainSpec>
  readonly service: BudgetServiceImpl
  readonly bindings: Map<string, ResidentId>
  readonly errors: string[]
  /** Milliseconds returned by the service clock. Tests assign this. */
  clockMs: number
  /** Totals returned by the next projection read. Tests assign this; `undefined` means the projection is absent. */
  totals: UsageTotals | undefined
}

/**
 * Open both budget domains and a service without the Cordis plugin.
 * @param minutes - breaker window.
 * @returns the service and the knobs tests change.
 */
export async function openLedger(minutes = 15): Promise<OpenLedger> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
  const entries = await ctx.storageDomain.open(budgetEntryDomainSpec)
  const bindings = new Map<string, ResidentId>()
  const errors: string[] = []
  const state = {
    clockMs: 0,
    totals: zeroTotals(),
  }
  const service = new BudgetServiceImpl(ctx, accounts, entries, {
    boundResidentId: (session: SessionId) => bindings.get(session),
  }, {
    clock: { now: () => new Date(state.clockMs) },
    breakerWindowMinutes: minutes,
    totalsOf: () => state.totals,
    log: { error: (message) => { errors.push(message) } },
  })
  return {
    ctx,
    service,
    accounts,
    entries,
    bindings,
    errors,
    get clockMs() { return state.clockMs },
    set clockMs(value: number) { state.clockMs = value },
    get totals() { return state.totals },
    set totals(value: UsageTotals) { state.totals = value },
  }
}

/** Zero provider-token totals. */
export function zeroTotals(): UsageTotals {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

/** A mounted budget plugin with sessions and the token meter. */
export interface MountedBudget {
  readonly ctx: Context
  readonly bindings: Map<string, ResidentId>
}

/**
 * Load storage, sessions, the token meter, and the budget plugin.
 * @param minutes - breaker window passed through the loader schema.
 * @param loopDependencies - include production AgentLoop prerequisites when true; otherwise mount sessions and projections only.
 * @returns the context and the session-to-resident map.
 */
export async function mountBudget(minutes = 15, loopDependencies = false): Promise<MountedBudget> {
  const ctx = new Context()
  const bindings = new Map<string, ResidentId>()
  await mountMemoryStorageDomain(ctx)
  if (loopDependencies) await mountAgentLoopTestDependencies(ctx)
  else {
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
  }
  await ctx.plugin(TokenMeter)
  await ctx.plugin({
    name: 'test-resident-bindings',
    apply(inner: Context) {
      inner.provide('residentBindings', {
        boundResidentId: (session: SessionId) => bindings.get(session),
      })
    },
  })
  await ctx.plugin(createBudgetPlugin({ clock: systemClock }), Config({ breakerWindowMinutes: minutes }))
  return { ctx, bindings }
}

/**
 * Append one completed turn that reports provider usage.
 * @param session - resident session.
 * @param usage - provider usage, including `costUsd` when the turn has a fee.
 * @param turn - turn number.
 */
export function appendUsageTurn(session: Session, usage: TokenUsage, turn = 1): void {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  session.append('assistant/message', {
    turn,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [],
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }),
    stream: [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }],
    usage,
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

/**
 * Stop a test context and its open domains.
 * @param ctx - context returned by a harness.
 */
export async function stop(ctx: Context): Promise<void> {
  await ctx.fiber.dispose()
}
