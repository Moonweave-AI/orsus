/**
 * Organization registry for circles, roles, assignments, and integrative decisions.
 * Provided as `ctx.org`.
 * @module @moonweaveai/orsus-experimental-org
 */

import { organizationOwner } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-storage-domain'
import { OrgInvalid } from './errors.ts'
import {
  assignmentDomainSpec, circleDomainSpec, decisionRecordDomainSpec, roleDomainMigration, roleDomainSpec,
} from './schema.ts'
import { OrgRegistry } from './service.ts'
import type { OrgDomains } from './service.ts'
import type { OrgService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './decisions.ts'
export { OrgRegistry } from './service.ts'
export type { OrgDomains, OrgRegistryOptions } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Circles, roles, assignments, and integrative decision records. */
    org: OrgService
  }
}

/** Cordis plugin name. */
export const name = 'org'

/** Cordis injected services. */
export const inject = ['storageDomain', 'humanInbox']

/** Configuration of the organization registry. */
export interface Config {
  /** Human principal who receives a decision after two unresolved objection rounds. */
  ownerPrincipal: string
}

/** Config input as written in cordis.yml. `ownerPrincipal` is required. */
export type ConfigInput = Config

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  ownerPrincipal: z.string().min(1),
})

/** Same-process dependencies for creating an organization plugin with a custom clock or id source. */
export interface OrgPluginOptions {
  /** Clock source for assignment and round timestamps. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the organization registry. */
export interface OrgPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an organization plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createOrgPlugin(options: OrgPluginOptions): OrgPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Start the organization plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: OrgPluginOptions): Promise<void> {
  if (config.ownerPrincipal.trim().length === 0) throw new OrgInvalid('ownerPrincipal is blank')
  const domains = await openDomains(ctx)
  const defaultSpaceId = readDefaultSpaceId(ctx)
  if (defaultSpaceId !== undefined) {
    try {
      await backfillLegacySpaceIds(domains, defaultSpaceId)
    } catch (error) {
      await domains.decision.close()
      await domains.assignment.close()
      await domains.role.close()
      await domains.circle.close()
      throw error
    }
  }
  const registry = new OrgRegistry(domains, {
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    inbox: ctx.humanInbox,
    get ownerPrincipal() { return organizationOwner(ctx, config.ownerPrincipal) },
    activeSpaceId: () => ctx.get('localOrganizationSpace')?.readOwner()?.spaceId,
    onListenerError: (error, change) => {
      ctx.logger.warn(`org: change listener failed on '${change.kind}': ${String(error)}`)
    },
  })
  ctx.effect(function* () {
    yield async () => {
      await registry.close()
      await domains.decision.close()
      await domains.assignment.close()
      await domains.role.close()
      await domains.circle.close()
    }
    yield ctx.provide('org', registry)
  }, 'org.service')
}

interface OptionalSpaceRegistryPort {
  listSpaces?(): readonly { readonly id: string; readonly archived?: boolean }[]
}

function readDefaultSpaceId(ctx: Context): string | undefined {
  const raw: unknown = ctx.get('spaceRegistry')
  if (typeof raw !== 'object' || raw === null) return undefined
  const spaces = (raw as OptionalSpaceRegistryPort).listSpaces?.()
  if (spaces === undefined) return undefined
  const active = spaces.filter(space => space.archived !== true && typeof space.id === 'string' && space.id.trim() !== '')
  return active.length === 1 ? active[0]?.id : undefined
}

async function backfillLegacySpaceIds(domains: OrgDomains, defaultSpaceId: string): Promise<void> {
  const legacyCircles = [...domains.circle.table('records').entries()].filter(([, row]) => row.spaceId === undefined)
  if (legacyCircles.length > 0) {
    await domains.circle.transaction((tx) => {
      const table = tx.table('records')
      for (const [key, row] of legacyCircles) {
        if (row.spaceId === undefined) table.put(key, { ...row, spaceId: defaultSpaceId })
      }
    })
  }
  const circleSpaces = new Map<string, string>()
  for (const [, row] of domains.circle.table('records').entries()) {
    if (row.spaceId !== undefined) circleSpaces.set(row.id, row.spaceId)
  }
  const legacyRoles = [...domains.role.table('records').entries()].filter(([, row]) => row.spaceId === undefined)
  if (legacyRoles.length > 0) {
    await domains.role.transaction((tx) => {
      const table = tx.table('records')
      for (const [key, row] of legacyRoles) {
        if (row.spaceId === undefined) {
          const spaceId = circleSpaces.get(row.circleId) ?? defaultSpaceId
          table.put(key, { ...row, spaceId })
        }
      }
    })
  }
}

async function openDomains(ctx: Context): Promise<OrgDomains> {
  const opened: { close(): Promise<void> }[] = []
  try {
    const circle = await ctx.storageDomain.open(circleDomainSpec)
    opened.push(circle)
    await circle.transaction(() => undefined)
    const role = await ctx.storageDomain.open(roleDomainSpec, roleDomainMigration)
    opened.push(role)
    await role.transaction(() => undefined)
    const assignment = await ctx.storageDomain.open(assignmentDomainSpec)
    opened.push(assignment)
    await assignment.transaction(() => undefined)
    const decision = await ctx.storageDomain.open(decisionRecordDomainSpec)
    opened.push(decision)
    await decision.transaction(() => undefined)
    return { circle, role, assignment, decision }
  } catch (error) {
    for (const domain of opened) await domain.close()
    throw error
  }
}
