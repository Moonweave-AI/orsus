/**
 * User model (`ctx.userModel`): the owner's stated preferences, routines inferred untrusted until confirmed, and
 * interruption boundaries, stored in `ctx.memory` under the `user-model` scope.
 * @module @moonweaveai/cantilune-experimental-user-model
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-experimental-intervention'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import type {} from '@moonweaveai/cantilune-experimental-memory'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { mountInterventionSource } from './intervention.ts'
import { UserModelServiceImpl } from './service.ts'
import type { UserModelItem, UserModelService } from './types.ts'

export * from './errors.ts'
export * from './types.ts'
export * from './boundary.ts'
export * from './record.ts'
export * from './render.ts'
export * from './service.ts'
export * from './intervention.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Owner preferences, routines, and interruption boundaries kept in resident memory. */
    userModel: UserModelService
  }

  interface Events {
    /**
     * A human confirmed an inferred item, which is now `verified`.
     * @param resident - resident whose model changed.
     * @param item - the verified item.
     * @param principal - the human who confirmed it.
     * @mode emit
     */
    'user-model/confirmed'(resident: ResidentId, item: UserModelItem, principal: string): void
  }
}

/** Cordis plugin name. */
export const name = 'user-model'

/** Cordis injected services. */
export const inject = ['memory']

/** Deployment configuration of the user model. */
export interface Config {
  /** Longest preference value, routine description, and boundary reason, in characters. */
  maxTextChars: number
  /** Facts read per memory page while the model scans a resident's facts. */
  pageSize: number
  /** Words or phrases that block an inferred routine, matched whole and ignoring case. */
  sensitiveTerms: string[]
  /** Seconds between rereads of every resident's boundaries for the intervention policy. */
  boundaryRefreshSeconds: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Subjects the user model never infers: credentials, health, finance, identity documents, and beliefs. */
const DEFAULT_SENSITIVE_TERMS = [
  'password', 'passcode', 'token', 'secret', 'api key', 'credential', 'private key', 'ssn', 'passport', 'credit card',
  'bank', 'salary', 'income', 'debt', 'loan', 'mortgage', 'tax', 'invoice', 'investment', 'diagnosis', 'medication',
  'medical', 'prescription', 'therapy', 'doctor', 'hospital', 'symptom', 'pregnancy', 'illness', 'disease', 'religion',
  'sexual', 'political', 'union',
]

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxTextChars: z.number().step(1).min(1).default(400),
  pageSize: z.number().step(1).min(1).default(100),
  sensitiveTerms: z.array(z.string().min(1)).default(DEFAULT_SENSITIVE_TERMS),
  boundaryRefreshSeconds: z.number().step(1).min(1).default(60),
})

/** Same-process dependencies for creating a plugin with a custom clock. */
export interface UserModelPluginOptions {
  /** Clock source for default instants. */
  readonly clock: Clock
}

/** Cordis plugin structure for the user model. */
export interface UserModelPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over an explicit clock; the module itself is the plugin over the system clock.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createUserModelPlugin(options: UserModelPluginOptions): UserModelPlugin {
  return { name, inject, Config, apply: (ctx, config) => { start(ctx, config, options) } }
}

/**
 * Start the user model over the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: UserModelPluginOptions): void {
  const service = new UserModelServiceImpl({
    memory: ctx.memory,
    clock: options.clock,
    inAgentTurn: () => ctx.get('agents')?.currentInitiator() !== undefined,
    onMirrorLost: (resident, error) => {
      ctx.logger.warn(`user-model: the boundaries of resident '${resident}' could not be reread after a write; interventions for it are refused until they can.`, error)
    },
    onConfirmed: (resident, item, principal) => {
      ctx.logger.info(`user-model: ${principal} confirmed ${item.kind} '${item.key}' of resident '${resident}'.`)
      ctx.emit('user-model/confirmed', resident, item, principal)
    },
  }, {
    maxTextChars: config.maxTextChars,
    pageSize: config.pageSize,
    sensitiveTerms: config.sensitiveTerms.map(term => term.toLowerCase()),
  })
  ctx.effect(function* () {
    yield ctx.provide('userModel', service)
  }, 'user-model.service')
  mountInterventionSource(ctx, service, options.clock, { refreshSeconds: config.boundaryRefreshSeconds })
}
