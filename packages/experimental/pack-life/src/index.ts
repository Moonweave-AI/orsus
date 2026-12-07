/**
 * Daily-life pack: a Bills and Subscriptions ledger in a Space database with statement and receipt parsers and
 * heartbeat checks, commerce staging that stops at the cart, the `commerce_checkout` handoff to the owner, and the
 * commerce guard that refuses a click that would complete a purchase.
 * @module @moonweaveai/cantilune-experimental-pack-life
 */

import type { Context } from '@moonweaveai/cordis'
import { PROFILE_POLICY } from '@moonweaveai/cantilune-experimental-browser-use-env'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-heartbeat'
import type {} from '@moonweaveai/cantilune-skill'
import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { createCheckoutTool, CHECKOUT_TOOL_NAME, registerCheckoutGate } from './commerce/checkout.ts'
import { PURCHASE_CONFIRM_CLASSES } from './commerce/controls.ts'
import { CommerceGuard, type CommerceGuardService } from './commerce/guard.ts'
import { assertNoStoredPayment } from './commerce/policy.ts'
import { COMMERCE_STAGING_SKILL, loadBundledSkill } from './commerce/skill.ts'
import { Config, resolveConfig } from './config.ts'
import { LedgerServiceImpl, type LedgerService } from './ledger/service.ts'
import { SpaceLedgerStore } from './ledger/store.ts'
import { createImportTool, createReviewTool, LEDGER_IMPORT_TOOL, LEDGER_REVIEW_TOOL } from './ledger/tools.ts'
import { PackLifeServiceImpl, type PackLifeService } from './templates/service.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './money.ts'
export * from './ledger/types.ts'
export * from './ledger/parse.ts'
export * from './ledger/checks.ts'
export * from './ledger/store.ts'
export * from './ledger/service.ts'
export { LEDGER_IMPORT_TOOL, LEDGER_REVIEW_TOOL, parseFindingRef } from './ledger/tools.ts'
export * from './commerce/controls.ts'
export * from './commerce/guard.ts'
export * from './commerce/policy.ts'
export { CHECKOUT_TOOL_NAME, approvalText, resolveCheckout, type CheckoutSpec } from './commerce/checkout.ts'
export { COMMERCE_STAGING_SKILL } from './commerce/skill.ts'
export * from './templates/types.ts'
export * from './templates/validate.ts'
export * from './templates/roles.ts'
export * from './templates/duties.ts'
export * from './templates/service.ts'
export * from './trial/types.ts'
export * from './trial/runner.ts'
export * from './market.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Bills and Subscriptions ledger: imports, findings, and the heartbeat agenda provider. */
    billsLedger: LedgerService
    /** Commerce guard: control probes and the refusal of purchase and confirmation clicks. */
    commerceGuard: CommerceGuardService
    /** Daily-life template catalog, charter/duty builders, and 14-day simulated trial runner. */
    packLife: PackLifeService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'life'

/** Cordis plugin name. */
export const name = 'pack-life'

/** Services the ledger and the guard need. */
export const inject = ['tools', 'residents', 'workspaceDomain']

const PLUGIN = '@moonweaveai/cantilune-experimental-pack-life'

/** Where the bundled commerce staging skill lives, relative to both `src/` and the built `lib/`. */
const SKILL_FILE = new URL('../skills/commerce-staging/SKILL.md', import.meta.url)

/**
 * Format a moment as the calendar day of a time zone.
 * @param now - the moment.
 * @param timeZone - IANA time zone.
 * @returns `YYYY-MM-DD`.
 */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/**
 * Mount the ledger, the guard, and their tools; register the heartbeat agenda, the autonomy classifier, and the
 * staging skill when those services are mounted.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws PackLifeError `PACK_LIFE_CONFIG` for an invalid configuration and `COMMERCE_PAYMENT_POLICY` when the browser
 *   profile policy no longer disables payment features, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveConfig(config)
  assertNoStoredPayment(PROFILE_POLICY)
  const store = new SpaceLedgerStore(ctx.workspaceDomain, settings.databaseTitle)
  const ledger = new LedgerServiceImpl(store, settings, (message) => { ctx.logger.warn(message) })
  const guard = new CommerceGuard(settings, (message, error) => { ctx.logger.warn(message, { error }) })
  const packLife = new PackLifeServiceImpl(settings, guard)
  const zoneOf = (resident: ResidentId): string => ctx.get('heartbeat')?.spec(resident)?.timeZone ?? settings.timeZone
  const todayOf = (resident: ResidentId, now: Date): string => localDay(now, zoneOf(resident))
  const actorOf = (resident: ResidentId): WorkspaceActor | undefined => {
    const spaceId = ctx.residents.get(resident)?.charter.personaPage.spaceId
    return spaceId === undefined ? undefined : { kind: 'agent', id: resident, spaceId }
  }
  ctx.effect(function* () {
    yield ctx.provide('billsLedger', ledger)
    yield ctx.provide('commerceGuard', guard)
    yield ctx.provide('packLife', packLife)
    if (typeof ctx.residents.registerRoleTitles === 'function') {
      yield ctx.residents.registerRoleTitles((residentId) => {
        const role = ctx.residents.get(residentId)?.charter.role
        if (role === undefined) return undefined
        const template = packLife.role(role.roleId ?? role.title)
        return template === undefined ? undefined : [template.title]
      })
    }
    const importTool = createImportTool(ctx, ledger)
    const reviewTool = createReviewTool(ctx, ledger, (actor, now) => localDay(now, actor.kind === 'agent' ? zoneOf(ResidentId(actor.id)) : settings.timeZone))
    const checkoutTool = createCheckoutTool(guard, settings)
    for (const tool of [importTool, reviewTool, checkoutTool]) {
      yield ctx.tools.register(tool)
      yield ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
    }
    yield ctx.on('tools/pre-execute', async (exec, next) => (await guard.decide(exec)) ?? next())
    yield registerCheckoutGate(ctx, settings)
  }, 'pack-life.services')
  ctx.inject(['heartbeat'], (scope) => {
    scope.effect(() => scope.heartbeat.registerAgenda('check', ledger.agenda(actorOf, todayOf)), 'pack-life.agenda')
  })
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      if (call.toolName === CHECKOUT_TOOL_NAME) return { kind: 'class', actionClass: 'commerce-stage' }
      if (call.toolName === LEDGER_IMPORT_TOOL) return { kind: 'class', actionClass: 'write-domain' }
      if (call.toolName === LEDGER_REVIEW_TOOL) return { kind: 'class', actionClass: isAcknowledge(call.input) ? 'write-domain' : 'read' }
      const control = guard.classifyCall(call.toolName, call.input)
      if (control === undefined) return undefined
      if (PURCHASE_CONFIRM_CLASSES.has(control)) return { kind: 'class', actionClass: 'purchase-confirm' }
      return control === 'other' ? undefined : { kind: 'class', actionClass: 'commerce-stage' }
    }), 'pack-life.classifier')
  })
  ctx.inject(['skills'], (scope) => {
    scope.effect(() => scope.skills.register(loadBundledSkill(SKILL_FILE)), `pack-life.skill.${COMMERCE_STAGING_SKILL}`)
  })
}

function isAcknowledge(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'action' in input && input.action === 'acknowledge'
}
